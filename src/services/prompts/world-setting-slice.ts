/**
 * 世界设定优先使用书内原文。超长文档优先纳入标题在章纲中明确出现的条目。
 * 当旧书明确使用关卡卡格式时，保留按卡片命中的旧书兼容路径。
 */

export interface WorldSettingChapterInfo {
  title?: string
  purpose?: string
  keyEvents?: string
  suspenseHook?: string
  scenes?: Array<{
    title?: string
    goal?: string
    conflict?: string
    turn?: string
    props?: string[]
  }>
}

export interface WorldSettingSliceOptions {
  /** 切片总字数上限，默认 12000 */
  maxChars?: number
  /** 最多带几张关卡卡，默认 2 */
  maxCards?: number
}

interface TrialCard {
  number: number
  name: string
  body: string
}

const SECTION_OVERVIEW = '## 一、世界总览'
const SECTION_COLOR_TABLE = '### 5. 试炼颜色与类型总表'
const SECTION_LEVELS = '## 二、等级与属性体系'
const SECTION_ENTRY = '## 三、闯入规则'
const SECTION_MONTHLY = '## 四、月供'
const SECTION_GENERATION = '## 三、试炼副本生成规则'

/** 取 [start, end) 之间的文本；找不到 start 返回空 */
function sliceBetween(text: string, start: string, ends: string[]): string {
  const from = text.indexOf(start)
  if (from < 0) return ''
  const bodyStart = from + start.length
  let bodyEnd = text.length
  for (const end of ends) {
    const i = text.indexOf(end, bodyStart)
    if (i >= 0 && i < bodyEnd) bodyEnd = i
  }
  return text.slice(bodyStart, bodyEnd).trim()
}

/** 按段落边界截断，避免切在句子中间 */
function clip(text: string, max: number): string {
  const src = (text || '').trim()
  if (!src || src.length <= max) return src
  const cut = src.slice(0, max)
  const lastBreak = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('\n'))
  const head = lastBreak > max * 0.55 ? cut.slice(0, lastBreak) : cut
  return `${head.trimEnd()}\n（本节已截断，只保留与本章相关的部分）`
}

/** 解析全部关卡卡：### 关卡N：名称（...）\n正文 */
function parseCards(text: string): TrialCard[] {
  const cards: TrialCard[] = []
  const re = /### 关卡(\d+)：([^\n（]+)[^\n]*\n([\s\S]*?)(?=### 关卡\d+：|## 三、试炼副本生成规则|$)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const number = Number(m[1])
    const name = m[2].trim()
    const body = (m[3] || '').trim()
    if (name && body) cards.push({ number, name, body })
  }
  return cards
}

/** 当前章节文本（标题/目标/事件/场景） */
function chapterQuery(info: WorldSettingChapterInfo): string {
  const scenes = info.scenes || []
  return [
    info.title || '',
    info.purpose || '',
    info.keyEvents || '',
    info.suspenseHook || '',
    ...scenes.flatMap((s) => [s.title || '', s.goal || '', s.conflict || '', s.turn || '', ...(s.props || [])]),
  ].join('\n')
}

/** 关卡索引：每张卡一行，保留关卡名、颜色档次、类型 */
function cardIndex(cards: TrialCard[]): string {
  return cards
    .map((c) => {
      const color = (c.body.match(/颜色档次\*\*：([^\n]+)/) || c.body.match(/颜色档次：([^\n]+)/) || [])[1] || ''
      const type = (c.body.match(/类型\*\*：([^\n]+)/) || c.body.match(/类型：([^\n]+)/) || [])[1] || ''
      return `- 关卡${c.number}：${c.name}${color ? `｜${color.trim()}` : ''}${type ? `｜${type.trim()}` : ''}`
    })
    .join('\n')
}

