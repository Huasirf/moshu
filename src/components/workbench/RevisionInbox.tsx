import { useEffect, useState } from 'react'
import { ChevronRight, FileDiff, Inbox, MessageSquareText, Undo2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PendingRevision } from '../../../electron/repositories/revision-repository'
import { ipc } from '../../services/ipc-client'
import { assertStoryProject, refreshAfterStoryRevision } from '../../services/agent/story-revision-service'
import { parseDraftIdFromPath } from '../../services/editor-persistence'
import { useSelectionRevision } from '../../services/selection-revision-client'
import { globalEventBus } from '../../shared/event-bus'
import { useAgentStore } from '../../stores/agent-store'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore } from '../../stores/workflow-store'
import { useEditorStore } from '../../stores/editor-store'
import { useLayoutStore } from '../../stores/layout-store'
import { toast } from '../ui/Toast'
import DiffViewer from '../editor/DiffViewer'
import ArtifactCard from '../panels/agent/ArtifactCard'

type Preview = { before: string; after: string; version: string; stale?: boolean }
type LineNote = { side: 'before' | 'after'; number: number; text: string }

function RevisionRow({ row, path, refresh, show }: { row: PendingRevision; path: string; refresh: () => void; show: boolean }) {
  const { t } = useTranslation('panels')
  const [open, setOpen] = useState(show)
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [line, setLine] = useState<LineNote>()
  const [note, setNote] = useState('')
  const [attempt, setAttempt] = useState(0)
  const dirty = useEditorStore(s => s.tabs.some(tab => tab.dirty && parseDraftIdFromPath(tab.filePath ?? '') === row.baseDraftId))
  const running = useWorkflowStore(s => s.hasActiveRun())
  useEffect(() => { if (show) setOpen(true) }, [show])
  useEffect(() => {
    if (!open) return
    let live = true
    setPreview(undefined)
    setError('')
    setLine(undefined)
    ipc.invoke('db:revision-preview', path, row.id).then(data => {
      if (live) setPreview(data)
    }, cause => { if (live) setError(String(cause)) })
    return () => { live = false }
  }, [open, attempt, path, row.id])

  async function resolve(decision: 'accept' | 'discard') {
    if (busy || !preview) return
    if (decision === 'accept' && (preview.stale || useWorkflowStore.getState().hasActiveRun() ||
      useEditorStore.getState().tabs.some(tab => tab.dirty && parseDraftIdFromPath(tab.filePath ?? '') === row.baseDraftId))) return
    setBusy(true)
    setError('')
    try {
      assertStoryProject(path)
      const revision = await ipc.invoke('db:revision-resolve', path, row.id, preview.version, decision)
      assertStoryProject(path)
      if (revision) refreshAfterStoryRevision(path, revision)
      else globalEventBus.emit('REFRESH_RESOURCE', { resources: ['drafts'] })
      toast.success(t('inspector.' + (decision === 'accept' ? 'accepted' : 'discarded')))
      refresh()
    } catch (cause) {
      const message = String(cause)
      setError(message.includes('REVISION_STALE') ? t('inspector.stale') : message)
    } finally { setBusy(false) }
  }

  function composeNote() {
    if (!line || !preview || !note.trim()) return
    assertStoryProject(path)
    const agent = useAgentStore.getState()
    const thread = agent.openChapterConversation(row.chapterNumber)
    useLayoutStore.getState().focusWorkspace(path, thread.id, 'thread')
    const text = t('inspector.noteContext', { chapter: row.chapterNumber, draft: row.draftVersion,
      revision: row.revisionIndex, side: t('storyRevision.' + line.side), line: line.number,
      quote: line.text, note: note.trim() })
    requestAnimationFrame(() => globalEventBus.emit('COMPOSE_NOTE', {
      projectPath: path, conversationId: thread.id, chapterNumber: row.chapterNumber, text,
    }))
    setNote('')
    setLine(undefined)
  }

  return <article className="inbox-entry">
    <button type="button" className="inbox-summary" aria-expanded={open} onClick={() => setOpen(!open)}>
      <FileDiff size={16} /><span><strong>{t('manuscript.chapterFormat', { number: row.chapterNumber })}{row.chapterTitle && ' · ' + row.chapterTitle}</strong>
        <small>{t('inspector.version', { draft: row.draftVersion, revision: row.revisionIndex })}</small></span>
      <ChevronRight size={14} className={open ? 'is-open' : ''} />
    </button>
    {open && <div className="inbox-preview">
      {row.userPrompt && <p className="inbox-intent">{row.userPrompt}</p>}
      {!preview && !error && <p role="status">{t('loading', { ns: 'common' })}</p>}
      {preview && <>
        <div className="inbox-diff"><DiffViewer original={preview.before} modified={preview.after} initialMode="inline" onComment={l => setLine(l)} /></div>
        {line && <div className="inbox-annotation">
          <label><MessageSquareText size={14}/>{t('inspector.commentLine', { line: line.number })}
            <textarea autoFocus value={note} onChange={e => setNote(e.target.value)} /></label>
          <button type="button" disabled={!note.trim()} onClick={composeNote}>{t('inspector.toComposer')}</button>
        </div>}
        <div className="inbox-actions">
          <button type="button" className="inbox-accept" disabled={busy || dirty || running || preview.stale} onClick={() => void resolve('accept')}>{t('inspector.accept')}</button>
          <button type="button" disabled={busy} onClick={() => void resolve('discard')}>{t('inspector.dismiss')}</button>
        </div>
        {(dirty || running) && <p role="status">{t(dirty ? 'inspector.saveFirst' : 'inspector.waitForWorkflow')}</p>}
        {preview.stale && <p role="status">{t('agentThread.selectionChanged')}</p>}
      </>}
      {error && <p role="alert">{error} <button type="button" onClick={() => setAttempt(n => n + 1)}>{t('assets.refresh')}</button></p>}
    </div>}
  </article>
}

