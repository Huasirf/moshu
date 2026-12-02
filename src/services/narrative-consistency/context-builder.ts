/**
 * CanonContextBuilder —— 生成前构造 CanonContext
 *
 * 输入：项目状态（架构、角色卡、章节蓝图等）+ 目标章节信息
 * 输出：按固定优先级排序的 CanonContext（用于 prompt 注入）
 *
 * 注入顺序（强制）：
 *   1. 正史设定（不可违背）
 *   2. 当前人物状态（最高优先级）
 *   3. 时间线（严格排序）
 *   4. 最近章节摘要
 *   5. 未解决剧情
 *   6. 当前章节目标
 *   7. RAG 参考内容（最低优先级）
 *   8. 风格要求
 *   9. 硬性约束（禁止矛盾）
 */
import type { CanonContext, TimelineEvent, CharacterStateSnapshot, PlotLine, Fact, ChapterSummary } from './types'
import { canonStore } from './canon-store'
import { isActualDeathMention } from './validator'
import { selectLongTermSummary } from './arc-summary'

/** 构建入参 */
export interface BuildCanonContextParams {
  chapterNumber: number
  /** 全书架构（来自 db:project-core-get） */
  architecture: {
    premise: string
    charactersArch: string
    worldbuilding: string
    synopsis: string
  }
  /** 现有角色卡（来自 db:character-get-all） */
  characters: Array<{
    name: string
    role: string
    currentState?: {
      location?: string
      powerLevel?: string
      physicalState?: string
      mentalState?: string
      keyItems?: string
      recentEvents?: string
      updatedAtChapter?: number
    }
  }>
  /** 当前章节蓝图 */
  chapterGoal: string
  /** 上一章结尾（用于衔接） */
  previousEnding: string
  /** 知识库检索结果 */
  ragContext: string
  /** 写作风格 */
  writingStyle: string
  /** 全局行文指导 */
  globalGuidance: string
  /**
   * 时间线渲染窗口：近 N 章的事件完整渲染进 prompt（默认 10）。
   * 更早章节的事件只保留死亡等不可逆事件的压缩行——远期日常事件由
   * 章节要点时间线与 canon 章节摘要兜底，逐条渲染只会随连载无界膨胀。
   * 校验（Gate/validator）始终使用全量时间线，不受此窗口影响。
   */
  timelineWindow?: number
  /** 最近章节摘要数量（默认 3） */
  recentSummaryCount?: number
}

export const HARD_CONSTRAINTS = `【硬性叙事一致性约束（违反任何一条都会被视为错误）】

1. 不得改变已发生事实：上文明确写过的事件、状态、事实，本章不得推翻、改写或自相矛盾。
2. 不得让人物凭空知道未获得的信息：信息只能通过对话、书信、目击、推理等方式习得。若人物对某事做出反应，必须在文本中有先行的信息来源。
3. 不得无解释改变地点：人物在两个段落间不得瞬移到不同地点，必须有行动/转场。
4. 不得无解释改变人物关系：关系恶化或修复必须有明确触发事件。
5. 不得打乱时间线顺序：本章事件必须发生在上一章事件之后（除非显式标注闪回，并在文本中以"回忆"、"十年前"、"那天"等标记开始）。
6. 必须自然衔接上一章节：起笔必须从上一章结尾的场景/状态平滑过渡，禁止场景瞬移、视角跳跃。
7. 不得让人物持有未获得的物品：物品归属变更必须有拾取/购买/赠予/夺取等明确描写。
8. 不得让已死的角色出场（除非是闪回或鬼魂设定，并需显式标记）。
9. 设定一经确立不得违反：本章不能引入与世界观/力量体系/角色背景设定冲突的新元素。
10. 如确需闪回，必须显式以"回忆"、"十年前"、"脑海中浮现"等词语标记，并在结束时回到当前时间。`

/**
 * 转义 LLM 写入字段中的模板变量（{{xxx}}），防止 prompt 注入。
 * 把 {{ 转义为 ⦃⦃，}} 转义为 ⦄⦄ — LLM 仍可读但 prompt-builder.replaceAll 不命中。
 * 同时截断到 500 字以防超长字段撑爆 prompt。
 */
function escapeTemplateVars(text: string): string {
  if (!text) return text
  return text
    .replace(/\{\{/g, '⦃⦃')
    .replace(/\}\}/g, '⦄⦄')
    .slice(0, 500)
}

