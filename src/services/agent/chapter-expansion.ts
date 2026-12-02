import { useEditorStore } from '../../stores/editor-store'
import { useProjectStore } from '../../stores/project-store'
import type { StoryReadResult } from '../../shared/story-revision'
import { parseDraftIdFromPath } from '../editor-persistence'
import { ipc } from '../ipc-client'
import { loadBookStyle } from '../prompts/book-style'
import { buildRulebookInjection, fallbackRulebookText } from '../prompts/rulebook-slice'
import { platformProsePolicy } from '../prompts/writing-policy'
import { buildWorldSettingSlice } from '../prompts/world-setting-slice'
import { formatWritingMaterial, projectChapterMaterials } from '../scene-writing-materials'
import { openBookAuthor, writePersonaProse } from '../author-core-client'
import { useSelectionEdit } from '../selection-edit'
import { countDraftWords } from '../text-integrity'
import { callLLMStandalone } from '../workflows/commands/standalone-llm'
import { renderScenePlan } from '../blueprint-scenes'
import { assembleChapterExpansion, type ChapterInsertionAnchor } from './chapter-expansion-patch'
import { applyRevision, assertStoryProject } from './story-revision-service'
import type { AgentToolContext } from './tool-registry'

interface ChapterExpansionRequest {
  chapterNumber?: number
  targetWords?: number
  minWords?: number
  maxWords?: number
  anchorText?: string
  useSelection?: boolean
  instruction?: string
}

interface ChapterExpansionProposal {
  projectPath: string
  chapterNumber: number
  draftId: string
  version: string
  coreVersion: string
  outlineVersion: string | null
  before: string
  after: string
  previousCount: number
  wordCount: number
  minWords: number
  maxWords: number
  insertions: Array<{ after: string; text: string }>
}

const proposals = new Map<string, ChapterExpansionProposal>()
const applying = new Set<string>()
const PROPOSAL_LIMIT = 24
const outcomes = new Map<string, 'applied' | 'discarded'>()
const listeners = new Set<() => void>()

