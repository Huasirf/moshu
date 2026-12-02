import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft, BookOpen, BrainCircuit, ChevronDown, ChevronRight, CirclePlus, Clock3,
  Folder, FolderCog, FolderOpen, GitPullRequest, Globe2, LibraryBig,
  ListTree, LoaderCircle, MessageSquarePlus, NotebookTabs, Search, Settings2, UsersRound,
  X, type LucideIcon,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useAgentStore, type AgentConversation } from '../../stores/agent-store'
import { useDraftStore } from '../../stores/draft-store'
import { useEditorStore } from '../../stores/editor-store'
import { useLayoutStore, type ReferenceTab, type SidebarView } from '../../stores/layout-store'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore } from '../../stores/workflow-store'
import { ipc } from '../../services/ipc-client'
import { globalEventBus } from '../../shared/event-bus'
import type { DraftMeta } from '../../services/draft-index'
import Sidebar from '../panels/Sidebar'
import { openBuiltinEditor, resolveDraftTab } from '../panels/sidebar/SidebarShared'
import { toast } from '../ui/Toast'
import WindowedList from '../ui/WindowedList'
import './books-and-threads-sidebar.css'

interface SidebarProps {
  onOpenThread: () => void
  onOpenPending: () => void
  onOpenDocument: () => void
  onOpenWritingCore?: () => void
  onOpenAuthorStudio: () => void
  onOpenBookReference: (tab: ReferenceTab) => void
  corePage: 'standard' | 'author' | null
  onClose?: () => void
  showingThread?: boolean
}

type BlueprintList = Awaited<ReturnType<typeof loadBlueprints>>
const loadBlueprints = (path: string) => ipc.invoke('db:blueprint-get-all', path)

function useBlueprints(projectPath: string) {
  const loadingProject = useProjectStore(s => s.loading)
  const [blueprints, setBlueprints] = useState<BlueprintList>([])

  useEffect(() => {
    if (loadingProject) return
    let disposed = false
    let request = 0
    const reload = () => {
      const token = ++request
      void loadBlueprints(projectPath).then(list => {
        if (!disposed && token === request && useProjectStore.getState().currentProject?.path === projectPath) {
          setBlueprints(list)
        }
      }).catch(error => console.warn('[BooksSidebar] Could not load blueprints', error))
    }
    reload()
    const stopBlueprints = globalEventBus.on('BLUEPRINTS_UPDATED', event => {
      if (event.projectPath === projectPath) reload()
    })
    const stopRevision = globalEventBus.on('STORY_REVISED', event => {
      if (event.projectPath === projectPath && event.revision.changes.some(change => change.kind === 'blueprint')) reload()
    })
    const stopRefresh = globalEventBus.on('REFRESH_RESOURCE', event => {
      if (event.resources.includes('all') || event.resources.includes('blueprints')) reload()
    })
    return () => { disposed = true; stopBlueprints(); stopRevision(); stopRefresh() }
  }, [projectPath, loadingProject])

  return blueprints
}

function NavIcon({ icon: Icon, title, onClick, disabled }: {
  icon: LucideIcon; title: string; onClick: () => void; disabled?: boolean
}) {
  return <button type="button" className="booknav-icon" aria-label={title} title={title} disabled={disabled} onClick={onClick}>
    <Icon size={15} strokeWidth={1.7} aria-hidden="true" />
  </button>
}

function NavRow({ icon: Icon, label, onClick, disabled, tour, current }: {
  icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean; tour?: string; current?: boolean
}) {
  return <button type="button" className="booknav-row" onClick={onClick} disabled={disabled} data-tour={tour}
    aria-current={current ? 'page' : undefined}>
    <Icon size={16} strokeWidth={1.75} aria-hidden="true" /><span className="booknav-text">{label}</span>
  </button>
}

function belongsToActivity(status: AgentConversation['status']) {
  return status === 'queued' || status === 'running' || status === 'waiting_approval'
}

