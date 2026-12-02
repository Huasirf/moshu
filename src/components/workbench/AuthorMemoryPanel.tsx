import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import AuthorMemoryHistory, { AuthorStyleDetails } from './AuthorMemoryHistory'
import type { AuthorMemoryHistoryRequest } from '../../shared/author-studio'
import { Plus, RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { AllInvokeChannels } from '../../shared/ipc-channels'
import { confirm } from '../ui/Confirm'
import './author-life.css'

type Memory = AllInvokeChannels['author-core:memory-query']['return'][number]
type Proposal = AllInvokeChannels['author-core:memory-propose']['args'][0]
type Mutation = AllInvokeChannels['author-core:memory-mutate']['args'][0]
type ReviewRequest = AllInvokeChannels['author-core:memory-review-batch']['args'][0]
type ReviewItem = ReviewRequest['items'][number]
type ReviewResult = AllInvokeChannels['author-core:memory-review-batch']['return']['items'][number]
type FormAction = Exclude<Mutation['action'], 'accept'>

interface Edit {
  entry: Memory
  action: FormAction
  title: string
  text: string
  reason: string
}

interface ReviewPreview {
  request: ReviewRequest
  entries: Memory[]
}

type ReviewEdit = { entry: Memory } & Required<NonNullable<ReviewItem['patch']>>
type Receipt = ReviewResult & { title: string }

const batchLimit = 50
const kinds = ['technique', 'preference', 'knowledge', 'experience', 'perspective'] as const
const statuses = ['active', 'candidate', 'disabled', 'deleted'] as const
const newProposal: Proposal = { title: '', text: '', kind: 'technique', source: '', useWhen: '', counterexample: '' }

const labels: Record<string, string> = {
  title: 'Author memory',
  scope: 'Shared by this author across books.',
  search: 'Search memories',
  includeInactive: 'Include disabled and deleted records',
  newEntry: 'New candidate',
  entryTitle: 'Title',
  text: 'Memory',
  kind: 'Type',
  source: 'Source',
  useWhen: 'When to use it',
  counterexample: 'Exception or counterexample',
  saveCandidate: 'Save candidate',
  saveRevision: 'Save revision',
  cancel: 'Cancel',
  empty: 'No memories match this view.',
  loading: 'Loading memories…',
  loadError: 'Could not load author memories.',
  saveError: 'Could not save this change. You can retry.',
  conflict: 'This memory changed. Review the latest version before editing again.',
  refresh: 'Refresh',
  accept: 'Accept',
  disable: 'Disable',
  delete: 'Delete',
  revise: 'Edit',
  reason: 'Reason',
  deleteMessage: 'Delete the contents of this memory? Its history will retain a record of the deletion.',
  deletedRecord: 'This memory was deleted.',
  trialCandidates: 'Trial candidates awaiting approval',
  approveTrial: 'Approve',
  rejectTrial: 'Reject',
  trialEmpty: 'No trial candidates awaiting approval.',
  'kinds.technique': 'Technique',
  'kinds.preference': 'Preference',
  'kinds.knowledge': 'Knowledge',
  'kinds.experience': 'Experience',
  'kinds.perspective': 'Perspective',
  'statuses.candidate': 'Candidates',
  'statuses.active': 'Active',
  'statuses.disabled': 'Disabled',
  'statuses.deleted': 'Deleted',
}

const reviewLabels: Record<string, readonly [string, string, string]> = {
  filterKind: ['记忆类型', 'Memory type', 'Тип памяти'],
  filterSource: ['记忆来源', 'Memory source', 'Источник памяти'],
  allSources: ['全部来源', 'All sources', 'Все источники'],
  noSource: ['未填写来源', 'No source set', 'Источник не указан'],
  recentlySaved: ['最近记下的', 'Recent memories', 'Недавние записи'],
  favorites: ['喜欢与偏好', 'Favorites and preferences', 'Любимое и предпочтения'],
  techniques: ['写作技法', 'Writing techniques', 'Приёмы письма'],
  experiences: ['见闻与阅历', 'Experience', 'Опыт'],
  perspectives: ['观点与改判', 'Perspectives', 'Взгляды'],
  knowledge: ['知识', 'Knowledge', 'Знания'],
  documentHash: ['来源文件指纹', 'Source file fingerprint', 'Отпечаток файла источника'],
  choose: ['勾选', 'Select', 'Выбрать'],
  chooseVisible: ['勾选当前结果', 'Select visible candidates', 'Выбрать видимых кандидатов'],
  chooseFirst: ['勾选前 50 条', 'Select first 50 candidates', 'Выбрать первые 50'],
  clearSelection: ['清空选择', 'Clear selection', 'Снять выделение'],
  selected: ['已选择', 'Selected', 'Выбрано'],
  approveBatch: ['批量采纳', 'Approve selected', 'Принять выбранные'],
  rejectBatch: ['批量拒绝', 'Reject selected', 'Отклонить выбранные'],
  approveReview: ['确认采纳', 'Confirm approval', 'Подтвердить принятие'],
  rejectReview: ['确认拒绝', 'Confirm rejection', 'Подтвердить отклонение'],
  missingExamples: ['尚未补充例证的旧卡', 'Older cards without examples', 'Старые карточки без примеров'],
  editReview: ['修改后采纳', 'Edit and approve', 'Изменить и принять'],
  editEvidence: ['修改技法后，请核对原有证据和示例是否仍适用。', 'After editing the technique, check the existing evidence and examples again.', 'После редактирования ещё раз проверьте доказательства и примеры.'],
  receipts: ['审批结果', 'Review results', 'Результаты проверки'],
  selectFailures: ['勾选仍待处理的可见条目', 'Select visible unresolved candidates', 'Выбрать видимых нерешённых кандидатов'],
  'results.approved': ['已采纳', 'Approved', 'Принято'],
  'results.rejected': ['已拒绝', 'Rejected', 'Отклонено'],
  'results.already_processed': ['已处理', 'Already processed', 'Уже обработано'],
  'results.conflict': ['版本发生变化，核对后再试', 'Version changed. Review before retrying.', 'Версия изменилась. Проверьте перед повтором.'],
  'results.missing': ['条目已不可用', 'Candidate is unavailable', 'Кандидат недоступен'],
  'results.blocked': ['未能处理', 'Unable to process', 'Не удалось обработать'],
  'results.deleted': ['已删除，不能重新采纳', 'Deleted and unavailable for approval', 'Удалено. Повторное принятие невозможно'],
  'results.invalidTrial': ['试学证据不完整', 'Trial evidence is incomplete', 'Пробные доказательства неполны'],
}

function isLegacyStyle(entry: Memory, trial = false) {
  return !entry.style && (trial || entry.sourceRef?.startsWith('sha256:') === true)
}

function matchesTrial(entry: Memory, query: string) {
  if (!query) return true
  return [entry.title, entry.text, entry.source, entry.sourceRef, entry.useWhen, entry.counterexample,
    ...(entry.style?.sceneTags ?? []), ...(entry.style?.evidence.map(item => `${item.locator} ${item.observation}`) ?? []),
    ...(entry.style?.examplePairs.map(pair => `${pair.context} ${pair.good} ${pair.bad} ${pair.why}`) ?? []),
  ].some(field => field?.toLocaleLowerCase().includes(query))
}

export default function AuthorMemoryPanel({ refreshSignal, projectPath }: { refreshSignal?: string; projectPath?: string }) {
  const { t, i18n } = useTranslation('sidebar')
  const lang = i18n.language.startsWith('zh') ? 0 : i18n.language.startsWith('ru') ? 2 : 1
  const label = (key: string) => t(`writingWorkspace.memory.${key}`, { defaultValue: reviewLabels[key]?.[lang] ?? labels[key] ?? key })
  const loadMemoryHistory = useCallback((input: AuthorMemoryHistoryRequest) =>
    ipc.invoke('author-core:memory-history', { ...input, projectPath }), [projectPath])
  const [entries, setEntries] = useState<Memory[] | null>(null)
  const [trialEntries, setTrialEntries] = useState<Memory[]>([])
  const [query, setQuery] = useState('')
  const [loadedQuery, setLoadedQuery] = useState('')
  const [kindFilter, setKindFilter] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [includeInactive, setIncludeInactive] = useState(false)
  const [revision, setRevision] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const [mutationError, setMutationError] = useState('')
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Proposal | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [reviewEdit, setReviewEdit] = useState<ReviewEdit | null>(null)
  const [selected, setSelected] = useState<Map<string, number>>(() => new Map())
  const [reviewPreview, setReviewPreview] = useState<ReviewPreview | null>(null)
  const [receipts, setReceipts] = useState<Receipt[]>([])
  const writing = useRef(false)
  const reviewHeading = useRef<HTMLElement>(null)

  useEffect(() => {
    if (reviewPreview) reviewHeading.current?.focus()
  }, [reviewPreview])

  useEffect(() => {
    let live = true
    const timeout = setTimeout(() => {
      void Promise.all([
        ipc.invoke('author-core:memory-query', { scope: 'author', projectPath, query: query.trim() || undefined, includeInactive }),
        ipc.invoke('author-core:style-trial-list', projectPath),
      ]).then(([result, trials]) => {
          if (!live) return
          setEntries(result)
          setTrialEntries(trials)
          setLoadedQuery(query.trim())
          setLoadFailed(false)
        }, () => {
          if (live) setLoadFailed(true)
        })
    }, query ? 220 : 0)
    return () => {
      live = false
      clearTimeout(timeout)
    }
  }, [query, includeInactive, revision, refreshSignal, projectPath])

  const refresh = () => setRevision(value => value + 1)
  const search = query.trim()
  const formalEntries = loadedQuery === search ? entries : null
  const sources = [...new Set([...trialEntries, ...(formalEntries ?? [])].flatMap(entry => entry.source ? [entry.source] : []))]
  if (sourceFilter && !sources.includes(sourceFilter)) sources.push(sourceFilter)
  const passesFilters = (entry: Memory) => (!kindFilter || entry.kind === kindFilter) &&
    (!sourceFilter || entry.source === sourceFilter)
  const visibleTrials = trialEntries.filter(entry => passesFilters(entry) && matchesTrial(entry, search.toLocaleLowerCase()))
  const visibleFormal = formalEntries?.filter(passesFilters)
  const candidates = [...visibleTrials, ...(visibleFormal?.filter(entry => entry.status === 'candidate') ?? [])]
  const selectedEntries = candidates.filter(entry => selected.get(entry.id) === entry.revision)
  const visibleFailed = candidates.filter(entry => receipts.some(receipt => receipt.id === entry.id &&
    (receipt.status === 'blocked' || receipt.status === 'conflict' || receipt.status === 'missing')))
  const inputsLocked = busy || !!reviewPreview

  function clearSelection() {
    setSelected(new Map())
    setReviewPreview(null)
  }

  function selectEntries(items: Memory[]) {
    setSelected(new Map(items.slice(0, batchLimit).map(entry => [entry.id, entry.revision])))
  }

  function toggleCandidate(entry: Memory, checked: boolean) {
    selectEntries(checked ? [...selectedEntries, entry] : selectedEntries.filter(item => item.id !== entry.id))
  }

  function openPreview(decision: ReviewItem['decision'], items: Memory[], patch?: ReviewItem['patch']) {
    if (busy || !items.length) return
    setMutationError('')
    setReviewPreview({
      entries: items,
      request: {
        requestId: crypto.randomUUID(), projectPath,
        items: items.map(entry => ({ id: entry.id, expectedRevision: entry.revision, decision, ...(patch ? { patch } : {}) })),
      },
    })
  }

  function reviewCandidates(preview: ReviewPreview) {
    void run(async () => {
      const result = await ipc.invoke('author-core:memory-review-batch', preview.request)
      const titles = new Map(preview.entries.map((entry, index) => [entry.id, preview.request.items[index].patch?.title ?? entry.title]))
      setReceipts(result.items.map(item => ({ ...item, title: titles.get(item.id) ?? item.id })))
      clearSelection()
      setReviewEdit(null)
    })
  }

  function openReviewEdit(entry: Memory) {
    setDraft(null)
    setEdit(null)
    setMutationError('')
    setReviewEdit({ entry, title: entry.title, text: entry.text, useWhen: entry.useWhen ?? '', counterexample: entry.counterexample ?? '' })
  }

  function submitReviewEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!reviewEdit) return
    const { entry, title, text, useWhen, counterexample } = reviewEdit
    if (!title.trim() || !text.trim()) return
    openPreview('approve', [entry], {
      title: title.trim(), text: text.trim(), useWhen: useWhen.trim(), counterexample: counterexample.trim(),
    })
  }

  async function run(write: () => Promise<unknown>) {
    if (writing.current) return
    writing.current = true
    setMutationError('')
    setBusy(true)
    try {
      if (await write() === false) return
      setEdit(null)
      setDraft(null)
      refresh()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/CONFLICT|STALE|REVISION_MISMATCH|MEMORY_CHANGED/i.test(message)) {
        setEdit(null)
        setReviewEdit(null)
        clearSelection()
        setMutationError('conflict')
        refresh()
      } else {
        setMutationError('saveError')
      }
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  const openEdit = (entry: Memory, action: FormAction) => {
    setDraft(null)
    setReviewEdit(null)
    setMutationError('')
    setEdit({ entry, action, title: entry.title, text: entry.text, reason: '' })
  }

  function submitProposal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft?.title.trim() || !draft.text.trim()) return
    void run(() => ipc.invoke('author-core:memory-propose', {
      ...draft, title: draft.title.trim(), text: draft.text.trim(),
      source: draft.source?.trim() || undefined,
      useWhen: draft.useWhen?.trim() || undefined,
      counterexample: draft.counterexample?.trim() || undefined,
    }))
  }

  function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!edit || busy) return
    const { entry, action, title, text, reason } = edit
    if (action === 'revise' ? (!title.trim() || !text.trim()) : !reason.trim()) return
    const mutation: Mutation = {
      scope: 'author', projectPath, id: entry.id, expectedRevision: entry.revision, action,
      ...(action === 'revise' ? { title: title.trim(), text: text.trim() } : {}),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    }
    void run(async () => {
      if (action === 'delete') {
        const approved = await confirm(label('deleteMessage'), {
          title: label('delete'), confirmText: label('delete'), cancelText: label('cancel'), danger: true,
        })
        if (!approved) return false
      }
      await ipc.invoke('author-core:memory-mutate', mutation)
    })
  }

  function renderCandidateCheckbox(entry: Memory) {
    const checked = selected.get(entry.id) === entry.revision
    return <input type="checkbox" checked={checked} aria-label={`${label('choose')} ${entry.title}`}
      disabled={inputsLocked || (!checked && selectedEntries.length >= batchLimit)}
      onChange={event => toggleCandidate(entry, event.currentTarget.checked)} />
  }

  function renderMemoryBody(entry: Memory, trial = false) {
    const sourceHash = entry.style && entry.sourceRef?.match(/^sha256:([a-f0-9]{64})\b/i)?.[1]
    return <>
      <p className="author-memory-text">{entry.text}</p>
      <dl>
        {entry.source && <div><dt>{label('source')}</dt><dd>{entry.source}</dd></div>}
        {sourceHash && <div><dt>{label('documentHash')}</dt><dd className="break-all"><code>{sourceHash}</code></dd></div>}
        {entry.sourceRef && !entry.style && <div><dt>{label('sourceLocation')}</dt><dd>{entry.sourceRef}</dd></div>}
        {entry.useWhen && <div><dt>{label('useWhen')}</dt><dd>{entry.useWhen}</dd></div>}
        {entry.counterexample && <div><dt>{label('counterexample')}</dt><dd>{entry.counterexample}</dd></div>}
      </dl>
      <AuthorStyleDetails style={entry.style} legacy={isLegacyStyle(entry, trial)} />
    </>
  }

  function renderReviewEdit(entry: Memory) {
    if (reviewEdit?.entry.id !== entry.id) return null
    return <form className="author-memory-form" onSubmit={submitReviewEdit}>
      <label>{label('entryTitle')}<input autoFocus required maxLength={200} disabled={inputsLocked} value={reviewEdit.title}
        onChange={event => setReviewEdit({ ...reviewEdit, title: event.currentTarget.value })} /></label>
      <label>{label('text')}<textarea rows={3} required maxLength={3600} disabled={inputsLocked} value={reviewEdit.text}
        onChange={event => setReviewEdit({ ...reviewEdit, text: event.currentTarget.value })} /></label>
      {(['useWhen', 'counterexample'] as const).map(field => <label key={field}>{label(field)}
        <textarea rows={2} maxLength={500} disabled={inputsLocked} value={reviewEdit[field]}
          onChange={event => setReviewEdit({ ...reviewEdit, [field]: event.currentTarget.value })} />
      </label>)}
      {entry.style && <p className="author-style-legacy">{label('editEvidence')}</p>}
      <div className="author-memory-actions">
        <button type="submit" className="author-small-button" disabled={inputsLocked}>{label('editReview')}</button>
        <button type="button" className="author-small-button" disabled={inputsLocked} onClick={() => setReviewEdit(null)}>{label('cancel')}</button>
      </div>
    </form>
  }

  function renderMemoryEntry(entry: Memory, trial = false) {
    const { status, id } = entry
    const candidate = status === 'candidate'
    const card = <details key={id} className="author-memory-entry">
      <summary>
        <span>{status === 'deleted' ? label('deletedRecord') : entry.title}</span>
        <small>{label(`kinds.${entry.kind}`)} · <time dateTime={new Date(entry.updatedAt).toISOString()}>
          {new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short' }).format(entry.updatedAt)}
        </time></small>
        {status === 'active' && <span className="author-life-memory-preview">{entry.text}</span>}
      </summary>
      {status !== 'deleted' && renderMemoryBody(entry, trial)}
      <small className="author-memory-meta">v{entry.revision} · <time dateTime={new Date(entry.updatedAt).toISOString()}>
        {new Date(entry.updatedAt).toLocaleString()}
      </time></small>
      {!trial && <AuthorMemoryHistory memoryId={id} revision={entry.revision} loadPage={loadMemoryHistory}
        label={label} restore={status === 'deleted' || inputsLocked ? undefined : async input => {
          await ipc.invoke('author-core:memory-restore', { ...input, projectPath })
          refresh()
        }} />}
      {status !== 'deleted' && edit?.entry.id !== id && reviewEdit?.entry.id !== id && <div className="author-memory-actions">
        {candidate && <>
          <button type="button" className="author-small-button" disabled={inputsLocked}
            onClick={() => void run(async () => {
              if (trial) {
                await ipc.invoke('author-core:style-trial-review', { id, expectedRevision: entry.revision, projectPath, decision: 'approve' })
              } else {
                await ipc.invoke('author-core:memory-mutate', { scope: 'author', projectPath, id, expectedRevision: entry.revision, action: 'accept' })
              }
            })}>{label(trial ? 'approveTrial' : 'accept')}</button>
          <button type="button" className="author-small-button" disabled={inputsLocked}
            onClick={() => openReviewEdit(entry)}>{label('editReview')}</button>
          <button type="button" className="author-small-button" disabled={inputsLocked}
            onClick={() => {
              if (trial) {
                void run(() => ipc.invoke('author-core:style-trial-review', { id, expectedRevision: entry.revision, projectPath, decision: 'reject' }))
              } else {
                openPreview('reject', [entry])
              }
            }}>{label('rejectTrial')}</button>
        </>}
        {!trial && <>
          {(candidate || status === 'active') && <button type="button" className="author-small-button"
            disabled={inputsLocked} onClick={() => openEdit(entry, 'revise')}>{label('revise')}</button>}
          {status === 'active' && <button type="button" className="author-small-button" disabled={inputsLocked}
            onClick={() => openEdit(entry, 'disable')}>{label('disable')}</button>}
          <button type="button" className="author-small-button author-memory-danger" disabled={inputsLocked}
            onClick={() => openEdit(entry, 'delete')}>{label('delete')}</button>
        </>}
      </div>}
      {candidate && renderReviewEdit(entry)}
      {edit?.entry.id === id && <form className="author-memory-form" onSubmit={submitEdit}>
        {edit.action === 'revise' && <>
          <label>{label('entryTitle')}<input autoFocus value={edit.title} required disabled={inputsLocked}
            onChange={event => setEdit({ ...edit, title: event.target.value })} /></label>
          <label>{label('text')}<textarea rows={3} value={edit.text} required disabled={inputsLocked}
            onChange={event => setEdit({ ...edit, text: event.target.value })} /></label>
        </>}
        <label>{label('reason')}<input autoFocus={edit.action !== 'revise'} value={edit.reason} required={edit.action !== 'revise'} disabled={inputsLocked}
          onChange={event => setEdit({ ...edit, reason: event.target.value })} /></label>
        <div className="author-memory-actions">
          <button type="submit" className={`author-small-button ${edit.action === 'delete' ? 'author-memory-danger' : ''}`}
            disabled={inputsLocked}>{label(edit.action === 'revise' ? 'saveRevision' : edit.action)}</button>
          <button type="button" className="author-small-button" disabled={inputsLocked}
            onClick={() => setEdit(null)}>{label('cancel')}</button>
        </div>
      </form>}
    </details>
    return candidate ? <div className="author-memory-review-item" key={id}>{renderCandidateCheckbox(entry)}{card}</div> : card
  }

  return <div className="author-memory">
    <div className="author-memory-controls">
      <div className="author-memory-scope">
        <p>{label(projectPath ? 'bookScope' : 'scope')}</p>
        <button type="button" className="workbench-icon" title={label('refresh')} aria-label={label('refresh')}
          onClick={refresh} disabled={inputsLocked}><RotateCw size={14} /></button>
      </div>
      <input type="search" value={query} placeholder={label('search')} aria-label={label('search')}
        maxLength={180} disabled={inputsLocked} onChange={event => { clearSelection(); setQuery(event.currentTarget.value) }} />
      <nav className="author-life-tabs" aria-label={label('filterKind')}>
        {([
          ['', 'recentlySaved'], ['preference', 'favorites'], ['technique', 'techniques'],
          ['experience', 'experiences'], ['perspective', 'perspectives'], ['knowledge', 'knowledge'],
        ] as const).map(([kind, title]) => <button type="button" key={title} aria-pressed={kindFilter === kind}
          disabled={inputsLocked} onClick={() => { clearSelection(); setKindFilter(kind) }}>{label(title)}</button>)}
      </nav>
      <div className="author-memory-filters">
        <select value={sourceFilter} aria-label={label('filterSource')} disabled={inputsLocked}
          onChange={event => { clearSelection(); setSourceFilter(event.currentTarget.value) }}>
          <option value="">{label('allSources')}</option>
          {sources.map(source => <option key={source} value={source}>{source}</option>)}
        </select>
      </div>
      <div className="author-memory-actions">
        <label><input type="checkbox" checked={includeInactive}
          disabled={inputsLocked}
          onChange={event => setIncludeInactive(event.target.checked)} />{label('includeInactive')}</label>
        {!projectPath && <button type="button" className="author-small-button" aria-expanded={Boolean(draft)} disabled={inputsLocked}
          onClick={() => { setEdit(null); setReviewEdit(null); setMutationError(''); setDraft(draft ? null : newProposal) }}>
          <Plus size={13} />{label('newEntry')}
        </button>}
        <button type="button" className="author-small-button" disabled={inputsLocked}
          onClick={() => { void run(async () => { await ipc.invoke('author-core:memory-index-rebuild') }) }}>
          {label('rebuildIndex')}
        </button>
      </div>
    </div>
    <div className="author-memory-scroll">
      {loadFailed && <p className="author-error" role="alert">{label('loadError')}</p>}
      {mutationError && <p className="author-error" role="alert">{label(mutationError)}</p>}
      {candidates.length > 0 && <div className="author-memory-actions author-memory-review-preview">
        <span aria-live="polite">{label('selected')} {selectedEntries.length} / {batchLimit}</span>
        <button type="button" className="author-small-button" disabled={inputsLocked} onClick={() => selectEntries(candidates)}>
          {label(candidates.length > batchLimit ? 'chooseFirst' : 'chooseVisible')}
        </button>
        <button type="button" className="author-small-button" disabled={inputsLocked || !selectedEntries.length}
          onClick={clearSelection}>{label('clearSelection')}</button>
        <button type="button" className="author-small-button" disabled={inputsLocked || !selectedEntries.length}
          onClick={() => openPreview('approve', selectedEntries)}>{label('approveBatch')}</button>
        <button type="button" className="author-small-button" disabled={inputsLocked || !selectedEntries.length}
          onClick={() => openPreview('reject', selectedEntries)}>{label('rejectBatch')}</button>
      </div>}
      {reviewPreview && <section className="author-memory-entry author-memory-review-preview" aria-label={label('selected')}>
        <strong ref={reviewHeading} tabIndex={-1}>
          {label(reviewPreview.request.items[0].decision === 'approve' ? 'approveReview' : 'rejectReview')} · {reviewPreview.entries.length}
        </strong>
        <p>{label(projectPath ? 'bookScope' : 'scope')}</p>
        {reviewPreview.entries.some(entry => isLegacyStyle(entry, trialEntries.some(trial => trial.id === entry.id))) &&
          <p className="author-style-legacy">{label('missingExamples')}</p>}
        <ul>
          {reviewPreview.entries.map((entry, index) => <li key={entry.id}>
            {reviewPreview.request.items[index].patch?.title ?? entry.title} · {entry.source || label('noSource')} · v{entry.revision}
          </li>)}
        </ul>
        <div className="author-memory-actions">
          <button type="button" className="author-small-button" disabled={busy} onClick={() => reviewCandidates(reviewPreview)}>
            {label(reviewPreview.request.items[0].decision === 'approve' ? 'approveReview' : 'rejectReview')}
          </button>
          <button type="button" className="author-small-button" disabled={busy} onClick={() => setReviewPreview(null)}>{label('cancel')}</button>
        </div>
      </section>}
      {receipts.length > 0 && <details open className="author-memory-entry author-memory-review-receipts">
        <summary>{label('receipts')} · {receipts.length}</summary>
        <ul role="status">
          {receipts.map(receipt => {
            const reason = receipt.code === 'AUTHOR_MEMORY_FINGERPRINT_DELETED' ? 'deleted' :
              receipt.code === 'AUTHOR_STYLE_TRIAL_INVALID' ? 'invalidTrial' : receipt.status
            return <li key={receipt.id}><strong>{receipt.title}</strong><span>{label(`results.${reason}`)}</span></li>
          })}
        </ul>
        {visibleFailed.length > 0 && <button type="button" className="author-small-button mt-2" disabled={inputsLocked}
          onClick={() => selectEntries(visibleFailed)}>{label('selectFailures')}</button>}
      </details>}
      {visibleTrials.length > 0 && <section className="author-memory-section" data-memory-status="candidate">
        <h3>{label('trialCandidates')} <span>{visibleTrials.length}</span></h3>
        {visibleTrials.map(entry => renderMemoryEntry(entry, true))}
      </section>}
      {draft && <form className="author-memory-form" onSubmit={submitProposal}>
        <h3>{label('newEntry')}</h3>
        <label>{label('kind')}
          <select autoFocus value={draft.kind} disabled={inputsLocked} onChange={event => setDraft({ ...draft, kind: event.target.value as Proposal['kind'] })}>
            {kinds.map(kind => <option key={kind} value={kind}>{label(`kinds.${kind}`)}</option>)}
          </select>
        </label>
        <label>{label('entryTitle')}<input value={draft.title} required disabled={inputsLocked}
          onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>{label('text')}<textarea rows={3} value={draft.text} required disabled={inputsLocked}
          onChange={event => setDraft({ ...draft, text: event.target.value })} /></label>
        {(['source', 'useWhen', 'counterexample'] as const).map(field => <label key={field}>{label(field)}
          <input value={draft[field] ?? ''} disabled={inputsLocked} onChange={event => setDraft({ ...draft, [field]: event.target.value })} />
        </label>)}
        <div className="author-memory-actions">
          <button type="submit" className="author-small-button" disabled={inputsLocked}>{label('saveCandidate')}</button>
          <button type="button" className="author-small-button" disabled={inputsLocked} onClick={() => setDraft(null)}>{label('cancel')}</button>
        </div>
      </form>}
      {!formalEntries && !loadFailed && <p role="status">{label('loading')}</p>}
      {visibleFormal?.length === 0 && visibleTrials.length === 0 && !loadFailed && <p>{label('empty')}</p>}
      {statuses.map(status => {
        const matching = visibleFormal?.filter(entry => entry.status === status)
          .sort((left, right) => right.updatedAt - left.updatedAt) ?? []
        if (!matching.length) return null
        return <section key={status} className="author-memory-section" data-memory-status={status}>
          <h3>{label(`statuses.${status}`)} <span>{matching.length}</span></h3>
          {matching.map(entry => renderMemoryEntry(entry))}
        </section>
      })}
    </div>
  </div>
}
