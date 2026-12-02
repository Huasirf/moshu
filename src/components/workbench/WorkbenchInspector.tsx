import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowLeftRight, BookOpen, Boxes, FileDiff, ListChecks, LocateFixed, RefreshCw, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useLayoutStore, type ReferenceTab } from '../../stores/layout-store'
import { useProjectStore } from '../../stores/project-store'
import { useEditorStore } from '../../stores/editor-store'
import { ipc } from '../../services/ipc-client'
import { blueprintWorkspaceEditorId, flushWorkspaceEditor } from '../../services/editor-autosave'
import { parseDraftIdFromPath } from '../../services/editor-persistence'
import { requestEditorReveal } from '../../services/editor-reveal'
import { globalEventBus } from '../../shared/event-bus'
import { useAgentStore } from '../../stores/agent-store'
import BlueprintSheet from './BlueprintSheet'
import RevisionInbox from './RevisionInbox'
import type { BlueprintData } from '../../../electron/repositories/blueprint-repository'
import { toast } from '../ui/Toast'
import { confirm } from '../ui/Confirm'
import ReviewReport from '../editor/ReviewReport'
import ChapterCardEditor from '../editor/ChapterCardEditor'
import { BookInspectorView } from './BookInspectorViews'
import { InspectorBookTextEditor } from './InspectorBookTextEditor'
import { inspectorBookTextEditorId, inspectorTextFields, inspectorTextTabs } from '../../shared/inspector-book-text'
import { loadChapterReview, loadReferenceCore, loadReferenceMaterials, loadReferenceRules, materialCards } from '../panels/chapter-reference-data'
import './inspector.css'

const sources: ReferenceTab[] = ['blueprint-editor', 'blueprint', 'outline', 'materials', 'world', 'rules']
const bookSources = ['book-settings', 'files', 'assets', 'chapter-index', 'characters', 'knowledge', 'status', 'foreshadowing', 'timeline', 'style'] as const satisfies readonly ReferenceTab[]
const sourceTabs = [...sources, ...bookSources]
function isBookSource(tab: ReferenceTab): tab is (typeof bookSources)[number] {
  return (bookSources as readonly ReferenceTab[]).includes(tab)
}
const views = [
  { id: 'sources', icon: Boxes }, { id: 'review', icon: ListChecks }, { id: 'changes', icon: FileDiff },
] as const
const scrollPositions = new Map<string, number>()

// Bind each result to the exact request. A previous book/chapter cannot appear even for the render before an effect runs.
function useRead<T>(read: () => Promise<T>, revision: number) {
  type Result = { read: typeof read; revision: number; data?: T; error?: string }
  const [result, setResult] = useState<Result>()
  useEffect(() => {
    let live = true
    read().then(
      data => { if (live) setResult({ read, revision, data }) },
      error => { if (live) setResult({ read, revision, error: String(error) }) },
    )
    return () => { live = false }
  }, [read, revision])
  return result?.read === read && result.revision === revision ? result : undefined
}

function Notice({ children, error }: { children?: ReactNode; error?: string }) {
  const { t } = useTranslation('panels')
  return <p className="chapter-ref-notice" role={error ? 'alert' : 'status'} title={error}>
    {error ? t('references.failed') : children ?? t('loading', { ns: 'common' })}
  </p>
}

function CoreView({ path, tabId, tab, revision }: { path: string; tabId: string; tab: 'outline' | 'world' | 'rules'; revision: number }) {
  const { t } = useTranslation('panels')
  const [core, setCore] = useState<Awaited<ReturnType<typeof loadReferenceCore>>>()
  const [readError, setReadError] = useState<string>()
  useEffect(() => {
    let live = true
    void ipc.invoke('db:project-core-get', path).then(value => { if (live) { setCore(value); setReadError(undefined) } },
      error => { if (live) setReadError(String(error)) })
    return () => { live = false }
  }, [path, revision])
  if (!core) return <Notice error={readError} />
  const labels = { worldSetting: 'references.worldSetting', worldbuilding: 'sidebar.worldbuilding',
    coreOutline: 'references.coreOutline', synopsis: 'sidebar.synopsis', premise: 'sidebar.premise', rulebook: 'references.ruleSource' }
  return <>{readError && <Notice error={readError} />}{tab === 'rules' && <RulesView revision={revision} />}
    {inspectorTextTabs[tab].map(field => <InspectorBookTextEditor key={field} path={path} tabId={tabId}
      field={field} label={t(labels[field])} value={core[field] ?? ''} />)}</>
}