/** 时间线渲染窗口默认值：近 N 章完整渲染 */
export const DEFAULT_RENDER_TIMELINE_WINDOW = 10
/** 时间线渲染字符上限，超出时保近弃远（约 4k token） */
const MAX_TIMELINE_RENDER_CHARS = 6000

/** 单条时间线事件的渲染行 */
function formatTimelineEvent(e: TimelineEvent): string {
  return `[第${e.chapterNumber}章·#${e.sequence}] ${e.timeFlow === 'flashback' ? '[闪回] ' : ''}` +
    `${(e.characters || []).join('、') || '（无角色）'} 在「${e.location || '未知地点'}」：` +
    `${escapeTemplateVars(e.summary)}${e.impact ? `（影响：${escapeTemplateVars(e.impact)}）` : ''}`
}

/**
 * 把时间线事件格式化为简洁文本（分层渲染）。
 *
 * 全量逐条渲染会随连载无界膨胀（每章约 5~15 条事件，写到 300 章时
 * 光时间线就有十几万字进 prompt）。分层策略：
 *   - 近 windowChapters 章：完整渲染（衔接与短期连续性靠它）
 *   - 更早章节：只保留死亡等不可逆事件（模型绝不能推翻的硬事实），
 *     其余远期事件由章节要点时间线与 canon 章节摘要兜底
 * 校验器拿到的 ctx.timeline 仍是全量，此处只影响 prompt 文本。
 */
function formatTimeline(events: TimelineEvent[], currentChapter: number, windowChapters: number): string {
  if (events.length === 0) return ''
  const windowStart = currentChapter - windowChapters
  const recent = events.filter(e => e.chapterNumber >= windowStart)
  const older = events.filter(e => e.chapterNumber < windowStart)

  const lines: string[] = []
  const irreversible = older.filter(e => isActualDeathMention(e.summary || '') || isActualDeathMention(e.impact || ''))
  if (irreversible.length > 0) {
    lines.push('[更早章节的不可逆事件（不可推翻；其余远期事件见章节摘要，不再逐条列出）]')
    lines.push(...irreversible.map(formatTimelineEvent))
  }
  lines.push(...recent.map(formatTimelineEvent))

  let result = lines.join('\n')
  if (result.length > MAX_TIMELINE_RENDER_CHARS) {
    // 超限时从头部截断：优先保住近章事件（列表尾部）
    result = result.slice(-MAX_TIMELINE_RENDER_CHARS)
  }
  return result
}

/** 把角色当前状态格式化为文本 */
function formatCharacterStates(states: CharacterStateSnapshot[]): string {
  if (states.length === 0) return ''
  return states
    .map(s => {
      const knowledge = s.knowledge?.length ? ` | 已知：${escapeTemplateVars(s.knowledge.join('；'))}` : ''
      const relations = s.relationships && Object.keys(s.relationships).length
        ? ` | 关系：${Object.entries(s.relationships).map(([k, v]) => `${k}→${v}`).join('；')}`
        : ''
      const goal = s.currentGoal ? ` | 当前目标：${escapeTemplateVars(s.currentGoal)}` : ''
      return `- ${s.character} | 地点：${s.location || '未知'} | 境界：${s.powerLevel || '未知'} | ` +
        `身体：${s.physicalState || '正常'} | 心理：${s.mentalState || '正常'} | ` +
        `道具：${s.keyItems || '无'} | 最近：第${s.updatedAtChapter}章 ${escapeTemplateVars(s.recentEvents || '')}${goal}${knowledge}${relations}`
    })
    .join('\n')
}

/** 把未结剧情线格式化为文本 */
function formatOpenPlotLines(lines: PlotLine[]): string {
  if (lines.length === 0) return ''
  return lines
    .map(l => `- [${l.status}] ${escapeTemplateVars(l.name)}（起始第${l.startedAt}章，最近推进第${l.lastAdvancedAt}章）` +
      `：${escapeTemplateVars(l.currentState)} | 涉及：${(l.characters || []).join('、') || '—'}`)
    .join('\n')
}

/** 把事实条目格式化为短文本 */
function formatFacts(facts: Fact[]): string {
  if (facts.length === 0) return ''
  // 取最近 30 条避免 prompt 过大
  return facts
    .slice(-30)
    .map(f => {
      const statement = escapeTemplateVars(f.statement)
      const evidence = f.evidence ? `，证据："${escapeTemplateVars(f.evidence)}"` : ''
      return `- [${f.category}] ${statement}（引入第${f.introducedAt}章${evidence}）`
    })
    .join('\n')
}

