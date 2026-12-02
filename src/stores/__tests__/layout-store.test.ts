import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_INSPECTOR_TABS, normalizeInspectorLayout, useLayoutStore } from '../layout-store'

describe('workbench reference tabs', () => {
  beforeEach(() => {
    useLayoutStore.setState({
      inspectorOpen: false,
      inspectorSwapped: false,
      referenceTab: 'blueprint',
      referenceChapter: undefined,
      inspectorTabs: [],
      activeInspectorTabId: null,
      activeMainReferenceTabId: null,
      mainPaneView: 'document',
      workspaceMode: 'document',
      workspaceBook: undefined,
      workspaceScope: '',
      inspectorByScope: {},
      workspaceByBook: {},
    })
  })

  it('preserves independent main and inspector pages while switching the main view', () => {
    const state = useLayoutStore.getState()
    state.openReference('assets')
    const assetTab = useLayoutStore.getState().activeInspectorTabId!
    useLayoutStore.getState().moveReference(assetTab, 'main')
    useLayoutStore.getState().openReference('chapter-index')

    const opened = useLayoutStore.getState()
    expect(opened.inspectorTabs).toEqual([
      { id: 'assets:', tab: 'assets', pane: 'main', chapter: undefined },
      { id: 'chapter-index:', tab: 'chapter-index', pane: 'inspector', chapter: undefined },
    ])
    expect(opened.activeMainReferenceTabId).toBe('assets:')
    expect(opened.activeInspectorTabId).toBe('chapter-index:')
    expect(opened.mainPaneView).toBe('reference')

    opened.setMainPaneView('document')
    expect(useLayoutStore.getState().mainPaneView).toBe('document')
    useLayoutStore.getState().focusReference('assets:')
    expect(useLayoutStore.getState().mainPaneView).toBe('reference')
    expect(useLayoutStore.getState().activeInspectorTabId).toBe('chapter-index:')
  })

  it('normalizes pane-specific IDs saved by the previous layout version', () => {
    const restored = normalizeInspectorLayout({
      inspectorOpen: true,
      inspectorTabs: [
        { id: 'assets::main', tab: 'assets', pane: 'main' },
        { id: 'chapter-index::inspector', tab: 'chapter-index', pane: 'inspector' },
      ],
      activeMainReferenceTabId: 'assets::main',
      activeInspectorTabId: 'chapter-index::inspector',
      mainPaneView: 'reference',
    })

    expect(restored.activeMainReferenceTabId).toBe('assets:')
    expect(restored.activeInspectorTabId).toBe('chapter-index:')
    expect(restored.inspectorTabs.map(tab => [tab.id, tab.pane])).toEqual([
      ['assets:', 'main'],
      ['chapter-index:', 'inspector'],
    ])
    expect(restored.mainPaneView).toBe('reference')
  })

  it('keeps each book’s chapter editors mounted across its modes and preserves their target chapters', () => {
    const layout = useLayoutStore.getState()
    layout.focusWorkspace('F:/book-a', null, 'document')
    layout.setReferenceInPane('chapter-index', null, 'inspector')
    layout.setReferenceInPane('blueprint-editor', 90, 'inspector')
    layout.setReferenceInPane('blueprint-editor', 7, 'inspector')
    layout.resetReferenceChapter()
    expect(useLayoutStore.getState().referenceChapter).toBe(7)

    layout.focusWorkspace('F:/book-a', 'thread-1', 'thread')
    expect(useLayoutStore.getState().inspectorTabs.map(tab => tab.id)).toEqual(['blueprint-editor:90', 'blueprint-editor:7'])
    layout.moveReference('blueprint-editor:90', 'main')
    layout.closeReference('blueprint-editor:7')

    layout.focusWorkspace('F:/book-b', null, 'document')
    expect(useLayoutStore.getState().inspectorTabs).toEqual([])
    layout.setReferenceInPane('blueprint-editor', 90, 'inspector')
    layout.focusWorkspace('F:/book-a', null, 'document')
    expect(useLayoutStore.getState().inspectorTabs).toEqual([
      { id: 'chapter-index:', tab: 'chapter-index', pane: 'inspector', chapter: undefined },
      { id: 'blueprint-editor:90', tab: 'blueprint-editor', pane: 'main', chapter: 90 },
    ])
  })

  it('preserves open blueprint editors when the tab limit is reached', () => {
    const layout = useLayoutStore.getState()
    layout.setReferenceInPane('chapter-index', null, 'inspector')
    for (let chapter = 1; chapter <= MAX_INSPECTOR_TABS; chapter++) {
      layout.setReferenceInPane('blueprint-editor', chapter, 'inspector')
    }
    const initial = useLayoutStore.getState().inspectorTabs
    expect(initial).toHaveLength(MAX_INSPECTOR_TABS)
    expect(initial.every(tab => tab.tab === 'blueprint-editor')).toBe(true)
    layout.openReference('rules', null)
    layout.setReference('rules', null)
    layout.setReferenceInPane('blueprint-editor', MAX_INSPECTOR_TABS + 1, 'inspector')
    expect(useLayoutStore.getState().inspectorTabs).toEqual(initial)
  })

  it('does not restore a chapter editor closed from another mode of the same book', () => {
    const layout = useLayoutStore.getState()
    layout.focusWorkspace('F:/book-a', null, 'document')
    layout.setReferenceInPane('blueprint-editor', 90, 'inspector')
    layout.focusWorkspace('F:/book-a', 'thread-1', 'thread')
    layout.closeReference('blueprint-editor:90')
    layout.focusWorkspace('F:/book-a', null, 'document')
    expect(useLayoutStore.getState()).toMatchObject({ inspectorTabs: [], inspectorOpen: false, referenceChapter: undefined, referenceTab: 'blueprint' })
  })
})