export default function RevisionInbox({ path, revision, refresh }: { path: string; revision: number; refresh: () => void }) {
  const { t } = useTranslation('panels')
  const [rows, setRows] = useState<PendingRevision[]>()
  const [error, setError] = useState('')
  const thread = useAgentStore(s => s.getActiveConversation())
  const selected = useSelectionRevision(s => s.ready?.projectPath === path ? s.ready.revisionId : null)
  const book = useProjectStore(s => s.currentProject?.name)
  const artifacts = thread?.events.filter(e => e.type === 'artifact') ?? []
  useEffect(() => {
    let live = true
    ipc.invoke('db:revision-list-pending', path).then(list => { if (live) { setRows(list); setError('') } },
      cause => { if (live) setError(String(cause)) })
    return () => { live = false }
  }, [path, revision])
  return <div className="revision-inbox">
    <div className="inspector-section-head"><h3>{t('inspector.pending')}</h3>{book && <span>{book}</span>}{rows && <span>{rows.length}</span>}</div>
    {error ? <p role="alert">{error}</p> : !rows ? <p role="status">{t('loading', { ns: 'common' })}</p> :
      !rows.length ? <div className="inspector-quiet"><Inbox size={18}/><p>{t('inspector.noPending')}</p></div>
      : rows.map(row => <RevisionRow key={row.id} path={path} row={row} refresh={refresh} show={selected === row.id} />)}
    {artifacts.length > 0 && <section><div className="inspector-section-head"><h3>{t('inspector.outputs')}</h3><span>{artifacts.length}</span></div>
      {artifacts.map(event => event.type === 'artifact' && <ArtifactCard key={event.id} artifact={event.artifact} />)}</section>}
    <button type="button" className="inbox-history" onClick={() => useAgentStore.getState().setShowStoryHistory(true)}><Undo2 size={14}/>{t('storyRevision.history')}</button>
  </div>
}