/** 把章节摘要格式化为文本 */
function formatRecentSummaries(summaries: ChapterSummary[]): string {
  if (summaries.length === 0) return ''
  return summaries
    .map(s => `【第${s.chapterNumber}章${s.title ? ' ' + s.title : ''}】\n${escapeTemplateVars(s.summary)}`)
    .join('\n\n')
}

/**
 * 构造 CanonContext —— 按强制优先级顺序注入。
 *
 * 该函数是叙事一致性的"闸门"：所有生成/修稿/审稿驱动修稿命令都必须经过它。
 * 任何字段读取失败都必须用安全默认值（空字符串/空数组），确保主流程不被打断。
 */
export async function buildCanonContext(params: BuildCanonContextParams): Promise<CanonContext> {
  const renderTimelineWindow = params.timelineWindow ?? DEFAULT_RENDER_TIMELINE_WINDOW
  const recentSummaryCount = params.recentSummaryCount ?? 3

  // 并行读取所有 Canon Store 数据 + 角色卡（角色卡从参数传入，避免重复 IPC）。
  // 时间线与事实取全量：校验器需要完整历史（如"第 20 章已死的角色不得在
  // 第 150 章复活"）；prompt 膨胀在渲染侧用窗口控制，不在取数侧截断
  const currentChapter = params.chapterNumber
  const [timeline, summariesRaw, plotLinesRaw, factsRaw, canonCharStates, arcSummaries] = await Promise.all([
    canonStore.getTimeline(Math.max(0, currentChapter - 1)),
    currentChapter > 1 && recentSummaryCount > 0
      ? canonStore.getSummariesInRange(Math.max(1, currentChapter - recentSummaryCount), currentChapter - 1)
      : Promise.resolve([]),
    canonStore.getActivePlotLines(),
    canonStore.getFacts(),
    canonStore.getAllCharacterStates(),
    // 分层摘要（远期记忆）：旧版 canonStore / mock 可能没有这个方法，缺失时按空处理
    typeof canonStore.getArcSummaries === 'function' ? canonStore.getArcSummaries() : Promise.resolve([]),
  ])

  // 只注入“当前章之前”的史料。重写早期章节（如第 1 章）时，后续章节的摘要、
  // 角色状态与事实都属于未来，不能当成前情，否则模型会顺着已写内容往下写。
  const summaries = summariesRaw.filter(s => s.chapterNumber < currentChapter)
  const plotLines = plotLinesRaw.filter(p => (p.startedAt || 0) < currentChapter)
  const facts = factsRaw.filter(f => (f.introducedAt || 0) < currentChapter)

  // 角色当前状态：合并 canon 表与角色卡 currentState，canon 表优先；
  // 再按 updatedAtChapter 截断到当前章之前（0 表示未标注，保留）
  const mergedStates = mergeCharacterStates(canonCharStates, params.characters)
    .filter(s => !s.updatedAtChapter || s.updatedAtChapter < currentChapter)

  // 拼装 world rules = premise + worldbuilding + charactersArch + synopsis
  const worldRules = [
    params.architecture.premise?.trim(),
    params.architecture.worldbuilding?.trim(),
  ].filter(Boolean).join('\n\n---\n\n')

  const characterArch = [
    params.architecture.charactersArch?.trim(),
    params.architecture.synopsis?.trim(),
  ].filter(Boolean).join('\n\n---\n\n')

  return {
    worldRules,
    characterArch,
    characterStates: mergedStates,
    timeline,
    recentChapterSummaries: formatRecentSummaries(summaries),
    longTermSummary: selectLongTermSummary(arcSummaries || [], params.chapterNumber),
    openPlotLines: plotLines,
    chapterGoal: params.chapterGoal || '（无本章目标）',
    knownFacts: facts,
    previousEnding: params.previousEnding || '（无上一章结尾）',
    ragContext: params.ragContext || '（无 RAG 检索结果）',
    writingStyle: params.writingStyle || '（无风格要求）',
    globalGuidance: params.globalGuidance || '（无全局行文指导）',
    hardConstraints: HARD_CONSTRAINTS,
    meta: {
      chapterNumber: params.chapterNumber,
      builtAt: new Date().toISOString(),
      ragSources: countRagSources(params.ragContext),
      renderTimelineWindow,
    },
  }
}

