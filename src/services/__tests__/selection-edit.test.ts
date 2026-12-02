import { EditorState } from '@codemirror/state'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acceptSelectionEdit, closeSelectionEdit, configureSelectionEdit, generateSelectionEdit,
  openSelectionEdit, trackSelectionEdit, useSelectionEdit } from '../selection-edit'
import { callLLMStandalone } from '../workflows/commands/standalone-llm'

vi.mock('../workflows/commands/standalone-llm', () => ({ callLLMStandalone: vi.fn() }))
function editor() {
  let state = EditorState.create({ doc: 'X red X red', selection: { anchor: 8, head: 11 } })
  const view = {
    get state() { return state }, dom: { isConnected: true }, focus: vi.fn(),
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      const tr = state.update(spec)
      state = tr.state
      trackSelectionEdit({ view, docChanged: tr.docChanged, changes: tr.changes } as ViewUpdate)
    },
  } as unknown as EditorView
  openSelectionEdit(view, undefined, false, 'Change the second color')
  return view
}
afterEach(() => { closeSelectionEdit(); vi.resetAllMocks() })
describe('passage editing at the original anchor', () => {
  it('maps unrelated edits and retains the intended occurrence when selection moves', async () => {
    const view = editor()
    vi.mocked(callLLMStandalone).mockResolvedValue('blue')
    await generateSelectionEdit()
    view.dispatch({ changes: { from: 0, insert: '!' }, selection: { anchor: 1 } })
    acceptSelectionEdit()
    expect(view.state.doc.toString()).toBe('!X red X blue')
  })
  it('discards a late generation when a manual edit touches the passage', async () => {
    const view = editor()
    let finish!: (text: string) => void
    vi.mocked(callLLMStandalone).mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const pending = generateSelectionEdit()
    view.dispatch({ changes: { from: 9, to: 10, insert: 'X' } })
    finish('blue')
    await pending
    expect(useSelectionEdit.getState().task?.phase).toBe('stale')
    acceptSelectionEdit()
    expect(view.state.doc.toString()).toBe('X red X rXd')
  })
  it('keeps a model failure out of the manuscript', async () => {
    const view = editor()
    vi.mocked(callLLMStandalone).mockRejectedValue(new Error('offline'))
    await generateSelectionEdit()
    expect(useSelectionEdit.getState().task?.phase).toBe('error')
    acceptSelectionEdit()
    expect(view.state.doc.toString()).toBe('X red X red')
  })
  it('only submits the author-selected reference to the writer', async () => {
    editor()
    const task = useSelectionEdit.getState().task!
    useSelectionEdit.setState({ task: { ...task, sources: [
      { label: '观测', text: '票角缺了一齿' }, { label: '下一场', text: '弟弟在船上' },
    ], sourceIndex: 0 } })
    vi.mocked(callLLMStandalone).mockResolvedValue('new')
    await generateSelectionEdit()
    const prompt = vi.mocked(callLLMStandalone).mock.calls[0][0]
    expect(prompt).toContain('票角缺了一齿')
    expect(prompt).not.toContain('弟弟在船上')
  })
  it('inserts without replacing the surrounding words', async () => {
    const view = editor()
    view.dispatch({ selection: { anchor: 8 } })
    openSelectionEdit(view, undefined, false)
    configureSelectionEdit({ instruction: 'Add emphasis' })
    vi.mocked(callLLMStandalone).mockResolvedValue('very ')
    await generateSelectionEdit()
    acceptSelectionEdit()
    expect(view.state.doc.toString()).toBe('X red X very red')
  })
})
