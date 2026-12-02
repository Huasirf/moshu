import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { draftChaptersTool } from '../tools/draft-chapters.tool'
import { GenerateDraftCommand } from '../../workflows/commands/generate-draft.command'
import { useProjectStore } from '../../../stores/project-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { ipc } from '../../ipc-client'

vi.mock('../../narrative-consistency', () => ({ buildCanonContext: async () => { throw new Error('fixture') } }))

const chapters = [1, 2, 3, 5].map(n => ({ chapterNumber: n, title: '码头' + n, keyEvents: '第' + n + '站检票',
  purpose: '', role: '', characters: [], suspenseHook: '', userGuidance: '', wordsTarget: 150, scenes: [] }))
const prose = '阿棠在渡口等船。'.repeat(24) + '她终于交出了贴身的船票。'
function setup(interrupt?: () => void) {
  const db = vi.spyOn(ipc, 'invoke').mockImplementation(async (ch, ...args) => {
    if (ch === 'db:blueprint-get-all') {
      const range = args[1] as { start: number; end: number } | undefined
      return (range ? chapters.filter(c => c.chapterNumber >= range.start && c.chapterNumber <= range.end) : chapters) as never
    }
    if (ch === 'db:project-core-get' || ch === 'db:draft-get-finalized') return null as never
    if (ch === 'db:draft-candidate-state') return { existing: args[1] === 3 ? { id: 30, version: 2 } : null, draftIds: [] } as never
    if (ch === 'db:timeline-context') return '' as never
    if (ch === 'db:draft-next-version') return 1 as never
    if (ch === 'db:draft-create') {
      const data = args[0] as { chapterNumber: number }
      if (data.chapterNumber === 5) return { success: false, error: 'DRAFT_OUTLINE_CHANGED' } as never
      return { success: true, id: 10 + data.chapterNumber, version: 1 } as never
    }
    return [] as never
  })
  const prompts: string[] = []
  vi.spyOn(GenerateDraftCommand.prototype as unknown as { callLLM: (prompt: string) => Promise<string> }, 'callLLM')
    .mockImplementation(async prompt => { prompts.push(prompt); interrupt?.(); return prose })
  return { db, prompts }
}
beforeEach(() => {
  useProjectStore.setState({ currentProject: { path: 'F:/books/test', novelConfig: {} } as never, loading: false })
  useEditorStore.setState({ tabs: [], activeTabId: null })
  useWorkflowStore.setState({ activeRuns: [] })
})
afterEach(() => { vi.restoreAllMocks() })

it('writes from the outline with the normal generation command, preserves existing text, reports partial failures', async () => {
  const { db, prompts } = setup()
  const result = await draftChaptersTool.execute({ start_chapter: 1, end_chapter: 5, instruction: '注意发车时间' })
  expect(result.success).toBe(false)
  expect(JSON.parse(result.content)).toMatchObject({ createdCount: 2, skippedCount: 1,
    skipped: [{ chapter: 3, draftId: 30 }], missingOutlineRanges: [[4, 4]], failures: [{ chapter: 5 }],
    candidates: [{ chapter: 1, draftId: 11 }, { chapter: 2, draftId: 12 }] })
  expect(prompts).toHaveLength(3)
  expect(prompts[0]).toContain('第1站检票')
  expect(prompts[0]).toContain('注意发车时间')
  expect(prompts[1]).toContain('同一批次的上一章候选稿')
  expect(prompts[1]).toContain('贴身的船票')
  expect(result.artifacts?.map(a => a.draftId)).toEqual([11, 12])
  const names = db.mock.calls.map(c => c[0])
  expect(names).not.toContain('db:draft-update-content')
  expect(names).not.toContain('db:draft-finalize')
  expect(db).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({ unwrittenOutline: chapters[0], source: 'write', content: prose }), 'F:/books/test')
})
it.each(['cancel', 'switch-away-and-back'])('cancels an in-flight draft without committing when interrupted by %s', async kind => {
  const controller = new AbortController()
  const { db } = setup(() => {
    if (kind === 'cancel') controller.abort()
    else {
      const saved = useProjectStore.getState().currentProject
      useProjectStore.setState({ currentProject: null })
      useProjectStore.setState({ currentProject: saved })
    }
  })
  const result = await draftChaptersTool.execute({ start_chapter: 1, end_chapter: 2 }, { signal: controller.signal })
  expect(result.success).toBe(false)
  expect(JSON.parse(result.content)).toMatchObject({ stopped: true, createdCount: 0, unattemptedChapters: [2] })
  expect(db.mock.calls.some(c => c[0] === 'db:draft-create')).toBe(false)
})