function TaskRows({ projectPath, onOpenThread, showingThread }: Pick<SidebarProps, 'onOpenThread' | 'showingThread'> & {
  projectPath: string
}) {
  const { t, i18n } = useTranslation('sidebar')
  const [expanded, setExpanded] = useState(false)
  const conversations = useAgentStore(useShallow(s => s.conversations.filter(c => c.projectPath === projectPath)))
  const threads = useMemo(() => [...conversations].sort((a, b) => b.updatedAt - a.updatedAt), [conversations])
  const active = useAgentStore(s => s.activeConversationId)
  const bookLoading = useProjectStore(s => s.loading)
  const today = new Date()
  const startOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate()).valueOf()
  const startOfYesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).valueOf()
  const activity = threads.filter(thread => belongsToActivity(thread.status))
  const history = threads.filter(thread => !belongsToActivity(thread.status))
  const visibleHistory = expanded ? history : history.filter((thread, index) => index < 5 || thread.id === active)
  const visible = [
    { key: 'live', title: '', rows: activity },
    { key: 'today', title: t('today'), rows: visibleHistory.filter(thread => thread.updatedAt >= startOfDay) },
    { key: 'yesterday', title: t('yesterday'), rows: visibleHistory.filter(thread => thread.updatedAt >= startOfYesterday && thread.updatedAt < startOfDay) },
    { key: 'earlier', title: t('earlier'), rows: visibleHistory.filter(thread => thread.updatedAt < startOfYesterday) },
  ]
  const timezoneFormatter = new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' })

  return <>
    {!threads.length && <p className="booknav-empty">{t('noTasks')}</p>}
    {visible.map(group => group.rows.length > 0 && <div key={group.key} className="booknav-task-group">
      {group.title && <h4>{group.title}</h4>}
      {group.rows.map(thread => {
        const status = thread.status ?? (thread.events.some(event => event.type === 'assistant') ? 'done' : 'idle')
        const chapterLabel = thread.chapterNumber ? t('workbench.chapter', { ns: 'layout', number: thread.chapterNumber }) : ''
        const cleanTitle = thread.title.trim() || t('unnamed')
        const label = chapterLabel && cleanTitle !== chapterLabel ? `${chapterLabel} · ${cleanTitle}` : cleanTitle
        const statusText = t(`status.${status}`)
        return <button key={thread.id} className="booknav-task" type="button" title={`${label} · ${statusText} · ${timezoneFormatter.format(thread.updatedAt)}`}
          aria-current={showingThread && active === thread.id ? 'page' : undefined} disabled={bookLoading}
          onClick={() => { useAgentStore.getState().selectConversation(thread.id); onOpenThread() }}>
          <span className="booknav-status" data-status={status} aria-label={statusText} role="img" />
          <span className="booknav-text">{label}</span>
        </button>
      })}
    </div>)}
    {history.length > 5 && <button className="booknav-more" type="button" onClick={() => setExpanded(!expanded)}>{t(expanded ? 'collapse' : 'showAll')}</button>}
  </>
}

type ChapterListRow = {
  number: number
  title: string
  draft?: DraftMeta
  stale: boolean
}

function ChapterTask({ row, label, disabled, onOpenThread }: {
  row: ChapterListRow; label: string; disabled: boolean; onOpenThread: () => void
}) {
  const { t } = useTranslation('sidebar')
  const title = t('chapterTask', { name: label })
  return <NavIcon icon={MessageSquarePlus} title={title} disabled={disabled} onClick={() => {
    useAgentStore.getState().openChapterConversation(row.number)
    onOpenThread()
  }} />
}

