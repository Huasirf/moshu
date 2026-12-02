import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { AuthorReferenceDraft, AuthorReferenceEdit, AuthorReferenceEntry } from '../../shared/author-studio'
import { confirm } from '../ui/Confirm'

const kinds = ['style', 'fiction', 'reality'] as const
const certainties = ['verified', 'reported', 'fictional', 'unknown'] as const
const provenanceFields = [['source', 320], ['coverage', 280], ['locator', 1100]] as const
const textFields = ['title', 'abstract', ...provenanceFields.map(([name]) => name)] as const

const labels = {
  scope: ['作者资料库', 'Author reference library'],
  search: ['搜索标题、摘要和来源', 'Search titles, abstracts, and sources'],
  type: ['资料类型', 'Reference type'],
  allKinds: ['全部类型', 'All types'],
  refresh: ['刷新参考资料', 'Refresh references'],
  add: ['新增参考', 'Add reference'],
  edit: ['修订记录', 'Revise entry'],
  saveEdit: ['保存修订', 'Save changes'],
  editError: ['无法保存修订。记录可能已更新，请刷新后重新编辑。', 'Could not save the revision. Refresh before editing again.'],
  title: ['标题', 'Title'],
  abstract: ['可用摘要', 'Reference abstract'],
  source: ['来源名称', 'Source name'],
  coverage: ['实际读取范围', 'Reading coverage'],
  locator: ['出处位置', 'Source locator'],
  coverageHint: ['例如：看了第 3 段，或只读到视频简介', 'For example, paragraph 3 or video description only'],
  locatorHint: ['链接、页码或时段', 'Link, page, or time range'],
  certainty: ['证据状态', 'Evidence status'],
  save: ['保存并采纳', 'Save and adopt'],
  cancel: ['取消', 'Cancel'],
  remove: ['删除参考', 'Delete reference'],
  confirmRemove: ['删除这条参考资料？之后的检索将不再返回它。', 'Delete this reference? Future searches will no longer return it.'],
  loading: ['正在读取参考资料…', 'Loading references…'],
  empty: ['没有符合条件的参考资料。', 'No matching references.'],
  listError: ['参考资料读取失败。可以刷新重试。', 'Could not load references. Refresh to retry.'],
  createError: ['无法保存参考资料。请检查输入并重试。', 'Could not save the reference. Check your input and try again.'],
  removeError: ['无法删除参考资料。可以重试。', 'Could not delete the reference. Try again.'],
  'kind.style': ['文风', 'Writing style'],
  'kind.fiction': ['小说情节机制', 'Fiction techniques'],
  'kind.reality': ['现实资料', 'Real-world sources'],
  'certainty.verified': ['已核实', 'Verified'],
  'certainty.reported': ['来源叙述', 'Reported'],
  'certainty.fictional': ['虚构', 'Fictional'],
  'certainty.unknown': ['待核实', 'Unverified'],
} as const

interface ReferenceResult {
  request: string
  entries: AuthorReferenceEntry[]
  failed?: boolean
}

