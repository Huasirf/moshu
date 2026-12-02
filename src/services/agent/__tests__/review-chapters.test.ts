import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reviewChaptersTool } from '../tools/review-chapters.tool'
import { ReviewChapterCommand } from '../../workflows/commands/review-chapter.command'
import { useProjectStore } from '../../../stores/project-store'
import { useEditorStore } from '../../../stores/editor-store'
import { ipc } from '../../ipc-client'
import { AGENT_SKILL_ROUTES } from '../skill-registry'
import { builtinTools } from '../tools'

const drafts = [
  { chapterNumber: 1, id: 11, version: 1, content: '旧版纸票', status: 'draft' },
  { chapterNumber: 1, id: 12, version: 2, content: '手写纸票', status: 'draft' },
  { chapterNumber: 3, id: 30, version: 1, content: '检票员', status: 'draft' },
  { chapterNumber: 3, id: 31, version: 2, content: '废弃版本', status: 'archived' },
]
const pass = '{"items":[{"category":"因果","description":"行动有动机","severity":"pass"}],"summary":"已核过去向"}'
const model = () => vi.spyOn(ReviewChapterCommand.prototype as unknown as { callLLMWithBuilder: () => Promise<string> }, 'callLLMWithBuilder')
function mockDb() {
  return vi.spyOn(ipc, 'invoke').mockImplementation(async (channel, ...args) => {
    if (channel === 'db:draft-list-all') return drafts as never
    if (channel === 'db:draft-get-meta' || channel === 'db:draft-get-full') return drafts.find(d => d.id === args[0]) as never
    if (channel === 'db:review-next-index') return 1 as never
    if (channel === 'db:review-commit') return 127 as never
    if (channel === 'db:project-core-get' || channel === 'db:blueprint-get') return null as never
    if (channel === 'db:timeline-context') return '' as never
    return [] as never
  })
}
beforeEach(() => {
  useProjectStore.setState({ currentProject: { path: 'F:/books/test', novelConfig: {} } as never, loading: false })
  useEditorStore.setState({ activeTabId: 'open', tabs: [{ type: 'chapter', id: 'open', name: '初稿', filePath: 'moshu://draft/11' }] })
})
afterEach(() => { vi.restoreAllMocks() })

describe('聊天审稿', () => {
  it('binds every skill tool name to a real built-in and reviews the exact open version', async () => {
    const registered = new Set(builtinTools.map(t => t.name))
    for (const route of AGENT_SKILL_ROUTES) for (const name of route.allowedTools) expect(registered.has(name), name).toBe(true)
    const db = mockDb()
    model().mockResolvedValue(pass)
    const result = await reviewChaptersTool.execute({ focus: '动机' })
    expect(result.success).toBe(true)
    expect(JSON.parse(result.content).reports[0]).toMatchObject({ chapter: 1, draft: 11, version: 1, report: 127 })
    expect(db).toHaveBeenCalledWith('db:review-commit', expect.objectContaining({ baseDraftId: 11, expectedBody: '旧版纸票' }))
  })
  it('reports missing and malformed chapters alongside genuinely completed reviews', async () => {
    const db = mockDb()
    model().mockResolvedValueOnce(pass).mockResolvedValueOnce('没有 JSON')
    const result = await reviewChaptersTool.execute({ start_chapter: 1, end_chapter: 3 })
    expect(result.success).toBe(false)
    expect(JSON.parse(result.content)).toMatchObject({ reviewedCount: 1, missingChapterRanges: [[2, 2]],
      failedCount: 1, failures: [{ chapter: 3 }], reports: [{ chapter: 1, draft: 12 }] })
    expect(db.mock.calls.filter(([ch]) => ch === 'db:review-commit')).toHaveLength(1)
  })
  it('uses the submitted draft version even after the author switches editor tabs', async () => {
    mockDb()
    model().mockResolvedValue(pass)
    useEditorStore.setState({ activeTabId: 'other', tabs: [
      { type: 'chapter', id: 'other', name: '另一章', filePath: 'moshu://draft/30', chapterNumber: 3 },
    ] })
    const result = await reviewChaptersTool.execute({}, { chapterNumber: 1, draftId: 11, lockEditor: true })
    expect(JSON.parse(result.content).reports[0]).toMatchObject({ chapter: 1, draft: 11, version: 1 })
  })
  it.each(['cancel', 'switch-back', 'edit'])('keeps the previous report when interrupted by %s during inference', async interrupt => {
    const db = mockDb()
    const controller = new AbortController()
    model().mockImplementation(async () => {
      if (interrupt === 'cancel') controller.abort()
      if (interrupt === 'edit') useEditorStore.getState().markTabDirty('open')
      if (interrupt === 'switch-back') {
        const previous = useProjectStore.getState().currentProject
        useProjectStore.setState({ currentProject: null })
        useProjectStore.setState({ currentProject: previous })
      }
      return pass
    })
    const result = await reviewChaptersTool.execute({}, { signal: controller.signal })
    expect(result.success).toBe(false)
    expect(db.mock.calls.some(([ch]) => ['db:review-commit', 'db:review-finding-clear-stage', 'db:review-create'].includes(ch))).toBe(false)
  })
  it('rejects stale or ambiguous targets before invoking the model', async () => {
    const db = mockDb()
    const llm = model()
    await expect(reviewChaptersTool.execute({ end_chapter: 5 })).rejects.toThrow()
    useEditorStore.setState({ activeTabId: null })
    await expect(reviewChaptersTool.execute({})).rejects.toThrow('指定')
    expect(llm).not.toHaveBeenCalled()
    expect(db).not.toHaveBeenCalled()
  })
})
