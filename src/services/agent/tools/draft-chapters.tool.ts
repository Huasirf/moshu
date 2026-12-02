import { useProjectStore } from '../../../stores/project-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useWorkflowStore, type WorkflowContext } from '../../../stores/workflow-store'
import { ipc } from '../../ipc-client'
import { parseDraftIdFromPath } from '../../editor-persistence'
import { toChapterScenes } from '../../blueprint-scenes'
import { buildAgentTool } from '../tool-registry'
import { openConfiguredProse, type ActiveAuthor } from '../../author-core-client'
import { missingChapterRanges, requestedRange } from '../chapter-range'
import type { BlueprintData } from '../../../../electron/repositories/blueprint-repository'
import type { GenerateDraftCommand as DraftCommand } from '../../workflows/commands/generate-draft.command'

const activeDrafts = new Set<string>()

function hasStoryPlan(bp: BlueprintData): boolean {
  return !!([bp.keyEvents, bp.purpose, bp.userGuidance, bp.suspenseHook].some(text => text?.trim()) ||
    bp.scenes?.some(s => s && (s.title?.trim() || s.summary?.trim() || s.goal?.trim() || s.conflict?.trim() ||
      s.turn?.trim() || s.beats?.length)))
}

export const draftChaptersTool = buildAgentTool({
  name: 'draft_chapters', userFacingName: '按章纲起草', source: 'builtin', requiresConfirmation: false,
  isReadOnly: false, timeoutMs: 60 * 60 * 1000, maxResultChars: 16000,
  description: '按照本书当前章纲、分场、素材、文风与作者配置起草尚无正文的章节。只保存候选稿；可按首末章批量执行。已有有效稿会跳过。改已有正文使用对应的改稿工具，审稿使用 review_chapters。',
  inputSchema: { type: 'object', properties: {
    start_chapter: { type: 'integer', description: '起始章号；只写当前已打开章节时可省略。' },
    end_chapter: { type: 'integer', description: '批量起草时的结束章号（含）。' },
    instruction: { type: 'string', description: '作者本次明确提出的写作侧重，仅应用于这次起草。' },
  } },
  execute: async (args, options) => {
    const state = useProjectStore.getState()
    const path = state.currentProject?.path
    if (!path || state.loading) throw new Error('请先打开小说项目')
    if (args.instruction !== undefined && typeof args.instruction !== 'string') throw new Error('写作侧重应为文字')
    const instruction = args.instruction as string | undefined
    let stopped = !!options?.signal?.aborted
    const cancelled = () => stopped || options?.signal?.aborted === true
    const stopListening = useProjectStore.subscribe(s => {
      if (s.loading || s.currentProject?.path !== path) stopped = true
    })
    try {
      let range = requestedRange(args.start_chapter, args.end_chapter)
      if (!range) {
        const editor = useEditorStore.getState()
        const open = options?.lockEditor ? undefined : editor.tabs.find(t => t.id === editor.activeTabId)
        const id = options?.draftId ?? (open?.filePath && parseDraftIdFromPath(open.filePath))
        const number = options?.chapterNumber ?? open?.chapterNumber ?? (id ? (await ipc.invoke('db:draft-get-meta', id))?.chapterNumber : undefined)
        if (!number) throw new Error('请指定章号，例如“按第 8 章章纲写正文”')
        range = { start: number, end: number }
      }
      if (cancelled()) throw new Error('任务已取消')
      const plans = await ipc.invoke('db:blueprint-get-all', path, range)
      const chapters = plans.map(bp => bp.chapterNumber)
      const missing = missingChapterRanges(range, chapters)
      const created: Array<{ chapter: number } & NonNullable<DraftCommand['receipt']>> = []
      const skipped: Array<{ chapter: number; reason: string; draftId?: number; version?: number }> = []
      const failed: Array<{ chapter: number; reason: string }> = []
      const { GenerateDraftCommand } = await import('../../workflows/commands/generate-draft.command')
      let binding: Promise<ActiveAuthor | null> | undefined
      let preceding: { chapter: number; ending: string } | undefined
      let attempted = 0
      for (const outline of plans) {
        if (cancelled()) break
        attempted++
        const chapter = outline.chapterNumber
        const key = JSON.stringify([path, chapter])
        const inWorkflow = useWorkflowStore.getState().activeRuns.some(r => r.chapterNumber === chapter &&
          (r.status === 'running' || r.status === 'waiting' || r.status === 'paused'))
        if (activeDrafts.has(key) || inWorkflow) {
          failed.push({ chapter, reason: '本章另有任务在进行' })
          continue
        }
        activeDrafts.add(key)
        try {
          const source = await ipc.invoke('db:draft-candidate-state', path, chapter)
          if (cancelled()) throw new Error('任务已停止')
          if (source.existing) {
            skipped.push({ chapter, reason: '已有正文', draftId: source.existing.id, version: source.existing.version })
            continue
          }
          if (!hasStoryPlan(outline)) throw new Error('章纲尚无事件或分场内容')
          const hasEdits = () => useEditorStore.getState().tabs.some(tab => tab.type === 'chapter' && tab.dirty &&
            (tab.chapterNumber === chapter || source.draftIds.includes(parseDraftIdFromPath(tab.filePath || '') ?? -1)))
          if (hasEdits()) throw new Error('本章已有未保存的正文编辑')
          const context: WorkflowContext = { data: {}, get cancelled() { return cancelled() || hasEdits() } }
          const previousEnding = preceding?.chapter === chapter - 1 ? preceding.ending : undefined
          binding ??= openConfiguredProse(state.currentProject?.novelConfig?.authorCore, path)
          const bound = await binding
          const cmd = new GenerateDraftCommand({
            chapterNumber: chapter, title: outline.title, role: outline.role, purpose: outline.purpose,
            characters: outline.characters ?? [], keyEvents: outline.keyEvents, suspenseHook: outline.suspenseHook,
            scenes: toChapterScenes(outline.scenes), wordsTarget: outline.wordsTarget || undefined,
            userGuidance: [outline.userGuidance, instruction?.trim()].filter(Boolean).join('\n'),
          }, options?.modelId, true, { outline, previousEnding }, bound ?? undefined)
          const log = (message: string) => {
            if (!cancelled()) useWorkflowStore.getState().addLog('info', '[起草 ' + attempted + '/' + plans.length + ' · 第' + chapter + '章] ' + message)
          }
          const body = await cmd.execute({ context, step: null, callbacks: { log, setProgress: () => {}, appendText: () => {} } })
          if (!cmd.receipt) throw new Error('候选稿未保存')
          created.push({ chapter, ...cmd.receipt })
          preceding = { chapter, ending: body.slice(-600) }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          if (reason.includes('DRAFT_ALREADY_EXISTS')) skipped.push({ chapter, reason: '已有其他任务保存正文' })
          else failed.push({ chapter, reason: reason.includes('DRAFT_OUTLINE_CHANGED') ? '生成期间章纲已更改，请按新版章纲起草' : reason })
        } finally {
          activeDrafts.delete(key)
        }
      }
      const complete = !cancelled() && !failed.length && !missing.length
      const content = JSON.stringify({ complete, createdCount: created.length, skippedCount: skipped.length,
        failedCount: failed.length, missingOutlineRanges: missing, stopped: cancelled(), unattemptedChapters: chapters.slice(attempted),
        failures: failed, skipped, candidates: created })
      const artifacts = created.map(draft => ({ type: 'chapter_draft' as const, projectPath: path,
        draftId: draft.draftId, path: 'moshu://draft/' + draft.draftId,
        name: '第' + draft.chapter + '章 · v' + draft.version }))
      return { success: complete, content, artifacts }
    } finally {
      stopListening()
    }
  },
})
