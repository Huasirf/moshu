import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/** 左侧活动栏的视图类型 */
export type SidebarView = 'home' | 'project' | 'knowledge' | 'characters' | 'foreshadowing' | 'timeline' | 'search' | 'assets' | 'status' | 'outline' | 'settings'

/** 打开全局搜索的请求：nonce 每次递增，供搜索面板聚焦输入框；text 为预填的搜索词 */
export interface SearchRequest {
  nonce: number
  text?: string
}

/** 下方工具窗口 Tab */
export type BottomTab = 'tasks' | 'log' | 'models'

/** 右侧面板视图类型 */
export type RightView = 'agent' | 'ai-output'
export type ReferenceTab =
  | 'blueprint' | 'blueprint-editor' | 'outline' | 'materials' | 'world' | 'rules' | 'review' | 'changes'
  | 'book-settings' | 'files' | 'assets' | 'chapter-index' | 'characters'
  | 'knowledge' | 'status' | 'foreshadowing' | 'timeline' | 'style'
export type WorkspaceMode = 'document' | 'thread'
export interface InspectorTab {
  id: string
  tab: ReferenceTab
  chapter?: number
  pane?: 'main' | 'inspector'
}
export const MAX_INSPECTOR_TABS = 24

function isBlueprintEditor(tab: InspectorTab) {
  return tab.tab === 'blueprint-editor'
}
const referenceTabs = new Set<ReferenceTab>([
  'blueprint', 'outline', 'materials', 'world', 'rules', 'review', 'changes',
  'blueprint-editor',
  'book-settings', 'files', 'assets', 'chapter-index', 'characters',
  'knowledge', 'status', 'foreshadowing', 'timeline', 'style',
])

export interface InspectorLayout {
  inspectorOpen: boolean
  inspectorSwapped: boolean
  referenceTab: ReferenceTab
  referenceChapter?: number
  inspectorTabs: InspectorTab[]
  activeInspectorTabId: string | null
  activeMainReferenceTabId: string | null
  mainPaneView: 'document' | 'reference'
}
const defaultInspector: InspectorLayout = {
  inspectorOpen: false, inspectorSwapped: false, referenceTab: 'blueprint', referenceChapter: undefined,
  inspectorTabs: [], activeInspectorTabId: null,
  activeMainReferenceTabId: null, mainPaneView: 'document',
}

function inspectorTabId(tab: ReferenceTab, chapter?: number) {
  return `${tab}:${chapter ?? ''}`
}

function normalizeInspectorTabs(tabs?: InspectorTab[]) {
  const normalized: InspectorTab[] = []
  for (const item of tabs ?? []) {
    if (!item || typeof item.id !== 'string' || !referenceTabs.has(item.tab)) continue
    const chapter = Number.isSafeInteger(item.chapter) && (item.chapter ?? 0) > 0 ? item.chapter : undefined
    const pane = item.pane === 'main' ? 'main' : 'inspector'
    const id = inspectorTabId(item.tab, chapter)
    if (normalized.some(existing => existing.id === id)) continue
    normalized.push({ id, tab: item.tab, chapter, pane })
  }
  return normalized.slice(-MAX_INSPECTOR_TABS)
}

