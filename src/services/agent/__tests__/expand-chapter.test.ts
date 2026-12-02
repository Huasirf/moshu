import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditorStore } from '../../../stores/editor-store'
import { useProjectStore } from '../../../stores/project-store'
import { ipc } from '../../ipc-client'
import { countDraftWords } from '../../text-integrity'
import * as llm from '../../workflows/commands/standalone-llm'
import { acceptChapterExpansion, getChapterExpansionProposal } from '../chapter-expansion'
import { expandChapterTool } from '../tools/expand-chapter.tool'

const body = '他把票摊在桌上。\n\n船铃落下最后一响。'
const addition = '他想起有人答应过回来。'
const projectPath = 'F:/books/ferry-fixture'
const countAfter = countDraftWords(body + addition)
const meta = { id: 13, chapterNumber: 2, version: 4, status: 'draft' }

function fixture() {
  let draftVersion = 'draft-v1'
  let outlineVersion = 'outline-v2'
  const invoke = vi.spyOn(ipc, 'invoke').mockImplementation(async (channel, ...args: unknown[]) => {
    if (channel === 'db:draft-get-meta' || channel === 'db:draft-get-latest') return meta as never
    if (channel === 'db:asset-list' || channel === 'db:rule-items-list') return [] as never
    if (channel === 'db:style-get-active' || channel === 'db:project-core-get') return null as never
    if (channel === 'db:blueprint-get') return { title: '渡船', purpose: '等待', keyEvents: '船铃响起', wordsTarget: countAfter } as never
    if (channel === 'story:read') {
      const req = args[1] as { kind: string; offset?: number }
      if (req.kind === 'draft') return {
        version: draftVersion,
        content: req.offset ? body.slice(3) : body.slice(0, 3),
        nextOffset: req.offset ? null : 3,
      } as never
      return { version: req.kind === 'blueprint' ? outlineVersion : 'core-v2' } as never
    }
    if (channel === 'story:apply') {
      const req = args[1] as { edits: Array<{ version: string }> }
      if (req.edits[0].version !== draftVersion) throw new Error('正文已有更新')
      return { id: 'applied-1', intent: '补足字数', status: 'applied', changes: [] } as never
    }
    throw new Error(channel)
  })
  const model = vi.spyOn(llm, 'callLLMStandalone').mockResolvedValue(JSON.stringify({ insertions: [{ anchorId: 'p1', text: addition }] }))
  return { invoke, model, editDraft: () => { draftVersion = 'draft-v2' }, editOutline: () => { outlineVersion = 'outline-v3' } }
}

beforeEach(() => {
  useProjectStore.setState({ currentProject: { path: projectPath, novelConfig: { wordsPerChapter: countAfter } } as never, loading: false })
  useEditorStore.setState({
    activeTabId: 'active',
    tabs: [{ type: 'chapter', id: 'active', name: '渡船', filePath: 'moshu://draft/13', content: body }],
  })
})

afterEach(() => vi.restoreAllMocks())

describe('章节补写对话入口', () => {
  it('builds a preview from the saved chapter and applies only when the author accepts', async () => {
    const { invoke, model } = fixture()
    const result = await expandChapterTool.execute({ target_words: countAfter, max_words: countAfter })
    const id = result.artifacts?.[0].proposalId
    expect(id).toBeTruthy()
    expect(invoke).not.toHaveBeenCalledWith('story:apply', expect.anything(), expect.anything())
    expect(model.mock.calls[0][0]).toContain('船铃响起')
    expect(model.mock.calls[0][0]).toContain(body)
    expect(getChapterExpansionProposal(id!)).toMatchObject({ previousCount: countDraftWords(body), wordCount: countAfter })
    expect(getChapterExpansionProposal(id!)?.after).toBe(`他把票摊在桌上。\n\n${addition}\n\n船铃落下最后一响。`)
    await acceptChapterExpansion(id!)
    expect(invoke).toHaveBeenCalledWith('story:apply', projectPath, expect.objectContaining({
      edits: [expect.objectContaining({ kind: 'draft', id: '13', version: 'draft-v1', oldText: body })],
    }))
    expect(getChapterExpansionProposal(id!)).toBeUndefined()
  })

  it('rejects a modified outline or draft at adoption time and keeps the suggestion for inspection', async () => {
    const { invoke, editDraft, editOutline } = fixture()
    const first = await expandChapterTool.execute({})
    editDraft()
    await expect(acceptChapterExpansion(first.artifacts![0].proposalId!)).rejects.toThrow('正文已有更新')
    const second = await expandChapterTool.execute({})
    editOutline()
    await expect(acceptChapterExpansion(second.artifacts![0].proposalId!)).rejects.toThrow('章纲已更新')
    expect(invoke.mock.calls.filter(([channel]) => channel === 'story:apply')).toHaveLength(1)
  })

  it('reports an already sufficient draft without asking the writing model', async () => {
    const { model } = fixture()
    const result = await expandChapterTool.execute({ target_words: 1 })
    expect(result.content).toContain('已达到目标')
    expect(model).not.toHaveBeenCalled()
  })
})