/** 合并角色当前状态：canon 优先级 > 角色卡 currentState */
function mergeCharacterStates(
  canonStates: CharacterStateSnapshot[],
  cards: BuildCanonContextParams['characters'],
): CharacterStateSnapshot[] {
  const map = new Map<string, CharacterStateSnapshot>()

  for (const s of canonStates) {
    map.set(s.character, s)
  }

  for (const c of cards) {
    if (!c.name) continue
    const existing = map.get(c.name)
    const cs = c.currentState
    if (existing) {
      // 用角色卡的字段覆盖 canon 中为空的字段
      map.set(c.name, {
        ...existing,
        location: existing.location || cs?.location || '',
        powerLevel: existing.powerLevel || cs?.powerLevel || '',
        physicalState: existing.physicalState || cs?.physicalState || '',
        mentalState: existing.mentalState || cs?.mentalState || '',
        keyItems: existing.keyItems || cs?.keyItems || '',
        recentEvents: existing.recentEvents || cs?.recentEvents || '',
        updatedAtChapter: existing.updatedAtChapter || cs?.updatedAtChapter || 0,
      })
    } else {
      map.set(c.name, {
        character: c.name,
        location: cs?.location || '',
        powerLevel: cs?.powerLevel || '',
        physicalState: cs?.physicalState || '',
        mentalState: cs?.mentalState || '',
        keyItems: cs?.keyItems || '',
        currentGoal: '',
        knowledge: [],
        relationships: {},
        recentEvents: cs?.recentEvents || '',
        updatedAtChapter: cs?.updatedAtChapter || 0,
        updatedAt: new Date().toISOString(),
      })
    }
  }

  return Array.from(map.values()).sort((a, b) => a.character.localeCompare(b.character))
}

/** 把 RAG 上下文里的 [N] 标记数量作为来源数估算 */
function countRagSources(ragContext: string): number {
  if (!ragContext) return 0
  const matches = ragContext.match(/\[\d+\]/g)
  return matches ? matches.length : 0
}

/**
 * 把 CanonContext 渲染为单段 prompt 文本（按指定顺序）
 *
 * 顺序固定：正史设定 → 人物状态 → 时间线 → 前情提要（全书/分卷摘要）→ 最近章节摘要 → 未结剧情 → 事实条目 → 硬性约束
 *
 * 只渲染 Canon 专属的「事实基线」。上一章结尾、本章目标、RAG、文风、全局指导
 * 这五项是调用方传入的任务上下文，各命令的模板均有专属槽位承载，此处不再重复
 * 渲染（此前同一份内容会在同一个 prompt 里出现两遍，每次写稿浪费数千 token）。
 * 这些字段仍保留在 CanonContext 对象上，供一致性校验（Gate/validator）使用。
 */
export function renderCanonContext(ctx: CanonContext): string {
  const blocks: Array<{ title: string; content: string }> = [
    { title: '【正史设定（不可违背）】', content: ctx.worldRules },
    { title: '【人物群像（静态设定）】', content: ctx.characterArch },
    { title: '【当前人物状态（最高优先级 · 生成时不得推翻）】', content: formatCharacterStates(ctx.characterStates) },
    {
      title: '【已发生事件时间线（严格单向 · 按章节+顺序排列）】',
      content: formatTimeline(ctx.timeline, ctx.meta.chapterNumber, ctx.meta.renderTimelineWindow ?? DEFAULT_RENDER_TIMELINE_WINDOW),
    },
    { title: '【前情提要（全书 / 分卷摘要 · 远期记忆）】', content: ctx.longTermSummary ?? '' },
    { title: '【最近章节摘要】', content: ctx.recentChapterSummaries },
    { title: '【未结剧情线（必须在写作时考虑推进或避免冲突）】', content: formatOpenPlotLines(ctx.openPlotLines) },
    { title: '【关键事实条目（不可推翻）】', content: formatFacts(ctx.knownFacts) },
    { title: '【硬性约束（必须严格遵守）】', content: ctx.hardConstraints },
  ]

  return blocks
    .filter(b => b.content && b.content.trim().length > 0 && !/^（无/.test(b.content.trim()))
    .map(b => `${b.title}\n${b.content}`)
    .join('\n\n---\n\n')
}