export function normalizeInspectorLayout(layout?: Partial<InspectorLayout>): InspectorLayout {
  const sourceTabs = layout?.inspectorTabs ?? []
  let inspectorTabs = normalizeInspectorTabs(sourceTabs)
  const resolveActiveId = (id: string | null | undefined, pane: 'main' | 'inspector') => {
    const source = sourceTabs.find(item => item && item.id === id && referenceTabs.has(item.tab))
    if (!source) return null
    const chapter = Number.isSafeInteger(source.chapter) && (source.chapter ?? 0) > 0 ? source.chapter : undefined
    const canonicalId = inspectorTabId(source.tab, chapter)
    return inspectorTabs.some(tab => tab.id === canonicalId && tab.pane === pane) ? canonicalId : null
  }
  const activeInspectorTabId = resolveActiveId(layout?.activeInspectorTabId, 'inspector') ??
    [...inspectorTabs].reverse().find(tab => tab.pane === 'inspector')?.id ?? null
  const activeMainReferenceTabId = resolveActiveId(layout?.activeMainReferenceTabId, 'main') ??
    [...inspectorTabs].reverse().find(tab => tab.pane === 'main')?.id ?? null
  const active = inspectorTabs.find(tab => tab.id === activeInspectorTabId)
  if (activeMainReferenceTabId) inspectorTabs = inspectorTabs.map(tab => tab.id === activeMainReferenceTabId
    ? { ...tab, pane: 'main' } : tab)
  return {
    inspectorOpen: layout?.inspectorOpen === true,
    inspectorSwapped: layout?.inspectorSwapped === true,
    referenceTab: active?.tab ?? (layout?.referenceTab && referenceTabs.has(layout.referenceTab) ? layout.referenceTab : 'blueprint'),
    referenceChapter: active ? active.chapter : (Number.isSafeInteger(layout?.referenceChapter) && (layout?.referenceChapter ?? 0) > 0
      ? layout?.referenceChapter : undefined),
    inspectorTabs,
    activeInspectorTabId,
    activeMainReferenceTabId,
    mainPaneView: layout?.mainPaneView === 'reference' && activeMainReferenceTabId ? 'reference' : 'document',
  }
}

function currentInspector(state: InspectorLayout): InspectorLayout {
  return {
    inspectorOpen: state.inspectorOpen, inspectorSwapped: state.inspectorSwapped,
    referenceTab: referenceTabs.has(state.referenceTab) ? state.referenceTab : 'blueprint',
    referenceChapter: state.referenceChapter,
    inspectorTabs: normalizeInspectorTabs(state.inspectorTabs),
    activeInspectorTabId: state.activeInspectorTabId,
    activeMainReferenceTabId: state.activeMainReferenceTabId,
    mainPaneView: state.mainPaneView,
  }
}

function rememberInspector(state: LayoutState): Record<string, InspectorLayout> {
  const layouts = { ...state.inspectorByScope }
  if (state.workspaceScope) {
    const prefix = `${JSON.stringify([state.workspaceBook]).slice(0, -1)},`
    const chapterEditors = state.inspectorTabs.filter(isBlueprintEditor)
    for (const [scope, layout] of Object.entries(layouts)) {
      if (scope !== state.workspaceScope && scope.startsWith(prefix)) {
        layouts[scope] = withChapterEditors(layout, chapterEditors)
      }
    }
    delete layouts[state.workspaceScope]
    layouts[state.workspaceScope] = currentInspector(state)
  }
  const entries = Object.entries(layouts)
  return Object.fromEntries(entries.slice(-120))
}

function withChapterEditors(layout: InspectorLayout | undefined, editors: InspectorTab[]) {
  const current = layout ?? defaultInspector
  const newEditors = new Map(editors.map(editor => [editor.id, editor]))
  const tabs = current.inspectorTabs.flatMap(tab => {
    if (!isBlueprintEditor(tab)) return [tab]
    const editor = newEditors.get(tab.id)
    newEditors.delete(tab.id)
    return editor ? [editor] : []
  })
  tabs.push(...newEditors.values())
  const ordinaryIds = tabs.filter(tab => !isBlueprintEditor(tab)).map(tab => tab.id)
  const discarded = new Set(ordinaryIds.slice(0, Math.max(0, tabs.length - MAX_INSPECTOR_TABS)))
  const retained = tabs.filter(tab => !discarded.has(tab.id))
  const previousInspectorRemoved = current.activeInspectorTabId !== null &&
    !retained.some(tab => tab.id === current.activeInspectorTabId && tab.pane === 'inspector')
  return normalizeInspectorLayout({
    ...current,
    ...(previousInspectorRemoved ? {
      referenceChapter: undefined,
      referenceTab: 'blueprint' as const,
      inspectorOpen: current.inspectorOpen && retained.some(tab => tab.pane === 'inspector'),
    } : {}),
    inspectorTabs: retained,
  })
}