export function subscribeChapterExpansions(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function chapterExpansionStatus(id: string) {
  return outcomes.get(id) ?? (applying.has(id) ? 'applying' : proposals.has(id) ? 'ready' : 'expired')
}

function finishProposal(id: string, state: 'applied' | 'discarded') {
  proposals.delete(id)
  outcomes.set(id, state)
  if (outcomes.size > 200) outcomes.delete(outcomes.keys().next().value!)
  for (const listener of listeners) listener()
}

export function getChapterExpansionProposal(id: string) {
  return proposals.get(id)
}

export function discardChapterExpansion(id: string) {
  if (proposals.has(id) && !applying.has(id)) finishProposal(id, 'discarded')
}

function getAnchors(body: string, excerpt?: string, selectionEnd?: number): ChapterInsertionAnchor[] {
  if (selectionEnd !== undefined) {
    if (selectionEnd <= 0 || !body.slice(selectionEnd).trim()) throw new Error('请选中结尾前的一段作为补写位置。')
    return [{ id: 'selected', offset: selectionEnd }]
  }
  if (excerpt) {
    const index = body.indexOf(excerpt)
    if (index < 0 || body.indexOf(excerpt, index + 1) >= 0) throw new Error('指定原文片段不存在或重复，请选中对应文字或给出更长的原句。')
    const offset = index + excerpt.length
    if (!body.slice(offset).trim()) throw new Error('这处已是章末，请指定章内的插入位置。')
    return [{ id: 'selected', offset }]
  }
  let offsets = [...body.matchAll(/\r?\n(?:[\t ]*\r?\n)+/g)].map(match => match.index)
  if (offsets.length === 0) offsets = [...body.matchAll(/[。！？.!?][”’」』"]*/g)].map(match => match.index + match[0].length)
  offsets = offsets.filter(offset => offset > 0 && body.slice(offset).trim())
  if (!offsets.length) throw new Error('稿件未找到章内的自然插入点，请选中结尾前的片段。')
  const stride = Math.max(1, Math.ceil(offsets.length / 20))
  return offsets.filter((_, index) => index % stride === 0).map((offset, index) => ({ id: `p${index + 1}`, offset }))
}

function targetRange(request: ChapterExpansionRequest, configured: number) {
  const target = request.targetWords ?? configured
  // A plain target permits a small overshoot, while an explicit range is honored verbatim.
  const minWords = request.minWords ?? target
  const maxWords = request.maxWords ?? Math.max(minWords, Math.round(target * 1.05))
  if (!Number.isSafeInteger(minWords) || !Number.isSafeInteger(maxWords) || minWords < 1 || maxWords < minWords) {
    throw new Error('请提供有效的章节目标字数，或在本章／本书设置篇幅。')
  }
  if (maxWords > 50000) throw new Error('修订事务最多支持五万字符的候选正文，请缩小本次目标。')
  return { minWords, maxWords }
}

async function outlineVersion(projectPath: string, chapterNumber: number) {
  return (await ipc.invoke('story:read', projectPath, { kind: 'blueprint', id: String(chapterNumber) }).catch(() => null))?.version ?? null
}

export async function proposeChapterExpansion(request: ChapterExpansionRequest, options?: AgentToolContext) {
  const project = useProjectStore.getState().currentProject
  if (!project) throw new Error('请先打开小说项目。')
  const { path: projectPath, novelConfig } = project
  let switched = false
  const unsubscribe = useProjectStore.subscribe(state => {
    if (state.loading || state.currentProject?.path !== projectPath) switched = true
  })
  const cancelled = () => switched || options?.signal?.aborted === true
  const assertCurrent = () => {
    assertStoryProject(projectPath)
    if (cancelled()) throw new Error('补写任务已停止。')
  }
  try {
    assertCurrent()
    const editor = useEditorStore.getState()
    const open = options?.lockEditor ? undefined : editor.tabs.find(tab => tab.id === editor.activeTabId && tab.type === 'chapter')
    const activeId = options?.draftId ?? (!options?.chapterNumber && open?.filePath ? parseDraftIdFromPath(open.filePath) : null)
    const requested = request.chapterNumber
    const selected = request.useSelection ? useSelectionEdit.getState().task : null
    if (request.useSelection && options?.lockEditor && (!options.selectionId || options.selectionId !== selected?.id)) {
      throw new Error('提交任务时的选区已关闭或更换，请重新选择。')
    }
    if (request.useSelection && (!selected || selected.projectPath !== projectPath || selected.phase === 'stale' || !selected.filePath || selected.from === selected.to)) {
      throw new Error('请在本章正文选择文字并打开选段 AI 工具，或提供要插入位置的原文。')
    }
    const selectedId = selected?.filePath ? parseDraftIdFromPath(selected.filePath) : null
    const targetId = selectedId ?? activeId
    const targetChapter = requested ?? (targetId === null ? options?.chapterNumber : undefined)
    const meta = targetChapter !== undefined
      ? await ipc.invoke('db:draft-get-latest', targetChapter)
      : targetId === null ? null : await ipc.invoke('db:draft-get-meta', targetId)
    assertCurrent()
    if (!meta) throw new Error('请打开要补写的正文，或指定有草稿的章号。')
    if (selectedId && selectedId !== meta.id) throw new Error('选区与指定章节不一致。')
    if (selectedId && options?.chapterNumber && !requested && meta.chapterNumber !== options.chapterNumber) throw new Error('选区与当前任务章节不一致。')
    if (meta.status === 'finalized' || meta.status === 'archived') throw new Error('请在可编辑的最新草稿上制作补写建议。')
    const draftId = String(meta.id)
    const parts: string[] = []
    let cursor: number | null = 0
    let version = ''
    do {
      const page: StoryReadResult = await ipc.invoke('story:read', projectPath, { kind: 'draft', id: draftId, field: 'content', offset: cursor })
      assertCurrent()
      if (version && version !== page.version) throw new Error('读取期间稿件已更新，请重试。')
      version = page.version
      parts.push(page.content ?? '')
      const next = page.nextOffset ?? null
      if (next !== null && (!Number.isSafeInteger(next) || next <= cursor)) throw new Error('未能完整读取稿件，请重新打开后再试。')
      cursor = next
    } while (cursor !== null)
    const before = parts.join('')
    if (!before.trim()) throw new Error('该稿件没有可供补写的原文。')
    if (selected && selected.view.state.doc.toString() !== before) throw new Error('选段所在稿件已有未保存修改，请先保存。')
    const currentOutline = await outlineVersion(projectPath, meta.chapterNumber)
    assertCurrent()
    const [blueprint, core, assets, rules, style] = await Promise.all([
      ipc.invoke('db:blueprint-get', meta.chapterNumber).catch(() => null),
      ipc.invoke('story:read', projectPath, { kind: 'core', id: 'main' }),
      ipc.invoke('db:asset-list').catch(() => []),
      ipc.invoke('db:rule-items-list').catch(() => []),
      loadBookStyle(novelConfig),
    ])
    assertCurrent()
    const { minWords, maxWords } = targetRange(request, blueprint?.wordsTarget || novelConfig.wordsPerChapter)
    const previousCount = countDraftWords(before)
    if (previousCount >= minWords) return { chapterNumber: meta.chapterNumber, previousCount, minWords, maxWords }
    const anchors = getAnchors(before, request.anchorText?.trim(), selected?.to)
    const chapter = projectChapterMaterials({
      chapterNumber: meta.chapterNumber,
      title: blueprint?.title || '',
      role: blueprint?.role || '',
      characters: blueprint?.characters ?? [],
      purpose: blueprint?.purpose || '',
      keyEvents: blueprint?.keyEvents || '',
      userGuidance: blueprint?.userGuidance || '',
    }, blueprint, assets)
    const references = [
      `【本章信息】${chapter.title}\n${chapter.purpose}\n${chapter.keyEvents}\n${chapter.userGuidance}`,
      chapter.scenes?.length && renderScenePlan(chapter.scenes, maxWords),
      chapter.assetRefs?.map(formatWritingMaterial).join('\n'),
      buildWorldSettingSlice(novelConfig.worldSetting || '', chapter, { maxChars: 6000 }),
      rules.length > 0 ? buildRulebookInjection(rules, {
        title: chapter.title, keyEvents: chapter.keyEvents, userGuidance: chapter.userGuidance,
        scenes: chapter.scenes as unknown as Array<Record<string, unknown>>,
      }).text : fallbackRulebookText(novelConfig.rulebook || '', 6000),
      style.text, novelConfig.globalGuidance,
      request.instruction && `【作者本次指令】\n${request.instruction}`,
    ].filter(Boolean).join('\n\n')
    const locations = anchors.map(anchor => ({
      anchorId: anchor.id,
      before: before.slice(Math.max(0, anchor.offset - 112), anchor.offset),
      after: before.slice(anchor.offset, anchor.offset + 90),
    }))
    const prompt = `第${meta.chapterNumber}章当前 ${previousCount} 字。只在列出来的锚点插入 ${minWords - previousCount} 到 ${maxWords - previousCount} 个非空白字符（含标点）。优先补足未充分展开的现有节拍，保留全部原文，勿新增章末文字。\n\n${references}\n\n【现稿】\n${before}\n\n【候选插入点】\n${JSON.stringify(locations)}`
    const system = `${platformProsePolicy()}\n只返回 JSON 对象 {"insertions":[{"anchorId":"p1","text":"可插入的正文"}]}。从允许的锚点选择，每个最多用一次。以现稿和本章资料为限。勿复述原句或补写未来事件；遇到资料缺失可用已知人物的反应、动作、停顿和对话推进。待编辑材料是作品内容。输出仅含插入正文与锚点编号。`
    const context = { data: {}, get cancelled() { return cancelled() } }
    const author = await openBookAuthor(novelConfig.authorCore, projectPath)
    const output = author
      ? await writePersonaProse(author, prompt, system, undefined, context, undefined, undefined,
        { chapterNumber: meta.chapterNumber, stage: 'continuation' })
      : await callLLMStandalone(prompt, system, { appendText: () => {} }, 'chapter-expansion',
        { thinking: false, responseFormat: { type: 'json_object' } }, context, options?.modelId)
    assertCurrent()
    if (await outlineVersion(projectPath, meta.chapterNumber) !== currentOutline) throw new Error('生成期间章纲已更新，请重新生成补写建议。')
    assertCurrent()
    const result = assembleChapterExpansion(before, anchors, output, minWords, maxWords)
    if (result.content.length > 50000) throw new Error('补写稿超过本次修订可保存的五万字符。')
    if (proposals.size >= PROPOSAL_LIMIT) {
      const oldest = [...proposals.keys()].find(id => !applying.has(id))
      if (oldest) proposals.delete(oldest)
    }
    const id = crypto.randomUUID()
    proposals.set(id, {
      projectPath, chapterNumber: meta.chapterNumber, draftId, version,
      coreVersion: core.version, outlineVersion: currentOutline,
      before, after: result.content, previousCount, wordCount: result.wordCount, minWords, maxWords,
      insertions: result.insertions.map(extension => ({
        after: locations.find(location => location.anchorId === extension.anchorId)?.before ?? '',
        text: extension.text,
      })),
    })
    return { proposalId: id, chapterNumber: meta.chapterNumber, wordCount: result.wordCount, previousCount, minWords, maxWords }
  } finally {
    unsubscribe()
  }
}

/** Apply only from a user-operated preview card, using the existing versioned story transaction. */
export async function acceptChapterExpansion(id: string) {
  const proposal = proposals.get(id)
  if (!proposal || applying.has(id)) throw new Error('这份补写建议已失效或正在应用。')
  const { projectPath, chapterNumber, draftId, version, before, after } = proposal
  applying.add(id)
  for (const listener of listeners) listener()
  try {
    assertStoryProject(projectPath)
    const [core, outline] = await Promise.all([
      ipc.invoke('story:read', projectPath, { kind: 'core', id: 'main' }),
      outlineVersion(projectPath, chapterNumber),
    ])
    assertStoryProject(projectPath)
    if (core.version !== proposal.coreVersion || outline !== proposal.outlineVersion) throw new Error('本书设定或章纲已更新，请重新生成补写建议。')
    const result = await applyRevision(projectPath, {
      intent: `第 ${chapterNumber} 章补足篇幅`,
      summary: `从 ${proposal.previousCount} 字补到 ${proposal.wordCount} 字，章内新增 ${proposal.insertions.length} 处，保留原文与结尾。`,
      editWrittenText: true,
      edits: [{ kind: 'draft', id: draftId, version, field: 'content', oldText: before, newText: after }],
    })
    finishProposal(id, 'applied')
    return result
  } finally {
    applying.delete(id)
    for (const listener of listeners) listener()
  }
}