function genericSlice(src: string, query: string, maxChars: number): string {
  if (src.length <= maxChars) return src
  const sections = src.split(/(?=^#{1,6}\s+|^【[^】\n]+】\s*$)/m).filter(Boolean)
  const matches = sections.filter(section => {
    const heading = section.split('\n', 1)[0]
      .replace(/^(?:#+\s*|【)|】$/g, '')
      .replace(/^(?:[零一二三四五六七八九十\d]+[、.．]\s*)/, '')
      .trim()
    return heading.length >= 2 && heading.length <= 80 && query.includes(heading)
  })
  const notice = '\n\n（世界设定部分条目超出预算，未纳入本次上下文。仅就已提供材料核对。）'
  const candidates = [...new Set([...matches, ...sections])]
  const budget = maxChars - notice.length
  const selected: string[] = []
  let remaining = budget
  for (const section of candidates) {
    const clean = section.trim()
    if (!clean) continue
    if (clean.length > remaining) continue
    selected.push(clean)
    remaining -= clean.length + 2
  }
  if (!selected.length) selected.push((candidates[0] ?? src).slice(0, budget).trimEnd())
  return selected.join('\n\n') + notice
}

export function buildWorldSettingSlice(
  worldSetting: string,
  chapterInfo: WorldSettingChapterInfo,
  options: WorldSettingSliceOptions = {},
): string {
  const src = (worldSetting || '').trim()
  if (!src) return ''
  const maxCards = Math.max(0, options.maxCards ?? 2)
  const maxChars = Math.max(3000, options.maxChars ?? 12000)
  const query = chapterQuery(chapterInfo)
  const cards = parseCards(src)
  if (cards.length === 0 || !src.includes('【关卡体系】')) return genericSlice(src, query, maxChars)

  const overview = sliceBetween(src, SECTION_OVERVIEW, [SECTION_COLOR_TABLE, SECTION_LEVELS])
  const colorTable = sliceBetween(src, SECTION_COLOR_TABLE, [SECTION_LEVELS, SECTION_ENTRY, SECTION_MONTHLY])
  const levels = sliceBetween(src, SECTION_LEVELS, [SECTION_ENTRY, SECTION_MONTHLY])
  const entry = sliceBetween(src, SECTION_ENTRY, [SECTION_MONTHLY, '【人物与势力】', '【关卡体系】'])
  const generation = sliceBetween(src, SECTION_GENERATION, ['### 关卡11：', '### 关卡12：'])

  const selected = cards
    .map((card) => ({ card, score: query.includes(card.name) ? card.name.length + 10 : 0 }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxCards)
    .map((x) => x.card)

  // 本章没有明确点名的关卡卡时，不带整张卡，只给索引；场景细节由本章蓝图负责
  const blocks: string[] = []
  blocks.push('【本章相关世界设定切片（非全书全文；未列出的内容按需遵守正史与规则区）】')
  if (overview) blocks.push(`## 世界总览（节选）\n${clip(overview, 1500)}`)
  if (colorTable) blocks.push(`## 试炼颜色与类型总表\n${clip(colorTable, 1400)}`)
  if (levels) blocks.push(`${SECTION_LEVELS}\n${clip(levels, 2200)}`)
  if (entry) blocks.push(`## 闯入、匹配与颜色规则\n${clip(entry, 1000)}`)

  if (selected.length > 0) {
    for (const card of selected) {
      blocks.push(`### 关卡${card.number}：${card.name}\n${clip(card.body, 1600)}`)
    }
  } else if (cards.length > 0) {
    blocks.push('## 本章未命中具体关卡卡\n本章场景细节以蓝图为准；以下只列关卡索引，避免误用其他关卡的机制。')
  }

  if (generation) blocks.push(`## 副本生成与结算规则\n${clip(generation, 1700)}`)
  if (cards.length > 0) blocks.push(`## 关卡索引（只用于确认世界观，不展开）\n${clip(cardIndex(cards), 800)}`)

  const out = blocks.filter(Boolean).join('\n\n')
  if (out.length <= maxChars) return out
  const notice = '\n\n（部分世界设定超出预算，未纳入本次上下文。）'
  return `${out.slice(0, maxChars - notice.length).trimEnd()}${notice}`
}