function addReferenceTab(state: LayoutState, tab: InspectorTab) {
  const tabs = state.inspectorTabs
  if (tabs.length < MAX_INSPECTOR_TABS) return [...tabs, tab]
  const disposable = tabs.find(item => item.tab !== 'blueprint-editor' && item.id !== state.activeMainReferenceTabId && item.id !== state.activeInspectorTabId)
  return disposable ? [...tabs.filter(item => item.id !== disposable.id), tab] : null
}

/** 章节创建对话框的预填参数 */
export type ChapterCreationPrefill = Record<string, unknown> | null

interface LayoutState {
  // ===== 侧边栏 =====
  sidebarOpen: boolean
  sidebarView: SidebarView
  sidebarWidth: number
  /** 最近一次「打开全局搜索」请求（Ctrl+Shift+F） */
  searchRequest: SearchRequest

  // ===== AI 对话面板 =====
  aiPanelOpen: boolean
  aiPanelWidth: number
  /** 右侧面板当前视图：Agent 对话 / AI 输出 */
  rightView: RightView
  referenceTab: ReferenceTab
  referenceChapter?: number
  inspectorTabs: InspectorTab[]
  activeInspectorTabId: string | null
  activeMainReferenceTabId: string | null
  mainPaneView: 'document' | 'reference'
  workspaceMode: WorkspaceMode
  workspaceBook?: string
  workspaceScope: string
  workspaceByBook: Record<string, WorkspaceMode>
  inspectorByScope: Record<string, InspectorLayout>
  inspectorOpen: boolean
  inspectorSwapped: boolean
  inspectorWidth: number
  focusWorkspace: (book?: string, thread?: string | null, mode?: WorkspaceMode) => void
  openReference: (tab: ReferenceTab, chapterNumber?: number | null) => void
  setReference: (tab: ReferenceTab, chapterNumber?: number | null) => void
  closeReference: (id: string) => void
  focusReference: (id: string) => void
  reorderReference: (sourceId: string, targetId: string) => void
  moveReference: (id: string, pane: 'main' | 'inspector') => void
  setReferenceInPane: (tab: ReferenceTab, chapter?: number | null, pane?: 'main' | 'inspector') => void
  setMainPaneView: (view: 'document' | 'reference') => void
  resetReferenceChapter: () => void
  setInspectorOpen: (open: boolean) => void
  swapInspector: () => void
  setInspectorWidth: (width: number) => void

  // ===== 底部面板 =====
  bottomPanelOpen: boolean
  bottomTab: BottomTab
  bottomPanelHeight: number

  // ===== 全局弹窗状态（替代 window.dispatchEvent 事件总线）=====
  /** 设置弹窗是否打开 */
  settingsOpen: boolean
  settingsStartSection: 'llm' | null
  /** 新建项目对话框是否打开 */
  newProjectOpen: boolean
  /** 导出对话框是否打开 */
  exportOpen: boolean
  /** 导入小说对话框是否打开 */
  importNovelOpen: boolean
  /** 章节创建对话框是否打开 */
  chapterCreationOpen: boolean
  /** 章节创建对话框的预填参数 */
  chapterCreationPrefill: ChapterCreationPrefill
  /** 批量生成对话框是否打开 */
  batchGenerateOpen: boolean

  // ===== Actions =====
  toggleSidebar: () => void
  setSidebarView: (view: SidebarView) => void
  setSidebarWidth: (width: number) => void
  /** 打开侧栏全局搜索（不像 setSidebarView 那样在已打开时收起），可预填搜索词 */
  openSearch: (text?: string) => void
  toggleAIPanel: () => void
  setAIPanelOpen: (open: boolean) => void
  setAIPanelWidth: (width: number) => void
  setRightView: (view: RightView) => void
  /** 打开右侧面板并切换到指定视图 */
  openRightPanel: (view: RightView) => void
  toggleBottomPanel: () => void
  setBottomTab: (tab: BottomTab) => void
  setBottomPanelHeight: (height: number) => void
  openBottomTab: (tab: BottomTab) => void