function BookWorkspace({ projectPath, onOpenThread, onOpenDocument, onOpenBookReference, close, showingThread }: {
  projectPath: string; onOpenThread: () => void; onOpenDocument: () => void; close?: () => void;
  onOpenBookReference: (tab: ReferenceTab) => void; showingThread?: boolean
}) {
  const { t } = useTranslation('sidebar')
  const blueprints = useBlueprints(projectPath)
  const drafts = useDraftStore(s => s.draftsByChapter)
  const draftsLoading = useDraftStore(s => s.loading)
  const loading = useProjectStore(s => s.loading)
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const openingRequest = useRef(0)
  const activeTab = useEditorStore(s => s.tabs.find(tab => tab.id === s.activeTabId))
  const referenceTab = useLayoutStore(s => s.referenceTab)
  const referenceOpen = useLayoutStore(s => s.inspectorOpen)
  useEffect(() => () => { ++openingRequest.current }, [])
  const chapters = useMemo(() => {
    const map = new Map<number, ChapterListRow>()
    for (const blueprint of blueprints) {
      map.set(blueprint.chapterNumber, { number: blueprint.chapterNumber, title: blueprint.title, stale: blueprint.status === 'stale' })
    }
    for (const [number, versions] of Object.entries(drafts)) {
      const chapterNumber = Number(number)
      const draft = versions.find(version => version.status === 'finalized')
        ?? versions.find(version => version.status !== 'archived') ?? versions[0]
      if (!draft) continue
      const blueprint = map.get(chapterNumber)
      map.set(chapterNumber, { number: chapterNumber, title: blueprint?.title || draft.chapterTitle || '', stale: blueprint?.stale ?? false, draft })
    }
    return [...map.values()].sort((a, b) => a.number - b.number)
  }, [blueprints, drafts])
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return term ? chapters.filter(chapter => String(chapter.number).includes(term) || chapter.title.toLocaleLowerCase().includes(term)) : chapters
  }, [chapters, query])
  let activeChapter = activeTab?.type === 'chapter' ? activeTab.chapterNumber : undefined
  if (activeTab?.type === 'chapter' && activeChapter === undefined) {
    const activeDraftId = activeTab.filePath?.match(/^moshu:\/\/(?:draft|manuscript)\/(\d+)$/)?.[1]
    if (activeDraftId) {
      const versions = Object.values(drafts).find(list => list.some(version => String(version.id) === activeDraftId))
      activeChapter = versions?.[0]?.chapterNumber
    }
  }
  const recent = chapters.filter(chapter => chapter.draft && chapter.draft.status !== 'archived').slice(-3).reverse()
  const olderActive = chapters.find(chapter => chapter.number === activeChapter && !recent.includes(chapter))
  const visible = showAll ? filtered : recent

  const showDocument = () => {
    useLayoutStore.setState({ sidebarView: 'project' })
    onOpenDocument()
    close?.()
  }

  const openBlueprints = (number?: number) => {
    ++openingRequest.current
    if (number != null) useEditorStore.getState().focusChapter(number)
    openBuiltinEditor('chapter-card-editor', t('editBlueprints'), 'chapter-card')
    showDocument()
  }

  const openChapter = async (chapter: ChapterListRow, name: string) => {
    if (!chapter.draft) { openBlueprints(chapter.number); return }
    const token = ++openingRequest.current
    const previousTab = useEditorStore.getState().activeTabId
    const liveProject = () => {
      const current = useProjectStore.getState()
      return token === openingRequest.current && current.currentProject?.path === projectPath && !current.loading
    }
    const target = resolveDraftTab(chapter.draft.id, chapter.draft.status === 'finalized')
    try {
      if (target.existingTabId) {
        useEditorStore.getState().setActiveTab(target.existingTabId)
      } else {
        const full = await ipc.invoke('db:draft-get-full', chapter.draft.id, projectPath)
        if (!liveProject() || (previousTab && previousTab !== useEditorStore.getState().activeTabId)) return
        if (!full || full.chapterNumber !== chapter.number) throw new Error('Draft metadata changed')
        useEditorStore.getState().openFile({ id: target.filePath, filePath: target.filePath, name, type: 'chapter', content: full.content, chapterNumber: chapter.number })
      }
      showDocument()
    } catch (error) {
      if (!liveProject()) return
      console.warn('[BooksSidebar] Could not open chapter', error)
      toast.error(t('openChapterFailed'))
    }
  }

  const openReference = (tab: ReferenceTab) => {
    ++openingRequest.current
    onOpenBookReference(tab)
    close?.()
  }

  const openThread = () => { ++openingRequest.current; onOpenThread(); close?.() }

  return <div className="booknav-book-contents">
    <button type="button" className="booknav-row booknav-blueprints" data-tour="blueprints" disabled={loading}
      aria-current={!showingThread && activeTab?.type === 'chapter-card' ? 'page' : undefined}
      onClick={() => openBlueprints(activeChapter)}>
      <ListTree size={16} aria-hidden="true" /><span className="booknav-text">{t('chapterBlueprints')}</span>
    </button>
    <section aria-label={t('library')}>
      <div className="booknav-book-links">
        {([
          ['assets', LibraryBig, t('activityBar.assets', { ns: 'layout' })],
          ['characters', UsersRound, t('activityBar.characters', { ns: 'layout' })],
          ['world', Globe2, t('worldAndRules')],
        ] as const).map(([tab, Icon, label]) => <button type="button" key={tab} title={label} disabled={loading}
          className="booknav-row booknav-reference-tile" data-reference={tab}
          aria-pressed={referenceOpen && (referenceTab === tab || (tab === 'world' && referenceTab === 'rules'))}
          onClick={() => openReference(tab)}>
          <Icon size={14} aria-hidden="true" /><span className="booknav-text">{label}</span>
        </button>)}
      </div>
      <details className="booknav-more-tools">
        <summary><ChevronRight size={14} aria-hidden="true" />{t('more')}</summary>
        {([
          ['blueprint', t('chapterBrief')],
          ['outline', t('outline')],
          ['chapter-index', t('chapterBlueprintIndex')],
          ['materials', t('workbench.materials', { ns: 'layout' })],
          ['knowledge', t('activityBar.knowledge', { ns: 'layout' })],
          ['status', t('activityBar.status', { ns: 'layout' })],
          ['foreshadowing', t('activityBar.foreshadowing', { ns: 'layout' })],
          ['timeline', t('activityBar.timeline', { ns: 'layout' })],
          ['style', t('bookStyle')],
          ['review', t('bookReview')],
          ['book-settings', t('bookSettings')],
          ['files', t('advanced')],
        ] as const).map(([tab, label]) => <button key={tab} type="button" className="booknav-more-link"
          disabled={loading} onClick={() => openReference(tab)}>{label}</button>)}
      </details>
    </section>

    <section aria-label={t('chapters')} aria-busy={loading || draftsLoading}>
      <div className="booknav-section-head">
        <h3>{t(showAll ? 'chapters' : 'recentChapters')} {showAll && <small>{chapters.length || ''}</small>}</h3>
        {chapters.length > 0 && <button type="button" className="booknav-text-button" aria-expanded={showAll}
          onClick={() => { setShowAll(!showAll); setQuery('') }}>{t(showAll ? 'collapse' : 'allChapters')}</button>}
      </div>
      {showAll && chapters.length > 0 && <label className="booknav-filter">
        <Search size={13} aria-hidden="true" /><input type="search" value={query} placeholder={t('filterChapters')}
          aria-label={t('filterChapters')} onChange={event => setQuery(event.currentTarget.value)} />
      </label>}
      {!loading && !draftsLoading && chapters.length === 0 && <p className="booknav-empty">{t('noChapters')}</p>}
      {!loading && !draftsLoading && !showAll && chapters.length > 0 && !recent.length && !olderActive &&
        <p className="booknav-empty">{t('noWrittenChapters')}</p>}
      {chapters.length > 0 && !filtered.length && <p className="booknav-empty">{t('noMatch')}</p>}
      <WindowedList items={!showAll && olderActive ? [olderActive, ...visible] : visible} itemHeight={36} renderItem={chapter => {
        const fallback = t('workbench.chapter', { ns: 'layout', number: chapter.number })
        const name = chapter.title || fallback
        const selected = !showingThread && activeChapter === chapter.number
        const status = chapter.stale ? 'stale' : chapter.draft?.status === 'finalized' ? 'finalized'
          : chapter.draft?.status === 'archived' ? 'archived' : chapter.draft ? 'drafted' : 'outlined'
        return <div className="booknav-chapter" data-selected={selected} data-status={status}>
          <button className="booknav-chapter-label" type="button" title={`${name} · ${t(`chapterStatus.${status}`)}`}
            aria-current={selected ? 'page' : undefined} disabled={loading} onClick={() => void openChapter(chapter, name)}>
            <span className="booknav-chapter-number" data-status={status}>{String(chapter.number).padStart(2, '0')}</span>
            <span className="booknav-text">{name}</span>
          </button>
          <ChapterTask row={chapter} label={name} disabled={loading} onOpenThread={openThread} />
        </div>
      }} />
    </section>

    <section aria-label={t('tasks')}>
      <div className="booknav-section-head">
        <h3>{t('tasks')}</h3>
        <NavIcon icon={CirclePlus} title={t('newTask')} disabled={loading} onClick={() => {
          useAgentStore.getState().createConversation()
          openThread()
        }} />
      </div>
      <TaskRows projectPath={projectPath} onOpenThread={openThread} showingThread={showingThread} />
    </section>

  </div>
}

