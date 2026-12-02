import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AuthorShelfHistory, AuthorShelfItem, AuthorShelfKind, AuthorShelfNoteInput, AuthorShelfPage, AuthorShelfQuery,
  AuthorShelfStatus, AuthorShelfStatusInput, AuthorShelfSummary, AuthorShelfWorkInput,
} from '../../shared/author-shelf'
import { randomUUID } from '../../utils/id'
import './author-shelf.css'

export interface AuthorShelfProps {
  kind: AuthorShelfKind
  load: (query: AuthorShelfQuery) => Promise<AuthorShelfPage>
  loadHistory: (id: string, beforeRevision?: number) => Promise<AuthorShelfHistory>
  saveNote: (input: AuthorShelfNoteInput) => Promise<AuthorShelfItem>
  saveWork: (input: AuthorShelfWorkInput) => Promise<AuthorShelfItem>
  changeStatus: (input: AuthorShelfStatusInput) => Promise<AuthorShelfItem>
  samples: Array<{ id: string; label: string }>
  onOpenSample?: (id: string) => void
  onStartSample?: () => void
  today?: string
}

const copy = {
  notes: ['便条', 'Notes', 'Заметки'],
  works: ['她的作品', 'Her work', 'Её работы'],
  addNote: ['新写便条', 'New note', 'Новая заметка'],
  addWork: ['从试写保存作品', 'Save a writing sample', 'Сохранить пробный текст'],
  editNote: ['修订便条', 'Revise note', 'Изменить заметку'],
  editWork: ['从试写保存新版', 'Save a new version', 'Сохранить новую версию'],
  empty: ['这里还没有记录。', 'Nothing here yet.', 'Здесь пока ничего нет.'],
  noSamples: ['先请作者完成一次试写，再从这里保存实际答卷。', 'Ask the author for a writing sample, then save its response here.', 'Сначала попросите автора написать пробный текст, затем сохраните ответ здесь.'],
  startSample: ['去试写', 'Start a writing sample', 'Написать пробный текст'],
  title: ['标题', 'Title', 'Название'],
  body: ['便条内容', 'Note text', 'Текст заметки'],
  due: ['约定日期（可选）', 'Due date (optional)', 'Срок (необязательно)'],
  undated: ['无日期', 'No due date', 'Без срока'],
  overdue: ['已过期', 'Overdue', 'Просрочено'],
  sample: ['已完成的试写', 'Completed writing sample', 'Готовый пробный текст'],
  openSample: ['查看原试写', 'Open original sample', 'Открыть исходный текст'],
  chooseSample: ['请选择一篇试写', 'Choose a writing sample', 'Выберите пробный текст'],
  save: ['保存', 'Save', 'Сохранить'],
  saving: ['正在保存…', 'Saving…', 'Сохранение…'],
  cancel: ['取消', 'Cancel', 'Отмена'],
  more: ['加载更多', 'Load more', 'Загрузить ещё'],
  older: ['再看旧版', 'Older versions', 'Более ранние версии'],
  versionHistory: ['修订历史', 'Version history', 'История версий'],
  backToLatest: ['回到最新版', 'Back to the latest', 'Вернуться к последней версии'],
  loading: ['正在读取…', 'Loading…', 'Загрузка…'],
  retry: ['重新读取', 'Reload', 'Перезагрузить'],
  error: ['操作未完成，请重试。', 'The operation did not finish. Try again.', 'Не удалось завершить действие. Повторите попытку.'],
  changed: ['记录已在别处更新。请刷新后再保存。', 'This record changed. Reload before saving.', 'Запись изменилась. Перезагрузите перед сохранением.'],
  all: ['全部', 'All', 'Все'],
  open: ['进行中', 'Open', 'Открыто'],
  done: ['已完成', 'Done', 'Выполнено'],
  shelved: ['已搁置', 'Shelved', 'Отложено'],
  complete: ['标记完成', 'Mark done', 'Отметить выполнение'],
  shelve: ['搁置', 'Shelve', 'Отложить'],
  reopen: ['恢复', 'Reopen', 'Возобновить'],
  owner: ['主人', 'Owner', 'Владелец'],
  author: ['作者', 'Author', 'Автор'],
  filter: ['状态', 'Status', 'Состояние'],
} as const

type Editor = { item?: AuthorShelfItem; title: string; body: string; due: string; jobId: string }
type PanelState = { page: AuthorShelfPage; detail?: AuthorShelfHistory }
const emptyPage: AuthorShelfPage = { items: [], next: null }
const emptyEditor: Editor = { title: '', body: '', due: '', jobId: '' }

