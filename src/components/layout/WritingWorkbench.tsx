import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeftRight, BookOpen, FolderOpen, GripVertical, ListTodo, PanelsTopLeft, Plus, X } from 'lucide-react'
import { useLayoutStore, type WorkspaceMode } from '../../stores/layout-store'
import { useProjectStore } from '../../stores/project-store'
import { useEditorStore } from '../../stores/editor-store'
import { useAgentStore } from '../../stores/agent-store'
import { subscribeEditorReveal } from '../../services/editor-reveal'
import { blueprintWorkspaceEditorId, flushWorkspaceEditor } from '../../services/editor-autosave'
import { inspectorBookTextEditorId, inspectorTextFields } from '../../shared/inspector-book-text'
import { useSelectionEdit } from '../../services/selection-edit'
import { ipc } from '../../services/ipc-client'
import { ErrorBoundary } from '../ErrorBoundary'
import TitleBar from './TitleBar'
import EditorArea from '../panels/EditorArea'
import AgentInputBox from '../panels/agent/AgentInputBox'
import AgentConversation from '../panels/agent/AgentConversation'
import StoryRevisionHistory from '../panels/agent/StoryRevisionHistory'
import SelectionEditPanel from '../editor/SelectionEditPanel'
import AIOutputPanel from '../panels/AIOutputPanel'
import BottomPanel from '../panels/BottomPanel'
import BooksAndThreadsSidebar from '../workbench/BooksAndThreadsSidebar'
import WorkbenchInspector from '../workbench/WorkbenchInspector'
import AuthorStudio from '../workbench/AuthorStudio'
import PromptSettings from '../settings/PromptSettings'
import './writing-workbench.css'

const NARROW = '(max-width: 920px)'
const SWAP_TYPE = 'application/x-moshu-workspace-pane'

function useNarrowScreen() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches)
  useEffect(() => {
    const query = window.matchMedia(NARROW)
    const sync = () => setNarrow(query.matches)
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])
  return narrow
}

function activateWorkspace(mode?: WorkspaceMode) {
  const projectPath = useProjectStore.getState().currentProject?.path
  useLayoutStore.getState().focusWorkspace(projectPath, useAgentStore.getState().getActiveConversation()?.id, mode)
}

