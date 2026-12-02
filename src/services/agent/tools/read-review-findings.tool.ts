/**
 * read_review_findings — 读取章节审稿问题台账
 */
import i18n from '../../../i18n'
import { buildAgentTool } from '../tool-registry'
import { ipc } from '../../ipc-client'
import { useProjectStore } from '../../../stores/project-store'
import { useEditorStore } from '../../../stores/editor-store'
import { parseDraftIdFromPath } from '../../editor-persistence'
import { isFindingForDraft } from '../../review/finding-scope'
import type { ReviewFinding, ReviewFindingStatus } from '../../../../electron/repositories/review-finding-repository'

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'panels', ...opts })

const STATUSES: ReviewFindingStatus[] = ['open', 'fixed', 'ignored']

export const readReviewFindingsTool = buildAgentTool({
  name: 'read_review_findings',
  description: t('agent.tools.readReviewFindings.desc'),
  source: 'builtin',
  inputSchema: {
    type: 'object',
    properties: {
      chapter_number: {
        type: 'string',
        description: t('agent.tools.readReviewFindings.chapterNumberDesc'),
      },
      status: {
        type: 'string',
        description: t('agent.tools.readReviewFindings.statusDesc'),
        enum: [...STATUSES],
      },
      draft_id: { type: 'integer', description: '可选：查询指定稿件版本。默认查询本章已打开的版本或最新有效稿。' },
    },
    required: ['chapter_number'],
  },
  requiresConfirmation: false,
  isReadOnly: true,
  execute: async (args, context) => {
    const project = useProjectStore.getState().currentProject
    if (!project) return { success: false, content: '', error: t('agent.tools.noProject') }

    const chapterNumber = Number(args.chapter_number ?? context?.chapterNumber)
    if (!Number.isSafeInteger(chapterNumber) || chapterNumber < 1) {
      return { success: false, content: '', error: t('agent.tools.readReviewFindings.invalidChapter') }
    }
    const rawStatus = args.status as string | undefined
    if (rawStatus && !STATUSES.includes(rawStatus as ReviewFindingStatus)) {
      return { success: false, content: '', error: t('agent.tools.readReviewFindings.invalidStatus', { status: rawStatus }) }
    }

    try {
      const editor = useEditorStore.getState()
      const tab = context?.lockEditor ? undefined : editor.tabs.find(f => f.id === editor.activeTabId && f.type === 'chapter')
      const all = await ipc.invoke('db:draft-list', chapterNumber)
      const openId = context?.chapterNumber === chapterNumber
        ? context.draftId
        : !context?.chapterNumber && tab?.filePath ? parseDraftIdFromPath(tab.filePath) : null
      const target = args.draft_id === undefined
        ? all.find(d => d.id === openId) ?? [...all].reverse().find(d => d.status !== 'archived')
        : all.find(d => d.id === args.draft_id)
      if (args.draft_id !== undefined && !target) throw new Error('该章没有指定的稿件版本')
      const previous: ReviewFinding[] = await ipc.invoke(
        'db:review-finding-list', chapterNumber, rawStatus as ReviewFindingStatus | undefined,
      )
      if (useProjectStore.getState().currentProject?.path !== project.path) throw new Error('项目已切换')
      const findings = previous.filter(f => isFindingForDraft(f, target?.id ?? ''))
      if (findings.length === 0) {
        return { success: true, content: t('agent.tools.readReviewFindings.empty', { chapter: chapterNumber }) }
      }
      const lines = findings.map(f => {
        const evidence = f.evidence ? `（证据：${f.evidence}）` : ''
        return `- [#${f.id}][${f.severity}][${f.status}] ${f.category}：${f.message}${evidence}`
      })
      return {
        success: true,
        content: `${t('agent.tools.readReviewFindings.title', { chapter: chapterNumber, count: findings.length })}\n${lines.join('\n')}`,
      }
    } catch (error) {
      return { success: false, content: '', error: t('agent.tools.readReviewFindings.readFailed', { error: String(error) }) }
    }
  },
})