type Book = { name: string; path: string; coverColor?: string; lastOpenedAt: string; pinned?: boolean; missing?: boolean }

const sidebarTools: SidebarView[] = ['search', 'assets', 'outline', 'characters', 'knowledge', 'status', 'foreshadowing', 'timeline']

export default function BooksAndThreadsSidebar({ onOpenThread, onOpenPending, onOpenDocument, onOpenWritingCore, onOpenAuthorStudio, onOpenBookReference, corePage, onClose, showingThread }: SidebarProps) {
  const { t } = useTranslation('sidebar')
  const { registry, recentProjects, projectPath, projectName, loading } = useProjectStore(useShallow(s => ({
    registry: s.registry, recentProjects: s.recentProjects, projectPath: s.currentProject?.path,
    projectName: s.currentProject?.name, loading: s.loading,
  })))
  const [collapsed, setCollapsed] = useState<string | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const switching = useRef(false)
  const working = useWorkflowStore(s => s.activeRuns.length > 0)
  const mode = useLayoutStore(s => s.sidebarView)
  const approvalThread = useAgentStore(s => s.conversations.find(thread => thread.projectPath === projectPath && thread.status === 'waiting_approval')?.id)
  const books = useMemo(() => {
    const list = new Map<string, Book>(registry.map(book => [book.path, book]))
    for (const book of recentProjects) {
      if (!list.has(book.path)) list.set(book.path, { name: book.name, path: book.path, lastOpenedAt: book.updatedAt })
    }
    if (projectPath && !list.has(projectPath)) list.set(projectPath, { name: projectName || projectPath, path: projectPath, lastOpenedAt: '' })
    return [...list.values()].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned)
      || Number(b.path === projectPath) - Number(a.path === projectPath)
      || b.lastOpenedAt.localeCompare(a.lastOpenedAt))
  }, [registry, recentProjects, projectPath, projectName])

  useEffect(() => { void useProjectStore.getState().loadRegistry() }, [projectPath])

  const returnToBooks = () => {
    useLayoutStore.setState({ sidebarView: 'project' })
  }

  const openBook = async (path: string) => {
    if (switching.current || useProjectStore.getState().loading) return
    if (useProjectStore.getState().currentProject?.path === path) {
      if (mode === 'home') { returnToBooks(); onOpenDocument(); return }
      setCollapsed(value => value === path ? null : path)
      return
    }
    switching.current = true
    setOpening(path)
    try {
      if (await useProjectStore.getState().openProject(path)) {
        setCollapsed(null)
        returnToBooks()
        // Opening the book has already restored its most recent task or manuscript.
        onClose?.()
      }
    } finally {
      switching.current = false
      setOpening(null)
    }
  }

  const chooseBook = async () => {
    const directory = await ipc.invoke('dialog:select-folder')
    if (directory) await openBook(directory)
  }

  const openWritingCore = () => {
    if (!onOpenWritingCore) return
    onClose?.()
    onOpenWritingCore()
  }

  const altView = sidebarTools.includes(mode)

  return <nav className="booknav" aria-label={t('nav')}>
    <div className="booknav-actions">
      {onClose && <div className="booknav-mobile-top"><strong>{t('nav')}</strong><NavIcon icon={X} title={t('close')} onClick={onClose} /></div>}
      <NavRow icon={CirclePlus} label={t('newBook')} disabled={loading || working} onClick={() => { onClose?.(); useLayoutStore.getState().openNewProject() }} />
      <NavRow icon={GitPullRequest} label={t('pending')} tour="revision-history" disabled={!projectPath || loading} onClick={() => { onOpenPending(); onClose?.() }} />
      <NavRow icon={BrainCircuit} label={t('writingCore')} current={corePage === 'standard'}
        disabled={!onOpenWritingCore && (!projectPath || loading)} onClick={openWritingCore} />
      <NavRow icon={NotebookTabs} label={t('writingWorkspace.author')} current={corePage === 'author'}
        onClick={() => { onClose?.(); onOpenAuthorStudio() }} />
    </div>

    {altView ? <div className="booknav-tool-view">
      <button type="button" className="booknav-back" onClick={returnToBooks}><ArrowLeft size={14} aria-hidden="true" />{t('back')}</button>
      <Sidebar />
    </div> : <div className="booknav-scroll">
      <div className="booknav-shelf-head" data-tour="project-entry">
        <h2>{t('books')}</h2>
        <NavIcon icon={Search} title={t('search')} disabled={!projectPath || loading} onClick={() => useLayoutStore.getState().openSearch()} />
        <NavIcon icon={FolderOpen} title={t('openBook')} disabled={loading || working} onClick={() => void chooseBook()} />
        <NavIcon icon={FolderCog} title={t('manage')} onClick={() => {
          useLayoutStore.setState({ sidebarView: 'home' }); onOpenDocument(); onClose?.()
        }} />
      </div>
      {!books.length && <div className="booknav-empty-shelf"><BookOpen size={23} aria-hidden="true" /><p>{t('noBooks')}</p>
        <button className="booknav-text-button" type="button" onClick={() => { onClose?.(); useLayoutStore.getState().openImportNovel() }}>{t('importBook')}</button>
      </div>}
      <div className="booknav-books">
        {books.map(book => {
          const active = projectPath === book.path
          const expanded = active && collapsed !== book.path
          const busy = opening === book.path
          const Icon = busy ? LoaderCircle : active ? (expanded ? ChevronDown : ChevronRight) : Folder
          return <div className="booknav-project" key={book.path}>
            <button className="booknav-project-row" type="button" aria-expanded={active ? expanded : undefined}
              aria-current={active ? 'location' : undefined} aria-busy={busy}
              title={busy ? t('opening') : book.missing && !active ? t('missingBook')
                : working && !active ? t('inspector.waitForWorkflow', { ns: 'panels' }) : book.path}
              disabled={loading || (!active && (working || book.missing))} onClick={() => void openBook(book.path)}>
              <Icon size={15} className={busy ? 'booknav-spin' : undefined} aria-hidden="true" />
              <span className="booknav-text">{book.name}</span>
              {active && (approvalThread
                ? <span className="booknav-status" data-status="waiting_approval" role="img" aria-label={t('status.waiting_approval')} />
                : <span className="booknav-current-mark" title={t('activeBook')} aria-hidden="true" />)}
            </button>
            {expanded && <BookWorkspace projectPath={book.path} onOpenDocument={onOpenDocument} onOpenThread={onOpenThread}
              onOpenBookReference={onOpenBookReference}
              close={onClose} showingThread={showingThread} />}
          </div>
        })}
      </div>
    </div>}

    <div className="booknav-footer">
      <NavRow icon={Settings2} label={t('settings')} tour="model-settings" onClick={() => { onClose?.(); useLayoutStore.getState().openSettings() }} />
      {working && <NavIcon icon={Clock3} title={t('status.running')} onClick={() => { onClose?.(); useLayoutStore.getState().openBottomTab('tasks') }} />}
    </div>
  </nav>
}
