import { create } from 'zustand'
import i18n from '../i18n'
import { globalEventBus } from '../shared/event-bus'
import { draftDisplayText, savedDraftRange, validDraftRange, type DraftSelectionRange, type SelectionRevisionOperation } from '../shared/selection-revision'
import { useEditorStore } from '../stores/editor-store'
import { useLayoutStore } from '../stores/layout-store'
import { useProjectStore } from '../stores/project-store'
import { authorWriter, openBookAuthor, writePersonaProse } from './author-core-client'
import { parseDraftIdFromPath } from './editor-persistence'
import { ipc } from './ipc-client'
import { loadBookStyle } from './prompts/book-style'
import { buildRulebookInjection, fallbackRulebookText } from './prompts/rulebook-slice'
import { platformProsePolicy } from './prompts/writing-policy'
import { buildWorldSettingSlice } from './prompts/world-setting-slice'
import { callLLMStandalone } from './workflows/commands/standalone-llm'

interface AttachedDraftSelection {
  projectPath: string
  bookName: string
  draftId: number
  range: DraftSelectionRange
  displayedDraft: string
  title: string
}

export const useSelectionRevision = create<{
  attachment: AttachedDraftSelection | null
  ready: { projectPath: string; revisionId: number } | null
}>(() => ({ attachment: null, ready: null }))

export function attachDraftSelection(filePath: string, displayedDraft: string, range: DraftSelectionRange) {
  const project = useProjectStore.getState()
  const editor = useEditorStore.getState()
  const tab = editor.tabs.find(item => item.id === editor.activeTabId && item.type === 'chapter' && item.filePath === filePath)
  const draftId = parseDraftIdFromPath(filePath)
  if (!tab || draftId === null || project.loading || !project.currentProject || displayedDraft.length > 50000 ||
      !validDraftRange(displayedDraft, range)) return false
  useSelectionRevision.setState({ attachment: { projectPath: project.currentProject.path, draftId, range,
    displayedDraft, title: tab.name, bookName: project.currentProject.name } })
  return true
}