  // ===== 全局弹窗 Actions =====
  openSettings: () => void
  openModelSettings: () => void
  closeSettings: () => void
  openNewProject: () => void
  closeNewProject: () => void
  openExport: () => void
  closeExport: () => void
  openImportNovel: () => void
  closeImportNovel: () => void
  openChapterCreation: (prefill?: ChapterCreationPrefill) => void
  closeChapterCreation: () => void
  openBatchGenerate: () => void
  closeBatchGenerate: () => void
}

export const useLayoutStore = create<LayoutState>()(persist((set) => ({
  // 书稿与任务共享底部输入。检查器随书稿或任务独立恢复。
  sidebarOpen: true,
  sidebarView: 'project',
  sidebarWidth: 260,
  searchRequest: { nonce: 0 },

  aiPanelOpen: true,
  aiPanelWidth: 320,
  rightView: 'agent',
  ...defaultInspector,
  workspaceMode: 'document',
  workspaceBook: undefined,
  workspaceScope: '',
  workspaceByBook: {},
  inspectorByScope: {},
  inspectorWidth: 390,
  focusWorkspace: (book, thread, requestedMode) => set(s => {
    const mode = requestedMode ?? (book === s.workspaceBook ? s.workspaceMode : s.workspaceByBook[book ?? ''] ?? 'document')
    const scope = JSON.stringify([book, mode, mode === 'thread' ? thread : null])
    if (scope === s.workspaceScope) return s
    const inspectorByScope = rememberInspector(s)
    const next = inspectorByScope[scope]
    return {
      workspaceBook: book, workspaceMode: mode, workspaceScope: scope,
      workspaceByBook: { ...s.workspaceByBook, [book ?? '']: mode },
      inspectorByScope, ...(book === s.workspaceBook
        ? withChapterEditors(next, s.inspectorTabs.filter(isBlueprintEditor))
        : normalizeInspectorLayout(next)),
    }
  }),
  openReference: (referenceTab, chapterNumber) => set(s => {
    const chapter = chapterNumber === null || (chapterNumber === undefined && referenceTab === 'blueprint-editor')
      ? undefined : chapterNumber ?? s.referenceChapter
    const existing = s.inspectorTabs.find(item => item.tab === referenceTab && item.chapter === chapter)
    if (existing?.pane === 'main') return { activeMainReferenceTabId: existing.id, mainPaneView: 'reference' }
    const id = existing?.id ?? inspectorTabId(referenceTab, chapter)
    const tabs = existing ? s.inspectorTabs : addReferenceTab(s, { id, tab: referenceTab, chapter, pane: 'inspector' })
    if (!tabs) return s
    return { referenceTab, referenceChapter: chapter, inspectorTabs: tabs, activeInspectorTabId: id,
    activeMainReferenceTabId: s.activeMainReferenceTabId,
    inspectorOpen: true, inspectorSwapped: s.inspectorOpen && s.inspectorSwapped }
  }),
  setReference: (referenceTab, chapterNumber) => set(s => {
    const chapter = chapterNumber === null ? undefined : chapterNumber ?? s.referenceChapter
    const existing = s.inspectorTabs.find(item => item.tab === referenceTab && item.chapter === chapter)
    if (existing) {
      if (existing.pane === 'main') {
        const inspectorTabs = s.inspectorTabs.map(item => item.id === existing.id ? { ...item, pane: 'inspector' as const } : item)
        const mainTabs = inspectorTabs.filter(item => item.pane === 'main')
        return { inspectorTabs, referenceTab, referenceChapter: chapter, activeInspectorTabId: existing.id, inspectorOpen: true,
          activeMainReferenceTabId: s.activeMainReferenceTabId === existing.id ? mainTabs.at(-1)?.id ?? null : s.activeMainReferenceTabId,
          mainPaneView: mainTabs.length ? s.mainPaneView : 'document' }
      }
      return { referenceTab, referenceChapter: chapter, activeInspectorTabId: existing.id, inspectorOpen: true }
    }
    const activeId = s.activeInspectorTabId
    const nextId = inspectorTabId(referenceTab, chapter)
    const active = s.inspectorTabs.find(item => item.id === activeId)
    const tabs = active?.tab === 'blueprint-editor' || !active
      ? addReferenceTab(s, { id: nextId, tab: referenceTab, chapter, pane: 'inspector' })
      : s.inspectorTabs.map(item => item.id === activeId
      ? { ...item, tab: referenceTab, chapter, id: nextId, pane: 'inspector' as const } : item)
    if (!tabs) return s
    return { referenceTab, referenceChapter: chapter, inspectorTabs: tabs, activeInspectorTabId: nextId, inspectorOpen: true }
  }),
  closeReference: (id) => set(s => {
    const tabs = s.inspectorTabs.filter(item => item.id !== id)
    const inspectorTabs = tabs.filter(item => item.pane === 'inspector')
    const active = s.activeInspectorTabId === id ? inspectorTabs.at(-1) : inspectorTabs.find(item => item.id === s.activeInspectorTabId)
    return {
      inspectorTabs: tabs,
      activeInspectorTabId: active?.id ?? null,
      activeMainReferenceTabId: s.activeMainReferenceTabId === id ? tabs.find(item => item.pane === 'main')?.id ?? null : s.activeMainReferenceTabId,
      mainPaneView: s.activeMainReferenceTabId === id && !tabs.some(item => item.pane === 'main') ? 'document' : s.mainPaneView,
      referenceTab: active?.tab ?? 'blueprint',
      referenceChapter: active?.chapter,
      inspectorOpen: inspectorTabs.length > 0 ? s.inspectorOpen : false,
    }
  }),
  focusReference: (id) => set(s => {
    const active = s.inspectorTabs.find(item => item.id === id)
    if (!active) return s
    return active.pane === 'main' ? { activeMainReferenceTabId: id, mainPaneView: 'reference' } :
      { activeInspectorTabId: id, referenceTab: active.tab,
        referenceChapter: active.chapter, inspectorOpen: true }
  }),
  reorderReference: (sourceId, targetId) => set(s => {
    if (sourceId === targetId) return s
    const sourceIndex = s.inspectorTabs.findIndex(item => item.id === sourceId)
    const targetIndex = s.inspectorTabs.findIndex(item => item.id === targetId)
    if (sourceIndex < 0 || targetIndex < 0) return s
    const tabs = [...s.inspectorTabs]
    const [source] = tabs.splice(sourceIndex, 1)
    tabs.splice(sourceIndex < targetIndex ? targetIndex - 1 : targetIndex, 0, source)
    return { inspectorTabs: tabs }
  }),
  moveReference: (id, pane) => set(s => {
    const current = s.inspectorTabs.find(item => item.id === id)
    if (!current) return s
    const collision = s.inspectorTabs.find(item => item.id !== id && item.pane === pane && item.tab === current.tab && item.chapter === current.chapter)
    const tabs = s.inspectorTabs.filter(item => item.id !== (collision?.id ?? ''))
      .map(item => item.id === id ? { ...item, pane } : item)
    const inspectorTabs = tabs.filter(item => item.pane === 'inspector')
    const mainTabs = tabs.filter(item => item.pane === 'main')
    const activeInspectorTabId = pane === 'inspector' ? id : s.activeInspectorTabId === id ? inspectorTabs.at(-1)?.id ?? null : s.activeInspectorTabId
    const activeMainReferenceTabId = pane === 'main' ? id : s.activeMainReferenceTabId === id ? mainTabs.at(-1)?.id ?? null : s.activeMainReferenceTabId
    const activeInspector = inspectorTabs.find(item => item.id === activeInspectorTabId)
    return { inspectorTabs: tabs, activeInspectorTabId, activeMainReferenceTabId,
      referenceTab: activeInspector?.tab ?? s.referenceTab, referenceChapter: activeInspector?.chapter,
      inspectorOpen: pane === 'inspector' || (inspectorTabs.length > 0 && s.inspectorOpen),
      mainPaneView: pane === 'main' ? 'reference' : mainTabs.length ? s.mainPaneView : 'document' }
  }),
  setReferenceInPane: (referenceTab, chapterNumber, pane = 'inspector') => set(s => {
    const chapter = chapterNumber === null ? undefined : chapterNumber ?? (pane === 'main'
      ? s.inspectorTabs.find(item => item.id === s.activeMainReferenceTabId)?.chapter : s.referenceChapter)
    const existing = s.inspectorTabs.find(item => item.tab === referenceTab && item.chapter === chapter)
    if (existing) {
      if (existing.pane !== pane) {
        const moved = s.inspectorTabs.map(item => item.id === existing.id ? { ...item, pane } : item)
        const nextInspector = moved.filter(item => item.pane === 'inspector')
        const nextMain = moved.filter(item => item.pane === 'main')
        return pane === 'main' ? { inspectorTabs: moved, activeMainReferenceTabId: existing.id, mainPaneView: 'reference',
          activeInspectorTabId: s.activeInspectorTabId === existing.id ? nextInspector.at(-1)?.id ?? null : s.activeInspectorTabId,
          inspectorOpen: nextInspector.length ? s.inspectorOpen : false }
          : { inspectorTabs: moved, activeInspectorTabId: existing.id, referenceTab, referenceChapter: chapter, inspectorOpen: true,
            activeMainReferenceTabId: s.activeMainReferenceTabId === existing.id ? nextMain.at(-1)?.id ?? null : s.activeMainReferenceTabId,
            mainPaneView: nextMain.length ? s.mainPaneView : 'document' }
      }
      return pane === 'main' ? { activeMainReferenceTabId: existing.id, mainPaneView: 'reference' } : {
        activeInspectorTabId: existing.id, referenceTab, referenceChapter: chapter, inspectorOpen: true,
      }
    }
    const id = inspectorTabId(referenceTab, chapter)
    const tabs = s.inspectorTabs.some(item => item.id === id)
      ? s.inspectorTabs
      : addReferenceTab(s, { id, tab: referenceTab, chapter, pane })
    if (!tabs) return s
    if (pane === 'main') return { inspectorTabs: tabs, activeMainReferenceTabId: id, mainPaneView: 'reference' }
    return { inspectorTabs: tabs, referenceTab, referenceChapter: chapter, activeInspectorTabId: id, inspectorOpen: true }
  }),
  resetReferenceChapter: () => set(s => {
    const activeId = s.activeInspectorTabId
    if (!activeId) return { referenceChapter: undefined }
    const active = s.inspectorTabs.find(item => item.id === activeId)
    if (active && isBlueprintEditor(active)) return s
    if (!active || active.chapter === undefined) return { referenceChapter: undefined }
    const nextId = inspectorTabId(active.tab, undefined)
    const tabs = s.inspectorTabs.map(item => item.id === activeId ? { ...item, id: nextId, chapter: undefined } : item)
    return { referenceChapter: undefined, inspectorTabs: tabs, activeInspectorTabId: nextId }
  }),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setMainPaneView: (mainPaneView) => set(s => ({ mainPaneView: mainPaneView === 'reference' && s.activeMainReferenceTabId ? 'reference' : 'document' })),
  swapInspector: () => set(s => ({ inspectorSwapped: !s.inspectorSwapped })),
  setInspectorWidth: (width) => set({ inspectorWidth: Math.round(Math.max(255, Math.min(680, width))) }),

  bottomPanelOpen: false,
  bottomTab: 'tasks',
  bottomPanelHeight: 200,

  // 全局弹窗默认关闭
  settingsOpen: false,
  settingsStartSection: null,
  newProjectOpen: false,
  exportOpen: false,
  importNovelOpen: false,
  chapterCreationOpen: false,
  chapterCreationPrefill: null,
  batchGenerateOpen: false,

  // Actions
  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setSidebarView: (view) =>
    set((s) => ({
      sidebarView: view,
      sidebarOpen: s.sidebarView === view ? !s.sidebarOpen : true,
    })),
  setSidebarWidth: (width) => set({ sidebarWidth: Math.max(200, Math.min(500, width)) }),
  openSearch: (text) =>
    set((s) => ({
      sidebarView: 'search',
      sidebarOpen: true,
      searchRequest: { nonce: s.searchRequest.nonce + 1, text },
    })),

  toggleAIPanel: () => set((s) => ({ aiPanelOpen: !s.aiPanelOpen })),
  setAIPanelOpen: (open) => set({ aiPanelOpen: open }),
  setAIPanelWidth: (width) => set({ aiPanelWidth: Math.max(260, Math.min(600, width)) }),
  setRightView: (view) => set({ rightView: view, bottomPanelOpen: view === 'ai-output' }),
  openRightPanel: (view) => set({ aiPanelOpen: true, rightView: view, bottomPanelOpen: view === 'ai-output' }),

  toggleBottomPanel: () => set((s) => ({ bottomPanelOpen: !s.bottomPanelOpen, rightView: 'agent' })),
  setBottomTab: (tab) =>
    set((s) => ({
      bottomTab: tab,
      rightView: 'agent',
      bottomPanelOpen: s.bottomTab === tab ? !s.bottomPanelOpen : true,
    })),
  setBottomPanelHeight: (height) => set({ bottomPanelHeight: Math.max(100, Math.min(500, height)) }),
  openBottomTab: (tab) => set({ bottomPanelOpen: true, bottomTab: tab, rightView: 'agent' }),

  // 全局弹窗 Actions
  openSettings: () => set({ settingsOpen: true, settingsStartSection: null }),
  openModelSettings: () => set({ settingsOpen: true, settingsStartSection: 'llm' }),
  closeSettings: () => set({ settingsOpen: false, settingsStartSection: null }),
  openNewProject: () => set({ newProjectOpen: true }),
  closeNewProject: () => set({ newProjectOpen: false }),
  openExport: () => set({ exportOpen: true }),
  closeExport: () => set({ exportOpen: false }),
  openImportNovel: () => set({ importNovelOpen: true }),
  closeImportNovel: () => set({ importNovelOpen: false }),
  openChapterCreation: (prefill = null) => set({ chapterCreationOpen: true, chapterCreationPrefill: prefill }),
  closeChapterCreation: () => set({ chapterCreationOpen: false, chapterCreationPrefill: null }),
  openBatchGenerate: () => set({ batchGenerateOpen: true }),
  closeBatchGenerate: () => set({ batchGenerateOpen: false }),
}), {
  // 只持久化面板布局偏好；弹窗状态与搜索请求属于会话态，不落地
  name: 'moshu-layout',
  version: 3,
  migrate: (saved) => {
    const previous = saved as Partial<LayoutState>
    return {
      sidebarOpen: true,
      sidebarView: 'project' as const,
      sidebarWidth: 260,
      aiPanelWidth: 320,
      inspectorWidth: 390,
      workspaceByBook: {},
      inspectorByScope: {},
      bottomTab: 'tasks' as const,
      bottomPanelHeight: 200,
      ...previous,
      ...normalizeInspectorLayout(previous),
      aiPanelOpen: true,
      rightView: 'agent' as const,
      bottomPanelOpen: false,
    }
  },
  partialize: (s) => ({
    sidebarOpen: s.sidebarOpen,
    sidebarView: s.sidebarView,
    sidebarWidth: s.sidebarWidth,
    aiPanelOpen: s.aiPanelOpen,
    aiPanelWidth: s.aiPanelWidth,
    rightView: s.rightView,
    inspectorWidth: s.inspectorWidth,
    workspaceByBook: s.workspaceByBook,
    inspectorByScope: rememberInspector(s),
    inspectorTabs: s.inspectorTabs,
    activeInspectorTabId: s.activeInspectorTabId,
    activeMainReferenceTabId: s.activeMainReferenceTabId,
    mainPaneView: s.mainPaneView,
    bottomTab: s.bottomTab,
    bottomPanelHeight: s.bottomPanelHeight,
  }),
}))
