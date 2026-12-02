import { useProjectStore } from '../../../stores/project-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { buildAgentTool } from '../tool-registry'
import { parseDraftIdFromPath } from '../../editor-persistence'
import { ipc } from '../../ipc-client'
import type { DraftMeta } from '../../../../electron/repositories/draft-repository'
import type { ReviewChapterCommand as ChapterReview } from '../../workflows/commands/review-chapter.command'

import { missingChapterRanges, requestedRange } from '../chapter-range'

interface ChapterReceipt {
  chapter: number
  draft: number
  version: number
  report: number
  findings: number
  summary: string
  issues: NonNullable<ChapterReview['receipt']>['issues']
}

export const reviewChaptersTool = buildAgentTool({
  name: 'review_chapters', userFacingName: '审稿', source: 'builtin',
  isReadOnly: false, requiresConfirmation: false, timeoutMs: 60 * 60 * 1000, maxResultChars: 16000,
  description: '用平台审稿流程逐章生成新报告。审本章省略章号，按打开的稿件版本审；指定连续章节则审每章最新有效稿。可聚焦特定问题。只查询已有意见请用 read_review_findings。',
  inputSchema: { type: 'object', properties: {
    start_chapter: { type: 'integer', description: '作者明确指定的起始章；“审本章”时省略。' },
    end_chapter: { type: 'integer', description: '含结束章；只审一章时省略。' },
    focus: { type: 'string', description: '作者本次额外关心的检查项。' },
  } },
  execute: async (args, options) => {
    const state = useProjectStore.getState()
    const projectPath = state.currentProject?.path
    if (!projectPath || state.loading) throw new Error('请先打开小说项目')
    const editor = useEditorStore.getState()
    const active = options?.lockEditor ? undefined : editor.tabs.find(tab => tab.id === editor.activeTabId && tab.type === 'chapter')
    const activeId = options?.draftId ?? (!options?.chapterNumber && active?.filePath && parseDraftIdFromPath(active.filePath))
    const range = requestedRange(args.start_chapter ?? (activeId ? undefined : options?.chapterNumber), args.end_chapter)
    if (!range && !activeId) throw new Error('请指定要审的章号，或在正文区打开稿件')
    if (args.focus !== undefined && typeof args.focus !== 'string') throw new Error('审稿侧重应为文字')
    const focus = args.focus as string | undefined
    let switched = false
    const stop = useProjectStore.subscribe(s => {
      if (s.loading || s.currentProject?.path !== projectPath) switched = true
    })
    const cancelled = () => switched || options?.signal?.aborted === true
    const receipts: ChapterReceipt[] = []
    const failed: Array<{ chapter: number; reason: string }> = []
    const missing: Array<[number, number]> = []
    let attempted = 0
    try {
      let targets: DraftMeta[]
      if (range) {
        const chapters = new Map<number, DraftMeta>()
        for (const draft of await ipc.invoke('db:draft-list-all')) {
          if (draft.status === 'archived' || draft.chapterNumber < range.start || draft.chapterNumber > range.end) continue
          const existing = chapters.get(draft.chapterNumber)
          if (!existing || existing.version < draft.version) chapters.set(draft.chapterNumber, draft)
        }
        targets = [...chapters.values()].sort((a, b) => a.chapterNumber - b.chapterNumber)
        missing.push(...missingChapterRanges(range, targets.map(t => t.chapterNumber)))
      } else {
        const draft = await ipc.invoke('db:draft-get-meta', Number(activeId))
        if (!draft) throw new Error('打开的稿件已不存在')
        targets = [draft]
      }
      const { ReviewChapterCommand } = await import('../../workflows/commands/review-chapter.command')
      for (const target of targets) {
        if (cancelled()) break
        attempted++
        try {
          const draft = await ipc.invoke('db:draft-get-full', target.id)
          if (!draft || draft.chapterNumber !== target.chapterNumber || draft.version !== target.version) throw new Error('稿件已变更')
          if (cancelled()) throw new Error('任务已停止')
          const callbacks = {
            log: (message: string) => {
              if (!cancelled()) useWorkflowStore.getState().addLog('info', `[审稿 ${attempted}/${targets.length} · 第${target.chapterNumber}章] ${message}`)
            },
            setProgress: () => {}, appendText: () => {},
          }
          const cmd = new ReviewChapterCommand({
            expectedProjectPath: projectPath, draftPath: 'moshu://draft/' + draft.id,
            chapterNumber: draft.chapterNumber, draftContent: draft.content, reviewFocus: focus,
            modelId: options?.modelId, silent: true,
          })
          await cmd.execute({ step: null, callbacks, context: { data: {}, get cancelled() { return cancelled() } } })
          if (!cmd.receipt) throw new Error('没有生成审稿报告')
          receipts.push({ chapter: draft.chapterNumber, draft: draft.id, version: draft.version, report: cmd.receipt.reportId,
            findings: cmd.receipt.findings, summary: cmd.receipt.summary.slice(0, 260), issues: cmd.receipt.issues })
        } catch (error) {
          failed.push({ chapter: target.chapterNumber, reason: error instanceof Error ? error.message : String(error) })
        }
      }
      const complete = !cancelled() && missing.length === 0 && failed.length === 0 && receipts.length === targets.length
      const content = JSON.stringify({ complete, reviewedCount: receipts.length, failedCount: failed.length,
        missingChapterRanges: missing, unattemptedCount: targets.length - attempted,
        unattemptedChapters: targets.slice(attempted).map(d => d.chapterNumber),
        stopped: cancelled(), failures: failed, reports: receipts })
      return { success: complete, content }
    } finally {
      stop()
    }
  },
})