function WelcomeDesk({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation(['layout', 'sidebar'])
  const loading = useProjectStore(s => s.loading)
  const openFolder = async () => {
    const path = await ipc.invoke('dialog:select-folder')
    if (path && await useProjectStore.getState().openProject(path)) onOpen()
  }
  return <div className="workbench-welcome">
    <div>
      <div className="workbench-welcome-mark" aria-hidden="true"><BookOpen size={25} strokeWidth={1.45} /></div>
      <h1>{t('workbenchFrame.chooseBook')}</h1>
      <div className="workbench-welcome-actions">
        <button data-primary onClick={useLayoutStore.getState().openNewProject} disabled={loading}><Plus size={16} />{t('newBook', { ns: 'sidebar' })}</button>
        <button onClick={() => void openFolder()} disabled={loading}><FolderOpen size={16} />{t('openBook', { ns: 'sidebar' })}</button>
      </div>
    </div>
  </div>
}

function KeyboardSplitter({ axis, label, minimum, maximum, value, onChange }: {
  axis: 'width' | 'height'; label: string; minimum: number; maximum: number; value: number
  onChange: (size: number) => void
}) {
  const origin = useRef<{ position: number; value: number } | null>(null)
  const vertical = axis === 'width'
  const position = (e: PointerEvent) => vertical ? e.clientX : e.clientY
  const update = (next: number) => onChange(Math.max(minimum, Math.min(maximum, next)))
  const actualSize = (splitter: HTMLElement) => {
    const rail = splitter.parentElement?.querySelector(vertical ? '[data-right-rail]' : '.workbench-console')
    const bounds = rail?.getBoundingClientRect()
    return bounds ? vertical ? bounds.width : bounds.height : value
  }
  return <div className="workbench-splitter" role="separator" tabIndex={0}
    aria-label={label} aria-orientation={vertical ? 'vertical' : 'horizontal'}
    aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={Math.max(minimum, Math.min(value, maximum))}
    onPointerDown={e => {
      if (e.button !== 0) return
      origin.current = { position: position(e), value: actualSize(e.currentTarget) }
      e.currentTarget.focus()
      e.currentTarget.setPointerCapture(e.pointerId)
    }}
    onPointerMove={e => {
      if (origin.current) update(origin.current.value - (position(e) - origin.current.position))
    }}
    onLostPointerCapture={() => { origin.current = null }}
    onKeyDown={e => {
      const increment = e.key === (vertical ? 'ArrowRight' : 'ArrowDown') ? 24
        : e.key === (vertical ? 'ArrowLeft' : 'ArrowUp') ? -24 : 0
      if (e.key === 'Home') update(minimum)
      else if (e.key === 'End') update(maximum)
      else if (increment) update(actualSize(e.currentTarget) - increment)
      else return
      e.preventDefault()
    }}
  />
}

export default function WritingWorkbench() {
  const { t } = useTranslation('layout')
  const { t: writing } = useTranslation('sidebar')
  const { t: referenceLabel } = useTranslation('panels')
  const narrow = useNarrowScreen()
  const project = useProjectStore(s => s.currentProject?.path)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [corePage, setCorePage] = useState<'standard' | 'author' | null>(null)
  const [openLetter, setOpenLetter] = useState<{ id: string; nonce: number }>()
  useEffect(() => ipc.on('author-core:open-letter', id => {
    setCorePage('author')
    setDrawerOpen(false)
    setOpenLetter(previous => ({ id, nonce: (previous?.nonce ?? 0) + 1 }))
  }), [])
  const [draggingPane, setDraggingPane] = useState<'writer' | 'inspector' | null>(null)
  const mode = useLayoutStore(s => s.workspaceMode)
  const sidebarOpen = useLayoutStore(s => s.sidebarOpen)
  const sidebarView = useLayoutStore(s => s.sidebarView)
  const inspectorOpen = useLayoutStore(s => s.inspectorOpen)
  const activeMainReferenceTabId = useLayoutStore(s => s.activeMainReferenceTabId)
  const inspectorTabs = useLayoutStore(s => s.inspectorTabs)
  const mainPaneView = useLayoutStore(s => s.mainPaneView)
  const setMainPaneView = useLayoutStore(s => s.setMainPaneView)
  const focusReference = useLayoutStore(s => s.focusReference)
  const setInspectorOpen = useLayoutStore(s => s.setInspectorOpen)
  const inspectorSwapped = useLayoutStore(s => s.inspectorSwapped)
  const swapInspector = useLayoutStore(s => s.swapInspector)
  const inspectorWidth = useLayoutStore(s => s.inspectorWidth)
  const consoleOpen = useLayoutStore(s => s.bottomPanelOpen)
  const consoleHeight = useLayoutStore(s => s.bottomPanelHeight)
  const rightView = useLayoutStore(s => s.rightView)
  const showHistory = useAgentStore(s => s.showStoryHistory)
  const selectionOpen = useSelectionEdit(s => s.task?.prose === true && s.task.projectPath === project)
  const chapterNumber = useEditorStore(s => {
    const tab = s.tabs.find(tab => tab.id === s.activeTabId)
    return tab?.type === 'chapter' || tab?.type === 'chapter-card' || tab?.type === 'review-report' ? tab.chapterNumber ?? null : null
  })
  const showSidebar = narrow ? drawerOpen : sidebarOpen
  const showThread = Boolean(project && mode === 'thread')
  const activeMainReference = inspectorTabs.find(item => item.id === activeMainReferenceTabId && item.pane === 'main')
  const hasMainReferences = inspectorTabs.some(item => item.pane === 'main')
  const referenceInMain = Boolean(activeMainReference && mainPaneView === 'reference' && !corePage)
  const showInspector = Boolean(project && inspectorOpen && !corePage)
  const swapped = showInspector && !referenceInMain && !narrow && inspectorSwapped

  useEffect(() => {
    const sync = () => activateWorkspace()
    sync()
    const offBook = useProjectStore.subscribe((s, prev) => {
      if (s.currentProject?.path !== prev.currentProject?.path) {
        setCorePage(null)
        sync()
      }
    })
    const offThread = useAgentStore.subscribe((s, prev) => {
      if (s.activeConversationId !== prev.activeConversationId) sync()
    })
    const offReveal = subscribeEditorReveal(() => {
      setCorePage(null)
      activateWorkspace('document')
    })
    const offTab = useEditorStore.subscribe((s, prev) => {
      if (s.activeTabId && prev.activeTabId && s.activeTabId !== prev.activeTabId && !useAgentStore.getState().generating) {
        activateWorkspace('document')
      }
    })
    return () => { offBook(); offThread(); offReveal(); offTab() }
  }, [])

  useEffect(() => {
    const stopSearch = useLayoutStore.subscribe((s, prev) => {
      if (narrow && s.searchRequest.nonce !== prev.searchRequest.nonce) setDrawerOpen(true)
    })
    const closeDrawer = (e: KeyboardEvent) => {
      if (!narrow || e.defaultPrevented || e.key !== 'Escape' || document.querySelector('[role="dialog"], dialog[open]')) return
      if (drawerOpen) setDrawerOpen(false)
      else if (useLayoutStore.getState().inspectorOpen) setInspectorOpen(false)
    }
    window.addEventListener('keydown', closeDrawer)
    return () => { stopSearch(); window.removeEventListener('keydown', closeDrawer) }
  }, [narrow, drawerOpen, setInspectorOpen])

  const openDocument = () => {
    setCorePage(null)
    activateWorkspace('document')
    useLayoutStore.getState().resetReferenceChapter()
    setDrawerOpen(false)
  }
  const openThread = () => {
    setCorePage(null)
    activateWorkspace('thread')
    setDrawerOpen(false)
  }
  const openChanges = () => {
    setCorePage(null)
    useLayoutStore.getState().openReference('changes')
    setDrawerOpen(false)
  }
  const moveReferenceTab = async (id: string, pane: 'main' | 'inspector') => {
    const layout = useLayoutStore.getState()
    const tab = layout.inspectorTabs.find(item => item.id === id)
    if (!tab || tab.pane === pane) return
    if (project) try {
      if (tab.tab === 'blueprint-editor') await flushWorkspaceEditor(blueprintWorkspaceEditorId(project, tab.chapter))
      for (const field of inspectorTextFields(tab.tab)) await flushWorkspaceEditor(inspectorBookTextEditorId(project, id, field))
    } catch { return }
    if (useLayoutStore.getState().workspaceScope === layout.workspaceScope) layout.moveReference(id, pane)
  }
  const switchable = showInspector && !narrow
  const handleDrag = (pane: 'writer' | 'inspector') => ({
    draggable: switchable,
    onDragStart: (e: React.DragEvent<HTMLButtonElement>) => {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData(SWAP_TYPE, pane)
      setDraggingPane(pane)
    },
    onDragEnd: () => setDraggingPane(null),
  })
  const handleDrop = (pane: 'writer' | 'inspector') => ({
    onDragOver: (e: React.DragEvent<HTMLElement>) => {
      if (e.dataTransfer.types.includes('application/x-moshu-inspector-tab')) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        e.currentTarget.dataset.referenceDrop = 'true'
        return
      }
      if (draggingPane && draggingPane !== pane && e.dataTransfer.types.includes(SWAP_TYPE)) {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
      }
    },
    onDrop: (e: React.DragEvent<HTMLElement>) => {
      const referenceId = e.dataTransfer.getData('application/x-moshu-inspector-tab')
      if (referenceId) {
        e.preventDefault()
        delete e.currentTarget.dataset.referenceDrop
        void moveReferenceTab(referenceId, pane === 'writer' ? 'main' : 'inspector')
        setDraggingPane(null)
        return
      }
      if (!draggingPane || draggingPane === pane || !e.dataTransfer.getData(SWAP_TYPE)) return
      e.preventDefault()
      swapInspector()
      setDraggingPane(null)
    },
    onDragLeave: (e: React.DragEvent<HTMLElement>) => { delete e.currentTarget.dataset.referenceDrop },
  })
  const variableSizes = {
    '--wb-inspector-width': inspectorWidth + 'px', '--wb-console-height': consoleHeight + 'px',
  } as CSSProperties

  return <div className="workbench-shell" style={variableSizes}>
    <TitleBar navigationOpen={showSidebar} onOpenThread={openThread} onToggleNavigation={() => {
      if (narrow) setDrawerOpen(open => !open)
      else useLayoutStore.getState().toggleSidebar()
    }} />
    <div className="workbench-body" data-navigation={showSidebar} data-narrow={narrow}>
      {narrow && showSidebar && <button type="button" className="workbench-scrim workbench-scrim--navigation"
        aria-label={t('workbenchFrame.close')} onClick={() => setDrawerOpen(false)} />}
      <div className="workbench-sidebar" hidden={!showSidebar} aria-label={t('workbenchFrame.books')}>
        <ErrorBoundary fallbackLabel={t('sidebarRenderError', { ns: 'common' })}>
          <BooksAndThreadsSidebar onOpenThread={openThread} onOpenDocument={openDocument} onOpenPending={openChanges}
            corePage={corePage} onOpenWritingCore={() => setCorePage('standard')} onOpenAuthorStudio={() => setCorePage('author')}
            onOpenBookReference={tab => {
              setCorePage(null)
              setDrawerOpen(false)
              useLayoutStore.getState().openReference(tab, null)
            }}
            onClose={narrow ? () => setDrawerOpen(false) : undefined} showingThread={showThread} />
        </ErrorBoundary>
      </div>
      <main className="workbench-frame" inert={narrow && showSidebar}>
        {corePage && <section className="workbench-main writing-core-workspace"
          aria-label={writing(corePage === 'author' ? 'writingWorkspace.author' : 'writingCore')}>
          <div className="workbench-toolbar">
            <h1>{writing(corePage === 'author' ? 'writingWorkspace.author' : 'writingWorkspace.standard')}</h1>
            <button type="button" className="workbench-icon" aria-label={t('workbenchFrame.close')} onClick={() => setCorePage(null)}><X size={16} /></button>
          </div>
          <ErrorBoundary>
            {corePage === 'standard'
              ? <div className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-3xl px-5 py-5"><PromptSettings scope="platform" /></div></div>
              : <AuthorStudio onConfigure={useLayoutStore.getState().openModelSettings} openLetter={openLetter} />}
          </ErrorBoundary>
        </section>}
        <div className="workbench-main" hidden={!!corePage}>
          {project && <div className="workbench-toolbar">
            <div className="workbench-switch" role="group">
              <button type="button" aria-pressed={!showThread} onClick={openDocument}><BookOpen size={15} />{t('workbenchFrame.document')}</button>
              <button type="button" aria-pressed={showThread} onClick={openThread} data-tour="agent-entry"><ListTodo size={15} />{t('workbenchFrame.thread')}</button>
            </div>
            {hasMainReferences && activeMainReference && <div className="workbench-main-view-tabs" role="group" aria-label={t('workbenchFrame.mainViews')}>
              <button type="button" aria-pressed={!referenceInMain} onClick={() => setMainPaneView('document')}>
                {t('workbenchFrame.document')}
              </button>
              <button type="button" aria-pressed={referenceInMain} onClick={() => {
                focusReference(activeMainReference.id)
                setMainPaneView('reference')
              }}>
                {referenceLabel(`references.tabs.${activeMainReference.tab}`)}
                {activeMainReference.chapter ? ` · ${activeMainReference.chapter}` : ''}
              </button>
            </div>}
            <div className="workbench-view-actions">
              {switchable && !referenceInMain && <button type="button" className="workbench-icon workbench-grab" title={t('workbenchFrame.dragSwap')}
                aria-label={t('workbenchFrame.swap')} onClick={swapInspector} {...handleDrag('writer')}><GripVertical size={16} /></button>}
              {!showInspector && chapterNumber !== null && <button type="button" className="workbench-reference-shortcut"
                onClick={() => useLayoutStore.getState().openReference('blueprint', null)}><PanelsTopLeft size={15} /><span>{t('workbenchFrame.showBrief')}</span></button>}
            </div>
          </div>}
          <div className="workbench-stage" data-split={showInspector && !narrow}
            data-swapped={swapped} data-reference-in-main={referenceInMain || undefined}>
            <section className="workbench-writer" hidden={referenceInMain}
              {...handleDrop('writer')} data-right-rail={swapped || undefined} data-drop-target={draggingPane === 'inspector' || undefined}>
              <div className="workbench-document" hidden={showThread}>
                <ErrorBoundary fallbackLabel={t('editorRenderError', { ns: 'common' })}>
                  {project || sidebarView === 'home'
                    ? <EditorArea onNewProject={useLayoutStore.getState().openNewProject} />
                    : <WelcomeDesk onOpen={openDocument} />}
                </ErrorBoundary>
              </div>
              <div className="workbench-task" hidden={!showThread}>
                <ErrorBoundary fallbackLabel={t('aiPanelRenderError', { ns: 'common' })}>
                  <AgentConversation embedded />
                </ErrorBoundary>
              </div>
            </section>
            <section className="workbench-main-reference" hidden={!referenceInMain}
              {...handleDrop('writer')} data-drop-target={draggingPane === 'inspector' || undefined}>
              {project && <ErrorBoundary><WorkbenchInspector pane="main" onOpenSidebarView={view => {
                useLayoutStore.setState({ sidebarView: view, sidebarOpen: true })
                if (narrow) setDrawerOpen(true)
              }} /></ErrorBoundary>}
            </section>
            {showInspector && !narrow && <KeyboardSplitter axis="width" label={t('workbenchFrame.resizeInspector')}
              minimum={255} maximum={680} value={inspectorWidth} onChange={useLayoutStore.getState().setInspectorWidth} />}
            {showInspector && narrow && <button type="button" className="workbench-scrim workbench-scrim--inspector"
              aria-label={t('workbenchFrame.hideInspector')} onClick={() => setInspectorOpen(false)} />}
            <aside className="workbench-inspector" hidden={!showInspector} aria-label={t('workbenchFrame.inspect')}
              {...handleDrop('inspector')} data-right-rail={switchable && !swapped || undefined} data-drop-target={draggingPane === 'writer' || undefined}>
              <div className="workbench-inspector-heading">
                <h2>{t('workbenchFrame.inspect')}</h2>
                {switchable && !referenceInMain && <button type="button" className="workbench-icon workbench-grab" title={t('workbenchFrame.dragSwap')}
                  aria-label={t('workbenchFrame.swap')} onClick={swapInspector} {...handleDrag('inspector')}><GripVertical size={16} /><ArrowLeftRight size={14} /></button>}
                <button type="button" className="workbench-icon" title={t('workbenchFrame.hideInspector')}
                  aria-label={t('workbenchFrame.hideInspector')} onClick={() => setInspectorOpen(false)}><X size={16} /></button>
              </div>
              <div className="workbench-inspector-content">
                {project && <ErrorBoundary><WorkbenchInspector pane="inspector" onOpenSidebarView={view => {
                  useLayoutStore.setState({ sidebarView: view, sidebarOpen: true })
                  if (narrow) setDrawerOpen(true)
                }} /></ErrorBoundary>}
              </div>
            </aside>
            <div className="workbench-composer" data-view={showThread ? 'thread' : 'document'}>
              {selectionOpen && <div className="workbench-selection"><SelectionEditPanel /></div>}
              <div hidden={selectionOpen}>
                <ErrorBoundary fallbackLabel={t('aiPanelRenderError', { ns: 'common' })}>
                  <AgentInputBox chapter={showThread ? undefined : chapterNumber} onOpenThread={openThread} compact={narrow} />
                </ErrorBoundary>
              </div>
            </div>
          </div>
        </div>
        {!corePage && consoleOpen && <>
          <KeyboardSplitter axis="height" label={t('workbenchFrame.resizeConsole')}
            minimum={100} maximum={500} value={consoleHeight} onChange={useLayoutStore.getState().setBottomPanelHeight} />
          <section className="workbench-console" aria-label={t('workbenchFrame.openConsole')}>
            {rightView === 'ai-output' ? <AIOutputPanel /> : <BottomPanel />}
          </section>
        </>}
      </main>
    </div>
    {showHistory && project && <StoryRevisionHistory key={project} />}
  </div>
}