/** 按段落边界裁剪，避免切在句子中间 */
function clipText(text: string, max: number): string {
  const src = (text || '').trim()
  if (!src || src.length <= max) return src
  const cut = src.slice(0, max)
  const lastBreak = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('\n'))
  const head = lastBreak > max * 0.55 ? cut.slice(0, lastBreak) : cut
  return `${head.trimEnd()}\n（本节已截断）`
}

export interface CompactCanonOptions {
  /** 只保留这些角色的动态状态；空数组表示全部 */
  focusCharacters?: string[]
  /** 时间线只取最近 N 条，默认 8 */
  timelineLimit?: number
  /** 最近章节摘要只取最近 N 章，默认 2 */
  summaryLimit?: number
  /** 关键事实只取最近 N 条，默认 10 */
  factLimit?: number
  /** 总字数上限，默认 7000 */
  maxChars?: number
}

/**
 * 紧凑版 Canon 渲染 — 写稿/审稿预算紧张时使用。
 *
 * 与 renderCanonContext 的区别：
 * - 正史设定、人物群像只保留前 1.4k/1.4k 字，避免和 worldSetting/architecture 重复；
 * - 人物状态只保留本章出场角色 + 主角；
 * - 时间线/摘要/事实/剧情线全部取最近 N 条；
 * - 输出总字数硬上限 7000，防止单块膨胀。
 */
export function renderCompactCanonContext(ctx: CanonContext, options: CompactCanonOptions = {}): string {
  const focus = new Set((options.focusCharacters || []).filter(Boolean))
  const timelineLimit = Math.max(0, options.timelineLimit ?? 8)
  const summaryLimit = Math.max(0, options.summaryLimit ?? 2)
  const factLimit = Math.max(0, options.factLimit ?? 10)
  const maxChars = Math.max(2000, options.maxChars ?? 7000)

  const states = (ctx.characterStates || []).filter((s) => focus.size === 0 || focus.has(s.character))
  const stateText = states
    .slice(0, 6)
    .map((s) => `- ${s.character} | 地点：${s.location || '未知'} | 境界：${s.powerLevel || '未知'} | ` +
      `身体：${s.physicalState || '正常'} | 心理：${s.mentalState || '正常'} | ` +
      `道具：${s.keyItems || '无'} | 最近：第${s.updatedAtChapter}章 ${s.recentEvents || ''}`)
    .join('\n')

  const timelineText = (ctx.timeline || [])
    .slice(-timelineLimit)
    .map((e) => `- 第${e.chapterNumber}章：${e.summary}${e.location ? `（${e.location}）` : ''}` +
      `${e.characters?.length ? `｜${e.characters.join('、')}` : ''}`)
    .join('\n')

  const summaries = (ctx.recentChapterSummaries || '')
    .split(/\n{2,}(?=【第)/)
    .filter(Boolean)
    .slice(-summaryLimit)
    .join('\n\n')

  const plotText = (ctx.openPlotLines || [])
    .filter((l) => l.status === 'active')
    .slice(0, 3)
    .map((l) => `- ${l.name}：${l.currentState || '推进中'}（最近第${l.lastAdvancedAt}章）`)
    .join('\n')

  const factText = (ctx.knownFacts || [])
    .slice(-factLimit)
    .map((f) => `- [${f.category}] ${f.statement}（第${f.introducedAt}章）`)
    .join('\n')

  const blocks: Array<{ title: string; content: string }> = [
    { title: '【正史设定摘要（不可违背）】', content: clipText(ctx.worldRules, 1400) },
    { title: '【人物群像摘要（静态设定）】', content: clipText(ctx.characterArch, 1400) },
    { title: '【当前人物状态（最高优先级 · 生成时不得推翻）】', content: stateText },
    { title: '【最近事件时间线（严格单向）】', content: timelineText },
    { title: '【前情提要（远期记忆）】', content: clipText(ctx.longTermSummary || '', 600) },
    { title: '【最近章节摘要】', content: summaries },
    { title: '【未结剧情线】', content: plotText },
    { title: '【关键事实条目（不可推翻）】', content: factText },
    { title: '【硬性约束（必须严格遵守）】', content: ctx.hardConstraints },
  ]

  const out = blocks
    .filter((b) => b.content && b.content.trim().length > 0 && !/^（无/.test(b.content.trim()))
    .map((b) => `${b.title}\n${b.content}`)
    .join('\n\n---\n\n')
  if (out.length <= maxChars) return out
  return `${out.slice(0, maxChars).trimEnd()}\n\n（Canon 紧凑上下文已按预算截断；完整事实仍以校验器为准）`
}