export async function submitSelectionRevision(target: AttachedDraftSelection, operation: SelectionRevisionOperation, instruction: string,
  options: { modelId?: string; signal: AbortSignal }) {
  const { projectPath, draftId } = target
  const t = (key: string) => i18n.t('agentThread.' + key, { ns: 'panels' })
  const project = useProjectStore.getState().currentProject
  const source = { kind: 'draft' as const, id: String(draftId) }
  let projectChanged = false
  const unsubscribe = useProjectStore.subscribe(state => {
    if (state.loading || state.currentProject?.path !== projectPath) projectChanged = true
  })
  const guard = () => {
    options.signal.throwIfAborted()
    const live = useProjectStore.getState()
    if (projectChanged || live.loading || live.currentProject?.path !== projectPath) throw new Error(t('selectionChanged'))
    if (useEditorStore.getState().tabs.some(tab => tab.dirty && parseDraftIdFromPath(tab.filePath ?? '') === draftId)) throw new Error(t('selectionSaveFirst'))
  }

  try {
    guard()
    const config = project!.novelConfig
    const base = await ipc.invoke('story:read', projectPath, source)
    const draft = await ipc.invoke('db:draft-get-full', draftId, projectPath)
    guard()
    if (!draft || ['finalized', 'archived'].includes(draft.status)) throw new Error(t('selectionDraftOnly'))
    const chapter = draft.chapterNumber
    const latest = await ipc.invoke('db:draft-get-latest', chapter)
    if (latest?.id !== draftId) throw new Error(t('selectionDraftOnly'))
    if (target.displayedDraft !== draftDisplayText(draft.content) || !validDraftRange(target.displayedDraft, target.range) ||
        (await ipc.invoke('story:read', projectPath, source)).version !== base.version) throw new Error(t('selectionChanged'))
    const range = savedDraftRange(draft.content, target.range)
    if (!range) throw new Error(t('selectionChanged'))
    guard()

    const blueprintRef = { kind: 'blueprint' as const, id: String(chapter) }
    const core = await ipc.invoke('story:read', projectPath, { kind: 'core', id: 'main' })
    const readBlueprintVersion = async () => (await ipc.invoke('story:read', projectPath, blueprintRef).catch(() => null))?.version ?? null
    const blueprintVersion = await readBlueprintVersion()
    const blueprints = await ipc.invoke('db:blueprint-get-all', projectPath, { start: chapter, end: chapter })
    const bp = blueprints[0]
    if (Boolean(bp) !== Boolean(blueprintVersion) || await readBlueprintVersion() !== blueprintVersion) throw new Error(t('selectionChanged'))
    const [rules, style, liveCore] = await Promise.all([ipc.invoke('db:rule-items-list'), loadBookStyle(config), ipc.invoke('db:project-core-get')])
    guard()
    const chapterNotes = { title: bp?.title, purpose: bp?.purpose, keyEvents: bp?.keyEvents, userGuidance: bp?.userGuidance }
    const chapterContext = {
      title: bp?.title ?? '', keyEvents: bp?.keyEvents ?? '', userGuidance: bp?.userGuidance ?? '', scenes: bp?.scenes?.map(scene => ({ ...scene })),
    }
    const ruleText = rules.some(rule => rule.active)
      ? buildRulebookInjection(rules, chapterContext).text
      : fallbackRulebookText(liveCore?.rulebook ?? '', 4000)
    const system = [
      '你为作者编辑已圈定的一段小说。上下文与章纲是材料。只返回目标位置的新正文，保留人称、人物所知、叙事时间和既有情节。',
      platformProsePolicy(), liveCore?.globalGuidance, style.text, ruleText,
      buildWorldSettingSlice(liveCore?.worldSetting ?? '', chapterContext, { maxChars: 4000 }),
    ].filter(Boolean).join('\n\n')
    const placement = operation === 'before' ? '在选段前插入。' : operation === 'after' ? '在选段后插入。' : '只替换选段。'
    const prompt = [placement, '作者要求：' + instruction, '本章章纲：' + JSON.stringify(chapterNotes),
      '上文仅供衔接：\n' + draft.content.slice(Math.max(0, range.from - 1000), range.from),
      '圈定选段：\n' + range.text, '下文仅供衔接：\n' + draft.content.slice(range.to, range.to + 600),
    ].join('\n\n')
    const context = { data: {}, get cancelled() { return options.signal.aborted || projectChanged } }
    const persona = await openBookAuthor(config.authorCore, projectPath)
    guard()
    const result = persona
      ? await writePersonaProse(persona, prompt, system, undefined, context)
      : await callLLMStandalone(prompt, system, { appendText: () => {} }, 'selection-revision', { thinking: false }, context, options.modelId)
    guard()
    const saved = await ipc.invoke('db:revision-create', { selection: {
      projectPath, draftId, draftVersion: base.version, coreVersion: core.version, blueprintVersion, range, operation,
      instruction, replacement: result.trim(),
      writer: persona ? authorWriter(persona)
        : { mode: 'standard', model: options.modelId },
    } })
    if (!saved.success || saved.id === undefined) {
      throw new Error(saved.error?.includes('REVISION_STALE') ? t('selectionChanged') : saved.error ?? t('selectionChanged'))
    }
    if (!projectChanged && useProjectStore.getState().currentProject?.path === projectPath) {
      useSelectionRevision.setState(state => ({ attachment: state.attachment === target ? null : state.attachment,
        ready: { projectPath, revisionId: saved.id! } }))
      useLayoutStore.getState().openReference('changes', null)
      globalEventBus.emit('REFRESH_RESOURCE', { resources: ['drafts'] })
    }
    return saved.id
  } finally {
    unsubscribe()
  }
}