export default function AuthorShelf({
  kind, load, loadHistory, saveNote, saveWork, changeStatus, samples, onOpenSample, onStartSample, today,
}: AuthorShelfProps) {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label = (key: keyof typeof copy) => t(`writingWorkspace.shelf.${key}`, { defaultValue: copy[key][language] })
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
  const heading = label(kind === 'note' ? 'notes' : 'works')
  const [state, setState] = useState<PanelState>({ page: emptyPage })
  const [filter, setFilter] = useState<AuthorShelfStatus | ''>('')
  const [viewing, setViewing] = useState<string>()
  const [viewRevision, setViewRevision] = useState<number>()
  const [editor, setEditor] = useState<Editor>()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const writing = useRef(false)
  const unconfirmed = useRef<{ key: string; requestId: string } | undefined>(undefined)

  const query: AuthorShelfQuery = { kind, status: filter || undefined }
  useEffect(() => {
    let alive = true
    void load({ kind, status: filter || undefined }).then(page => {
      if (alive) { setState(previous => ({ ...previous, page })); setLoading(false) }
    }, () => {
      if (alive) { setError('read'); setLoading(false) }
    })
    return () => { alive = false }
  }, [load, kind, filter, refresh])

  useEffect(() => {
    if (!viewing) return
    let alive = true
    void loadHistory(viewing).then(detail => {
      if (alive) setState(previous => ({ ...previous, detail }))
    }, () => {
      if (alive) setError('read')
    })
    return () => { alive = false }
  }, [loadHistory, viewing, refresh])

  function open(item: AuthorShelfSummary) {
    setError('')
    setEditor(undefined)
    setViewRevision(undefined)
    setViewing(item.id)
  }

  async function write(operation: () => Promise<AuthorShelfItem>) {
    if (writing.current) return
    writing.current = true
    setBusy(true)
    setError('')
    try {
      const item = await operation()
      unconfirmed.current = undefined
      open(item)
      setRefresh(previous => previous + 1)
    } catch (failure) {
      setError(failure instanceof Error && failure.message.includes('AUTHOR_SHELF_REVISION_CONFLICT') ? 'conflict' : 'write')
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  function requestId(values: unknown[]) {
    const key = JSON.stringify(values)
    if (unconfirmed.current?.key !== key) unconfirmed.current = { key, requestId: randomUUID() }
    return unconfirmed.current.requestId
  }

  function change(item: AuthorShelfItem, status: AuthorShelfStatus) {
    const id = requestId(['status', item.id, item.revision, status])
    void write(() => changeStatus({ requestId: id, id: item.id, expectedRevision: item.revision, status }))
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editor) return
    const { item, title, body, due, jobId } = editor
    const request = { requestId: requestId([kind, item?.id, item?.revision, title, body, due, jobId]), id: item?.id, expectedRevision: item?.revision }
    void write(() => kind === 'note'
      ? saveNote({ ...request, title: title.trim() || undefined, text: body, dueDay: due || null })
      : saveWork({ ...request, title, jobId }))
  }

  const { page } = state
  const detail = state.detail?.item.id === viewing ? state.detail : undefined
  const item = detail?.item
  const revision = detail?.revisions.find(entry => entry.revision === viewRevision) ?? item?.current

  return <section className="author-studio-page author-shelf" aria-label={heading}>
    <header className="author-page-heading">
      <div className="author-page-title"><h2>{heading}</h2></div>
      <button type="button" className="author-small-button"
        disabled={busy || kind === 'work' && samples.length === 0}
        onClick={() => { setError(''); setEditor(emptyEditor) }}>
        {label(kind === 'note' ? 'addNote' : 'addWork')}
      </button>
    </header>
    <div className="author-page-content author-shelf-scroll">
      <div className="author-shelf-layout">
        <aside className="author-control-stack">
          <label className="author-control-field"><span>{label('filter')}</span>
            <select value={filter} disabled={busy || loading} onChange={event => {
              setLoading(true)
              setError('')
              setFilter(event.currentTarget.value as AuthorShelfStatus | '')
            }}>
              <option value="">{label('all')}</option>
              <option value="open">{label('open')}</option>
              {kind === 'note' && <option value="done">{label('done')}</option>}
              <option value="shelved">{label('shelved')}</option>
            </select>
          </label>
          {loading ? <p role="status">{label('loading')}</p> : !page.items.length && <p>{label('empty')}</p>}
          {page.items.map(entry => <button key={entry.id} type="button" className="author-shelf-row"
            aria-current={viewing === entry.id ? 'true' : undefined} disabled={busy} onClick={() => open(entry)}>
            <strong>{entry.title}</strong>
            <span>{label(entry.status)} · v{entry.revision} · {date.format(entry.updatedAt)}</span>
            <span>{entry.preview}</span>
          </button>)}
          {page.next && <button type="button" className="author-small-button" disabled={busy || loading} onClick={async () => {
            setLoading(true)
            setError('')
            try {
              const next = await load({ ...query, before: page.next ?? undefined })
              setState(previous => ({ ...previous, page: {
                items: [...page.items, ...next.items.filter(entry => !page.items.some(shown => shown.id === entry.id))],
                next: next.next,
              } }))
            } catch { setError('read') } finally { setLoading(false) }
          }}>{label('more')}</button>}
        </aside>
        <article className="author-control-stack author-shelf-detail">
          {error && <div className="author-control-actions">
            <p role="alert" className="author-error">{label(error === 'conflict' ? 'changed' : 'error')}</p>
            {(error === 'read' || error === 'conflict') && <button type="button" className="author-small-button" onClick={() => {
              setError('')
              setEditor(undefined)
              setViewRevision(undefined)
              setRefresh(previous => previous + 1)
            }}>{label('retry')}</button>}
          </div>}
          {kind === 'work' && !samples.length && !item && <div className="author-control-actions">
            <p>{label('noSamples')}</p>
            {onStartSample && <button type="button" className="author-small-button" onClick={onStartSample}>{label('startSample')}</button>}
          </div>}
          {editor ? <form className="author-control-stack" onSubmit={submit}>
            <h3>{label(kind === 'note' ? editor.item ? 'editNote' : 'addNote' : editor.item ? 'editWork' : 'addWork')}</h3>
            <label className="author-control-field"><span>{label('title')}</span>
              <input value={editor.title} maxLength={120} required={kind === 'work'} disabled={busy} autoFocus
                onChange={event => setEditor({ ...editor, title: event.currentTarget.value })} />
            </label>
            {kind === 'note' ? <>
              <label className="author-control-field"><span>{label('body')}</span>
                <textarea rows={4} value={editor.body} required maxLength={200} disabled={busy}
                  onChange={event => setEditor({ ...editor, body: event.currentTarget.value })} />
              </label>
              <label className="author-control-field"><span>{label('due')}</span>
                <input type="date" value={editor.due} disabled={busy} onChange={event => setEditor({ ...editor, due: event.currentTarget.value })} />
              </label>
            </> : <label className="author-control-field"><span>{label('sample')}</span>
              <select required value={editor.jobId} disabled={busy} onChange={event => setEditor({ ...editor, jobId: event.currentTarget.value })}>
                <option value="">{label('chooseSample')}</option>
                {samples.map(sample => <option value={sample.id} key={sample.id}>{sample.label}</option>)}
              </select>
            </label>}
            <div className="author-control-actions">
              <button className="author-small-button" type="submit" disabled={busy || (kind === 'note' ? !editor.body.trim() : !editor.title.trim() || !editor.jobId)}>
                {label(busy ? 'saving' : 'save')}
              </button>
              <button type="button" className="author-small-button" disabled={busy} onClick={() => setEditor(undefined)}>{label('cancel')}</button>
            </div>
          </form> : item && revision ? <>
            <header className="author-control-stack">
              <h3>{revision.title}</h3>
              <p>v{revision.revision} · {label(revision.editor)} · {date.format(revision.at)} · {label(revision.status)}</p>
              {kind === 'note' && <p>{revision.dueDay ?? label('undated')}
                {today && revision.status === 'open' && revision.dueDay && revision.dueDay < today ? ` · ${label('overdue')}` : ''}
              </p>}
              {revision.model && <p>{revision.model}</p>}
            </header>
            <p className="author-shelf-prose">{revision.text}</p>
            <div className="author-control-actions">
              {revision.jobId && onOpenSample && <button type="button" className="author-small-button"
                onClick={() => onOpenSample(revision.jobId!)}>{label('openSample')}</button>}
              {revision.revision === item.revision ? <>
                <button type="button" className="author-small-button" disabled={busy || kind === 'work' && !samples.length}
                  onClick={() => setEditor({ item, title: revision.title, body: revision.text, due: revision.dueDay ?? '', jobId: '' })}>
                  {label(kind === 'note' ? 'editNote' : 'editWork')}
                </button>
                {kind === 'note' && item.status === 'open' && <button type="button" className="author-small-button" disabled={busy}
                  onClick={() => change(item, 'done')}>
                  {label('complete')}
                </button>}
                <button type="button" className="author-small-button" disabled={busy}
                  onClick={() => change(item, item.status === 'open' ? 'shelved' : 'open')}>
                  {label(item.status === 'open' ? 'shelve' : 'reopen')}
                </button>
              </> : <button type="button" className="author-small-button" onClick={() => setViewRevision(undefined)}>{label('backToLatest')}</button>}
            </div>
            <details className="author-shelf-history">
              <summary>{label('versionHistory')}</summary>
              {detail.revisions.map(entry => <button type="button" key={entry.revision} className="author-small-button"
                aria-pressed={entry.revision === revision.revision} onClick={() => setViewRevision(entry.revision)}>
                v{entry.revision} · {date.format(entry.at)} · {label(entry.editor)}
              </button>)}
              {detail.nextBeforeRevision && <button type="button" className="author-small-button" disabled={busy} onClick={async () => {
                setBusy(true)
                setError('')
                try {
                  const earlier = await loadHistory(item.id, detail.nextBeforeRevision ?? undefined)
                  setState(previous => ({ ...previous, detail: {
                    ...earlier, revisions: [...detail.revisions, ...earlier.revisions],
                  } }))
                } catch { setError('read') } finally { setBusy(false) }
              }}>{label('older')}</button>}
            </details>
          </> : viewing && !error && <p role="status">{label('loading')}</p>}
        </article>
      </div>
    </div>
  </section>
}