function MaterialsView({ bp, revision }: { bp?: BlueprintData; revision: number }) {
  const { t } = useTranslation('panels')
  const read = useRead(loadReferenceMaterials, revision)
  const [all, setAll] = useState(!bp)
  const [query, setQuery] = useState('')
  const cards = useMemo(() => read?.data ? materialCards(...read.data, bp) : [], [read, bp])
  if (!read || read.error) return <Notice error={read?.error} />
  const shown = cards.filter(c => (all || c.referenced) && c.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <>
    <div className="chapter-ref-filters">
      <div className="chapter-ref-scope">
        <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>{t('references.referenced')}</button>
        <button type="button" aria-pressed={all} onClick={() => setAll(true)}>{t('references.allMaterials')}</button>
      </div>
      <label className="chapter-ref-search"><Search size={13} aria-hidden="true" /><input aria-label={t('references.search')} value={query} onChange={e => setQuery(e.target.value)} placeholder={t('references.search')} /></label>
    </div>
    {!shown.length && <Notice>{t(query ? 'references.noMatch' : all ? 'references.empty.materials' : 'references.noLinked')}</Notice>}
    {shown.map(c => <details key={c.key} className="chapter-ref-detail">
      <summary>{c.name}<small>{t('assets.types.' + c.type)}</small></summary>
      <p>{c.body || t('references.noDetail')}</p>
    </details>)}
  </>
}

function RulesView({ revision }: { revision: number }) {
  const read = useRead(loadReferenceRules, revision)
  if (!read?.data) return <Notice error={read?.error} />
  const [, items] = read.data
  const activeRules = items.filter(rule => rule.active)
  if (!activeRules.length) return null
  return <>
    {activeRules.map(rule => <details key={rule.id} className="chapter-ref-detail">
      <summary>{[rule.code, rule.title].filter(Boolean).join(' · ')}</summary><p>{rule.body}</p>
    </details>)}
  </>
}

function ReviewView({ path, chapter, draftId, revision }: { path: string; chapter: number; draftId: number | null; revision: number }) {
  const { t } = useTranslation('panels')
  const dirty = useEditorStore(s => s.tabs.some(tab => tab.type === 'chapter' && tab.dirty &&
    (draftId !== null ? parseDraftIdFromPath(tab.filePath ?? '') === draftId : tab.chapterNumber === chapter)))
  const read = useRead(useCallback(() => loadChapterReview(chapter, draftId), [chapter, draftId]), 2 * revision + Number(dirty))
  if (!read?.data) return <Notice error={read?.error} />
  const { findings, report } = read.data
  async function locate(evidence: string, id: number) {
    const state = useProjectStore.getState()
    if (state.loading || state.currentProject?.path !== path) return
    const editor = useEditorStore.getState()
    const existing = editor.tabs.find(tab => tab.type === 'chapter' && parseDraftIdFromPath(tab.filePath ?? '') === id)
    const filePath = existing?.filePath ?? 'moshu://draft/' + id
    try {
      const draft = existing ? null : await ipc.invoke('db:draft-get-full', id, path)
      const current = useProjectStore.getState()
      if (current.loading || current.currentProject?.path !== path) return
      const text = evidence.trim()
      const content = existing?.content ?? draft?.content
      const from = content?.indexOf(text) ?? -1
      if (!content || !text || from < 0) { toast.warning(t('reviewPanel.evidenceMissing', { ns: 'editors' })); return }
      if (existing) editor.setActiveTab(existing.id)
      else editor.openFile({ id: filePath, filePath, type: 'chapter', name: t('manuscript.chapterFormat', { number: chapter }), content, chapterNumber: chapter })
      const layout = useLayoutStore.getState()
      layout.focusWorkspace(path, null, 'document')
      layout.openReference('review', chapter)
      requestEditorReveal({ filePath, from, to: from + text.length, text })
    } catch (cause) { toast.error(String(cause)) }
  }
  if (!findings.length && !report) return <Notice>{t('references.empty.review')}</Notice>
  return <>
    {report && (dirty || report.matchesSavedDraft === false) && <Notice>{t('references.reviewOutdated')}</Notice>}
    {findings.map(f => <section key={f.id} className="chapter-ref-section">
      <h3>{t('reviewPanel.' + f.severity + 'Group', { ns: 'editors' })} · {f.category}</h3>
      <p>{f.message}</p>
      {f.evidence && <blockquote>{f.evidence}</blockquote>}
      {f.evidence && read.data?.draftId && <button type="button" className="chapter-ref-action"
        onClick={() => void locate(f.evidence, read.data!.draftId!)}><LocateFixed size={14} />{t('reviewPanel.locate', { ns: 'editors' })}</button>}
    </section>)}
    {report && <details className="chapter-ref-detail" open={!findings.length}><summary>{t('references.report', { number: report.reviewIndex })}</summary>
      <ReviewReport reportText={report.content} />
    </details>}
  </>
}

type ManageView = 'assets' | 'outline' | 'characters' | 'knowledge' | 'status' | 'foreshadowing' | 'timeline'

function ProjectReferences({ path, onOpenSidebarView, pane }: {
  path: string; onOpenSidebarView: (view: ManageView) => void; pane: 'main' | 'inspector'
}) {
  const { t } = useTranslation(['panels', 'layout'])
  const inspectorTabs = useLayoutStore(s => s.inspectorTabs)
  const inspectorOpen = useLayoutStore(s => s.inspectorOpen)
  const activeInspectorTabId = useLayoutStore(s => pane === 'main' ? s.activeMainReferenceTabId : s.activeInspectorTabId)
  const activeTab = inspectorTabs.find(item => item.id === activeInspectorTabId && item.pane === pane)
  const inspectorTab = useLayoutStore(s => s.referenceTab)
  const tab = activeTab?.tab ?? (pane === 'main' ? 'blueprint' : inspectorTab)
  const select = useLayoutStore(s => s.openReference)
  const setReference = useLayoutStore(s => s.setReferenceInPane)
  const closeReference = useLayoutStore(s => s.closeReference)
  const focusReference = useLayoutStore(s => s.focusReference)
  const reorderReference = useLayoutStore(s => s.reorderReference)
  const moveReference = useLayoutStore(s => s.moveReference)
  const otherTabs = inspectorTabs.filter(item => item.pane !== pane)
  const activeFile = useEditorStore(s => s.tabs.find(f => f.id === s.activeTabId)?.filePath)
  const declared = useEditorStore(s => s.tabs.find(f => f.id === s.activeTabId)?.chapterNumber)
  const draftId = activeFile ? parseDraftIdFromPath(activeFile) : null
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(n => n + 1), [])
  const blueprints = useRead(useCallback(() => ipc.invoke('db:blueprint-get-all', path), [path]), revision)
  const meta = useRead(useCallback(() => draftId !== null ? ipc.invoke('db:draft-get-meta', draftId) : Promise.resolve(null), [draftId]), revision)
  const inspectorPin = useLayoutStore(s => s.referenceChapter)
  const pin = activeTab ? activeTab.chapter : pane === 'inspector' ? inspectorPin : undefined
  const mode = useLayoutStore(s => s.workspaceMode)
  const threadId = useAgentStore(s => s.getActiveConversation()?.id)
  const threadChapter = useAgentStore(s => s.getActiveConversation()?.chapterNumber)
  const lastSource = useRef<ReferenceTab>('blueprint')
  const body = useRef<HTMLDivElement>(null)
  const view = tab === 'changes' || tab === 'review' ? tab : 'sources'
  useEffect(() => {
    if (inspectorOpen && !inspectorTabs.some(item => item.pane === pane) && pane === 'inspector') select(tab, pin ?? null)
  }, [inspectorOpen, inspectorTabs, pane, pin, select, tab])
  useEffect(() => { if (sourceTabs.includes(tab)) lastSource.current = tab }, [tab])
  const numbers = (blueprints?.data ?? []).map(bp => bp.chapterNumber)
  const currentChapter = declared ?? meta?.data?.chapterNumber
  const followed = mode === 'thread' ? threadChapter : currentChapter
  const chapter = pin ?? followed ?? (mode === 'document' && draftId === null ? numbers[0] : undefined)
  const scrollKey = JSON.stringify([path, mode === 'thread' ? threadId : activeFile, chapter, tab])
  const bp = blueprints?.data?.find(b => b.chapterNumber === chapter)
  const options = [...new Set([...numbers, ...(chapter ? [chapter] : []), ...(followed ? [followed] : [])])].sort((a, b) => a - b)
  const uid = useId()
  const paneTabs = inspectorTabs.filter(item => item.pane === pane)
  useEffect(() => {
    const off = [
      globalEventBus.on('BLUEPRINTS_UPDATED', e => { if (e.projectPath === path) refresh() }),
      globalEventBus.on('STORY_REVISED', e => { if (e.projectPath === path) refresh() }),
      globalEventBus.on('REFRESH_RESOURCE', refresh),
      globalEventBus.on('ARCH_FILE_UPDATED', refresh),
      globalEventBus.on('REVIEW_FINDINGS_UPDATED', e => { if (tab === 'review' && e.chapterNumber === chapter) refresh() }),
      globalEventBus.on('WORKFLOW_COMPLETE', refresh),
    ]
    return () => off.forEach(unsubscribe => unsubscribe())
  }, [path, refresh, tab, chapter])

  function changeReference(reference: ReferenceTab) {
    if (reference === 'blueprint-editor') {
      const directory = inspectorTabs.find(item => item.tab === reference && item.chapter === undefined)
      if (directory) focusReference(directory.id)
      else setReference(reference, null, pane)
      return
    }
    setReference(reference, pin ?? null, pane)
  }

  function selectView(id: typeof views[number]['id']) {
    changeReference(id === 'sources' ? lastSource.current : id)
  }
  function navigate(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? views.length - 1 :
      e.key === 'ArrowRight' ? (index + 1) % views.length :
      e.key === 'ArrowLeft' ? (index + views.length - 1) % views.length : -1
    if (next < 0) return
    e.preventDefault()
    selectView(views[next].id)
    document.getElementById(uid + views[next].id)?.focus()
  }

  async function requestClose(id: string) {
    const scope = useLayoutStore.getState().workspaceScope
    const item = inspectorTabs.find(item => item.id === id)
    if (item && (item.tab === 'blueprint-editor' || inspectorTextFields(item.tab).length)) {
      try {
        await flushReference(item)
      } catch {
        const name = t('references.tabs.' + item.tab) + (item.chapter ? ` · ${item.chapter}` : '')
        if (!await confirm(t('closeSaveFailedMessage', { ns: 'common', names: name }), {
          title: t('closeSaveFailedTitle', { ns: 'common' }),
          confirmText: t('closeAnyway', { ns: 'common' }),
          danger: true,
        })) return
      }
    }
    if (useLayoutStore.getState().workspaceScope === scope) closeReference(id)
  }

  async function requestMove(id: string, targetPane: 'main' | 'inspector') {
    const item = inspectorTabs.find(candidate => candidate.id === id)
    if (!item || item.pane === targetPane) return
    const scope = useLayoutStore.getState().workspaceScope
    try { await flushReference(item) } catch { return }
    if (useLayoutStore.getState().workspaceScope === scope) moveReference(id, targetPane)
  }

  async function flushReference(item: typeof inspectorTabs[number]) {
    if (item.tab === 'blueprint-editor') return flushWorkspaceEditor(blueprintWorkspaceEditorId(path, item.chapter))
    for (const field of inspectorTextFields(item.tab)) await flushWorkspaceEditor(inspectorBookTextEditorId(path, item.id, field))
  }

  function openChapterBlueprint(chapterNumber: number) {
    const existing = inspectorTabs.find(item => item.tab === 'blueprint-editor' && item.chapter === chapterNumber)
    if (existing) {
      focusReference(existing.id)
      return
    }
    setReference('blueprint-editor', chapterNumber, pane)
    if (!useLayoutStore.getState().inspectorTabs.some(item => item.tab === 'blueprint-editor' && item.chapter === chapterNumber)) {
      toast.warning(t('references.tabsFull', { defaultValue: 'Close another tab to open this chapter blueprint.' }))
    }
  }

  const chapterView = tab === 'blueprint' || tab === 'blueprint-editor' || tab === 'materials' || tab === 'review'
  const awaitingChapter = chapterView && (!blueprints || (!pin && draftId !== null && !meta))
  const chapterError = chapterView ? blueprints?.error || (!pin && draftId !== null && meta?.error) || undefined : undefined
  let content: ReactNode
  if (tab === 'blueprint-editor') content = null
  else if (tab === 'changes') content = <RevisionInbox path={path} refresh={refresh} revision={revision} />
  else if (inspectorTextFields(tab).length) content = null
  else if (awaitingChapter || chapterError) content = <Notice error={chapterError} />
  else if (tab === 'materials') content = <MaterialsView key={chapter ?? 'book'} bp={bp} revision={revision} />
  else if (isBookSource(tab)) content = <BookInspectorView
    tab={tab} path={path} chapter={chapter ?? null} refresh={revision} onRefresh={refresh}
    onManageSettings={() => {
      useLayoutStore.getState().focusWorkspace(path, null, 'document')
      useEditorStore.getState().openFile({ id: 'config', type: 'config', name: t('bookSettings', { ns: 'sidebar' }) })
    }}
    onOpenSidebarView={onOpenSidebarView}
    onOpenBlueprint={chapterNumber => setReference('blueprint', chapterNumber, pane)}
    onEditBlueprint={openChapterBlueprint} />
  else if (!chapter) content = <Notice>{t('references.selectChapter')}</Notice>
  else if (tab === 'blueprint') content = <BlueprintSheet bp={bp} onEdit={bp ? () => openChapterBlueprint(chapter) : undefined} />
  else content = <ReviewView path={path} chapter={chapter} draftId={mode === 'document' && currentChapter === chapter ? draftId : null} revision={revision} />
  useLayoutEffect(() => {
    const node = body.current
    if (!node) return
    const top = scrollPositions.get(scrollKey) ?? 0
    node.scrollTop = top
    if (!top || !node.firstElementChild) return
    const observer = new ResizeObserver(() => {
      if (node.scrollHeight >= top + node.clientHeight) {
        node.scrollTop = top
        observer.disconnect()
      }
    })
    observer.observe(node.firstElementChild)
    const stop = () => observer.disconnect()
    node.addEventListener('wheel', stop, { passive: true })
    return () => { observer.disconnect(); node.removeEventListener('wheel', stop) }
  }, [scrollKey])
  return <section aria-label={t('inspector.title')} className="chapter-reference" data-pane={pane}>
    {pane === 'main' && <div className="workbench-main-reference-heading">
      <strong>{t('inspector.title')}</strong>
      {otherTabs.length > 0 && <button type="button" className="icon-btn" onClick={() => {
        const next = otherTabs.at(-1)
        if (next) focusReference(next.id)
      }}>{t('workbenchFrame.inspect', { ns: 'layout' })} · {otherTabs.length}</button>}
    </div>}
    <div className="inspector-reference-tabs" role="tablist" aria-label={t('references.bookReferences')}
      onDragOver={event => { if (event.dataTransfer.types.includes('application/x-moshu-inspector-tab')) event.preventDefault() }}
      onDrop={event => {
        const id = event.dataTransfer.getData('application/x-moshu-inspector-tab')
        if (!id) return
        event.preventDefault()
        event.stopPropagation()
        void requestMove(id, pane)
      }}>
      {paneTabs.map(item => <div className="inspector-reference-tab" key={item.id} data-active={item.id === activeInspectorTabId}
        draggable onDragStart={event => {
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('application/x-moshu-inspector-tab', item.id)
        }} onDragOver={event => {
          if (event.dataTransfer.types.includes('application/x-moshu-inspector-tab')) event.preventDefault()
        }} onDrop={event => {
          const sourceId = event.dataTransfer.getData('application/x-moshu-inspector-tab')
          if (!sourceId) return
          event.preventDefault()
          event.stopPropagation()
          const source = inspectorTabs.find(candidate => candidate.id === sourceId)
          if (source?.pane === pane) reorderReference(sourceId, item.id)
          else void requestMove(sourceId, pane)
        }}>
        <button type="button" id={`${uid}-ref-${item.id}`} role="tab" aria-selected={item.id === activeInspectorTabId}
          onClick={() => focusReference(item.id)} title={t('references.tabs.' + item.tab)}>
          {t('references.tabs.' + item.tab)}{item.chapter ? ` · ${item.chapter}` : ''}
        </button>
        <button type="button" className="inspector-reference-tab-close"
          aria-label={`${t('references.tabs.' + item.tab)} · ${t('close', { ns: 'common' })}`}
          onClick={() => { void requestClose(item.id) }}>×</button>
        <button type="button" className="inspector-reference-tab-move"
          title={t(pane === 'main' ? 'workbenchFrame.inspect' : 'workbenchFrame.document', { ns: 'layout' })}
          aria-label={t(pane === 'main' ? 'workbenchFrame.inspect' : 'workbenchFrame.document', { ns: 'layout' })}
          onClick={() => { void requestMove(item.id, pane === 'main' ? 'inspector' : 'main') }}><ArrowLeftRight size={12} /></button>
      </div>)}
    </div>
    {tab !== 'blueprint-editor' && <div className="inspector-tabs" role="tablist" aria-label={t('inspector.title')}>
      {views.map(({id, icon: Icon}, i) => <button type="button" role="tab" key={id} id={uid + id} aria-selected={view === id}
        aria-controls={uid + '-body'} tabIndex={view === id ? 0 : -1} onKeyDown={e => navigate(e, i)} onClick={() => selectView(id)}>
        <Icon size={14}/>{t('inspector.' + id)}</button>)}
    </div>}
    {tab !== 'blueprint-editor' && <div className="inspector-selectors">
      {view === 'sources' && <label className="inspector-source"><BookOpen size={14} /><select aria-label={t('inspector.sources')}
        value={tab} onChange={e => changeReference(e.target.value as ReferenceTab)}>
        <optgroup label={t('references.chapterReferences')}>
          {sources.map(source => <option key={source} value={source}>{t('references.tabs.' + source)}</option>)}
        </optgroup>
        <optgroup label={t('references.bookReferences')}>
          {bookSources.map(source => <option key={source} value={source}>{t('references.tabs.' + source)}</option>)}
        </optgroup>
      </select></label>}
      {['blueprint', 'materials', 'review'].includes(tab) && <select aria-label={t('references.sourceChapter')} value={pin ?? ''}
        onChange={e => setReference(tab, e.target.value ? Number(e.target.value) : null, pane)}>
        <option value="">{chapter && !pin ? t('references.followChapter', { number: chapter }) : t('references.follow')}</option>
        {options.map(n => <option key={n} value={n}>{t('manuscript.chapterFormat', { number: n })}</option>)}
      </select>}
      {tab === 'changes' && <span>{t('inspector.bookAndThread')}</span>}
      <button type="button" className="icon-btn" title={t('assets.refresh')} aria-label={t('assets.refresh')} onClick={refresh}><RefreshCw size={13}/></button>
    </div>}
    {tab !== 'blueprint-editor' && (tab === 'world' || tab === 'rules') && <div className="inspector-tabs inspector-world-rules" role="group">
      {(['world', 'rules'] as const).map(section => <button type="button" key={section}
        aria-pressed={tab === section} onClick={() => setReference(section, null, pane)}>{t('references.tabs.' + section)}</button>)}
    </div>}
    <div className="chapter-ref-body" ref={body} data-blueprint-editor={tab === 'blueprint-editor' || undefined}
      role="tabpanel" id={uid + '-body'} aria-labelledby={tab === 'blueprint-editor' && activeTab ? `${uid}-ref-${activeTab.id}` : uid + view} tabIndex={0}
      onScroll={e => {
        if (scrollPositions.size > 300) scrollPositions.delete(scrollPositions.keys().next().value!)
        scrollPositions.set(scrollKey, e.currentTarget.scrollTop)
      }}>
      {paneTabs.filter(item => item.tab === 'blueprint-editor').map(item =>
        <div className="chapter-ref-blueprint-editor" key={item.id} hidden={item.id !== activeTab?.id}>
          <ChapterCardEditor fixedChapter={item.chapter} />
        </div>)}
      {paneTabs.map(item => item.tab === 'world' || item.tab === 'outline' || item.tab === 'rules'
        ? <div key={item.id} hidden={item.id !== activeTab?.id}>
          <CoreView path={path} tabId={item.id} tab={item.tab} revision={revision} />
        </div> : null)}
      {tab !== 'blueprint-editor' && <div key={scrollKey}>{content}</div>}
    </div>
  </section>
}

export default function WorkbenchInspector({ onOpenSidebarView, pane = 'inspector' }: {
  onOpenSidebarView: (view: ManageView) => void; pane?: 'main' | 'inspector'
}) {
  const { t } = useTranslation('panels')
  const path = useProjectStore(s => s.currentProject?.path)
  const loading = useProjectStore(s => s.loading)
  if (!path) return <div className="chapter-reference"><Notice>{t('references.openBook')}</Notice></div>
  return <>
    <div className="workbench-inspector-project" hidden={loading}>
      <ProjectReferences key={path} path={path} onOpenSidebarView={onOpenSidebarView} pane={pane} />
    </div>
    {loading && <div className="chapter-reference"><Notice>{t('loading', { ns: 'common' })}</Notice></div>}
  </>
}