export default function AuthorReferencesPanel({ refreshSignal, initialId }: { refreshSignal?: string; initialId?: string }) {
  const { t, i18n } = useTranslation('sidebar')
  const label = (key: keyof typeof labels) => t(`writingWorkspace.references.${key}`, {
    defaultValue: labels[key][i18n.language?.startsWith('zh') ? 0 : 1],
  })
  const [kind, setKind] = useState<AuthorReferenceDraft['kind'] | ''>('')
  const [query, setQuery] = useState('')
  const [focusId, setFocusId] = useState(initialId)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<ReferenceResult | null>(null)
  const [draft, setDraft] = useState<AuthorReferenceDraft | null>(null)
  const [edit, setEdit] = useState<AuthorReferenceEdit | null>(null)
  const [mutationError, setMutationError] = useState<'createError' | 'removeError' | 'editError' | null>(null)
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const search = query.trim()
  const request = JSON.stringify([kind, search, revision, refreshSignal, focusId])
  const current = result?.request === request ? result : null

  useEffect(() => {
    let live = true
    const timer = setTimeout(() => {
      const filter = { kind: kind || undefined, query: search || undefined }
      const fetchEntries = focusId
        ? ipc.invoke('author-core:reference-get', focusId).then(entry => entry ? [entry] : [])
        : Promise.all([ipc.invoke('author-core:reference-list', filter), ipc.invoke('author-core:reference-candidates', filter)])
          .then(([active, pending]) => [...pending, ...active])
      void fetchEntries.then(
        entries => { if (live) setResult({ request, entries }) },
        () => { if (live) setResult({ request, entries: [], failed: true }) },
      )
    }, search ? 180 : 0)
    return () => {
      clearTimeout(timer)
      live = false
    }
  }, [focusId, kind, request, search])

  const refresh = () => setRevision(value => value + 1)

  async function mutate(error: 'createError' | 'removeError' | 'editError', operation: () => Promise<void>) {
    if (writing.current) return
    writing.current = true
    setBusy(true)
    setMutationError(null)
    try {
      await operation()
    } catch {
      setMutationError(error)
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || textFields.some(field => !draft[field].trim())) return
    void mutate('createError', async () => {
      await ipc.invoke('author-core:reference-create', draft)
      setDraft(null)
      setKind(draft.kind)
      setQuery('')
      refresh()
    })
  }

  function remove(entry: AuthorReferenceEntry) {
    void mutate('removeError', async () => {
      const approved = await confirm(label('confirmRemove'), {
        title: label('remove'), confirmText: label('remove'), cancelText: label('cancel'), danger: true,
      })
      if (!approved) return
      await ipc.invoke('author-core:reference-remove', entry.id)
      refresh()
    })
  }

  function saveEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!edit?.title.trim() || !edit.abstract.trim()) return
    void mutate('editError', async () => {
      await ipc.invoke('author-core:reference-edit', edit)
      setEdit(null)
      refresh()
    })
  }

  return <section className="author-memory" aria-label={label('scope')}>
    <div className="author-memory-controls">
      <div className="author-memory-scope">
        <p>{label('scope')}</p>
        <button type="button" className="workbench-icon" aria-label={label('refresh')} title={label('refresh')}
          disabled={busy} onClick={refresh}><RotateCw size={14} /></button>
      </div>
      {focusId ? <button className="author-small-button" type="button" onClick={() => setFocusId(undefined)}>
        {t('writingWorkspace.references.showAll', { defaultValue: '查看所有参考' })}
      </button> : <input type="search" value={query} maxLength={180} placeholder={label('search')} aria-label={label('search')}
        onChange={event => setQuery(event.target.value)} />}
      <div className="author-memory-actions">
        <select className="flex-1" value={kind} aria-label={label('type')} onChange={event => setKind(event.target.value as typeof kind)}>
          <option value="">{label('allKinds')}</option>
          {kinds.map(value => <option value={value} key={value}>{label(`kind.${value}`)}</option>)}
        </select>
        <button type="button" className="author-small-button shrink-0" aria-expanded={Boolean(draft)} disabled={busy}
          onClick={() => {
            setMutationError(null)
            setDraft(draft ? null : { kind: kind || 'style', title: '', abstract: '', source: '', coverage: '', locator: '', certainty: 'unknown' })
          }}><Plus size={13} />{label('add')}</button>
      </div>
    </div>
    <div className="author-memory-scroll">
      {mutationError && <p className="author-error" role="alert">{label(mutationError)}</p>}
      {draft && <form className="author-memory-form" onSubmit={submit}>
        <h3>{label('add')}</h3>
        <label>{label('type')}
          <select value={draft.kind} disabled={busy} onChange={event => setDraft({ ...draft, kind: event.target.value as AuthorReferenceDraft['kind'] })}>
            {kinds.map(value => <option value={value} key={value}>{label(`kind.${value}`)}</option>)}
          </select>
        </label>
        <label>{label('title')}<input autoFocus value={draft.title} required maxLength={160} disabled={busy}
          onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>{label('abstract')}<textarea rows={3} value={draft.abstract} required maxLength={420} disabled={busy}
          onChange={event => setDraft({ ...draft, abstract: event.target.value })} /></label>
        {provenanceFields.map(([field, limit]) => <label key={field}>{label(field)}
          <input value={draft[field]} required maxLength={limit} disabled={busy}
            placeholder={field === 'coverage' ? label('coverageHint') : field === 'locator' ? label('locatorHint') : undefined}
            onChange={event => setDraft({ ...draft, [field]: event.target.value })} />
        </label>)}
        <label>{label('certainty')}
          <select value={draft.certainty} disabled={busy} onChange={event => setDraft({ ...draft, certainty: event.target.value as AuthorReferenceDraft['certainty'] })}>
            {certainties.map(value => <option value={value} key={value}>{label(`certainty.${value}`)}</option>)}
          </select>
        </label>
        <div className="author-memory-actions">
          <button type="submit" className="author-small-button" disabled={busy || textFields.some(field => !draft[field].trim())}>{label('save')}</button>
          <button type="button" className="author-small-button" disabled={busy} onClick={() => setDraft(null)}>{label('cancel')}</button>
        </div>
      </form>}
      {!current && <p role="status">{label('loading')}</p>}
      {current?.failed && <p className="author-error" role="alert">{label('listError')}</p>}
      {current && !current.failed && current.entries.length === 0 && <p>{label('empty')}</p>}
      {current?.entries.map(entry => <details key={entry.id} className="author-memory-entry" open={entry.id === focusId || undefined}>
        <summary><span>{entry.title}</span><small>{entry.status === 'candidate'
          ? t('writingWorkspace.memory.statuses.candidate') : label(`kind.${entry.kind}`)}</small></summary>
        {edit?.id === entry.id ? <form className="author-memory-form" onSubmit={saveEdit}>
          <label>{label('title')}<input autoFocus value={edit.title} maxLength={160} required disabled={busy}
            onChange={event => setEdit({ ...edit, title: event.target.value })} /></label>
          <label>{label('abstract')}<textarea rows={4} value={edit.abstract} maxLength={420} required disabled={busy}
            onChange={event => setEdit({ ...edit, abstract: event.target.value })} /></label>
          <div className="author-memory-actions">
            <button type="submit" className="author-small-button" disabled={busy}>{label('saveEdit')}</button>
            <button type="button" className="author-small-button" disabled={busy} onClick={() => setEdit(null)}>{label('cancel')}</button>
          </div>
        </form> : <p className="author-memory-text">{entry.abstract}</p>}
        <dl>
          {provenanceFields.map(([field]) => <div key={field}><dt>{label(field)}</dt><dd>{entry[field]}</dd></div>)}
          <div><dt>{label('certainty')}</dt><dd>{label(`certainty.${entry.certainty}`)}</dd></div>
        </dl>
        <small className="author-memory-meta"><time dateTime={new Date(entry.createdAt).toISOString()}>
          {new Date(entry.createdAt).toLocaleString(i18n.language)}
        </time></small>
        {entry.status === 'candidate' && <button type="button" className="author-small-button" disabled={busy}
          onClick={() => { void mutate('createError', async () => {
            await ipc.invoke('author-core:reference-adopt', entry.id)
            refresh()
          }) }}>{t('writingWorkspace.memory.accept')}</button>}
        {edit?.id !== entry.id && <button type="button" className="author-small-button" disabled={busy} onClick={() => {
          setMutationError(null)
          setEdit({ id: entry.id, expectedTitle: entry.title, expectedAbstract: entry.abstract, title: entry.title, abstract: entry.abstract })
        }}>{label('edit')}</button>}
        <button type="button" className="author-small-button author-memory-danger" disabled={busy || edit?.id === entry.id} onClick={() => remove(entry)}>
          {label('remove')}
        </button>
      </details>)}
    </div>
  </section>
}
