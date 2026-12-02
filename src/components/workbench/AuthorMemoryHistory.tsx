import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AuthorMemoryEntry, AuthorMemoryHistoryPage } from '../../shared/author-studio'
import { confirm } from '../ui/Confirm'
import './author-memory-evidence.css'

type Snapshot = NonNullable<AuthorMemoryHistoryPage['items'][number]['snapshot']>
type LoadRequest = { id: string; beforeRevision?: number }
type Label = (key: string) => string

interface Props {
  memoryId: string
  revision: number
  loadPage: (input: LoadRequest) => Promise<AuthorMemoryHistoryPage>
  restore?: (input: { id: string; expectedRevision: number; fromRevision: number }) => Promise<void>
  label: Label
}

type ScalarField = Exclude<keyof Snapshot, 'style'>

const fields: Array<{ key: ScalarField; label: string }> = [
  { key: 'title', label: 'entryTitle' },
  { key: 'text', label: 'text' },
  { key: 'kind', label: 'kind' },
  { key: 'status', label: 'history.status' },
  { key: 'sourceLabel', label: 'source' },
  { key: 'sourceRef', label: 'history.sourceRef' },
  { key: 'useWhen', label: 'useWhen' },
  { key: 'counterexample', label: 'counterexample' },
]

function fieldText(snapshot: Snapshot, field: ScalarField, label: Label) {
  if (field === 'kind') return label(`kinds.${snapshot.kind}`)
  if (field === 'status') return label(`history.statuses.${snapshot.status}`)
  return snapshot[field]
}

const styleLabels = {
  legacy: ['旧版卡片尚未补充逐条例证和原创示例。', 'This older card has yet to receive evidence and original examples.', 'К этой старой карточке пока не добавлены доказательства и оригинальные примеры.'],
  evidence: ['原文依据', 'Source evidence', 'Исходные доказательства'],
  examples: ['原创对照示例', 'Original contrastive examples', 'Оригинальные примеры для сравнения'],
  good: ['正例', 'Good example', 'Удачный пример'],
  bad: ['反例', 'Counterexample', 'Контрпример'],
  why: ['为什么', 'Why', 'Почему'],
  effect: ['预期作用', 'Expected effect', 'Ожидаемый эффект'],
  scenes: ['适用情境', 'Applicable scenes', 'Подходящие сцены'],
  single: ['单例待验证', 'One example, pending validation', 'Один пример, нужна проверка'],
  corroborated: ['有多处例证', 'Multiple supporting examples', 'Несколько подтверждающих примеров'],
  preference: ['显式文风偏好', 'Explicit style preference', 'Явное предпочтение стиля'],
  supports: ['支持', 'Supports', 'Подтверждение'],
  exception: ['例外', 'Exception', 'Исключение'],
  conflict: ['冲突', 'Conflicts', 'Противоречие'],
  historyChanged: ['文风例证或适用情境已更新。', 'Style evidence or applicability changed.', 'Изменились примеры или область применения.'],
} as const

export function AuthorStyleDetails({ style, legacy = false, compared = false }: {
  style: AuthorMemoryEntry['style']; legacy?: boolean; compared?: boolean
}) {
  const { i18n } = useTranslation()
  const lang = i18n.language.startsWith('zh') ? 0 : i18n.language.startsWith('ru') ? 2 : 1
  const label = (key: keyof typeof styleLabels) => styleLabels[key][lang]

  if (!style) return legacy ? <p className="author-style-legacy">{label('legacy')}</p> : null
  return <div className="author-style-details">
    {compared && <p className="author-style-legacy">{label('historyChanged')}</p>}
    <p className="author-style-verification">{label(style.verification)}</p>
    <dl>
      {style.expectedEffect && <div><dt>{label('effect')}</dt><dd>{style.expectedEffect}</dd></div>}
      {style.sceneTags.length > 0 && <div><dt>{label('scenes')}</dt><dd>{style.sceneTags.join(' · ')}</dd></div>}
    </dl>
    {style.evidence.length > 0 && <section>
      <h4>{label('evidence')}</h4>
      <ul>
        {style.evidence.map(item => <li key={`${item.locator}:${item.relation}:${item.observation}`}>
          <strong>{label(item.relation)}</strong><code>{item.locator}</code>
          <p>{item.observation}</p>
        </li>)}
      </ul>
    </section>}
    {style.examplePairs.length > 0 && <section>
      <h4>{label('examples')}</h4>
      <ul>
        {style.examplePairs.map(pair => <li key={`${pair.context}:${pair.good}`}>
          <p>{pair.context}</p>
          <dl>
            <div><dt>{label('good')}</dt><dd>{pair.good}</dd></div>
            <div><dt>{label('bad')}</dt><dd>{pair.bad}</dd></div>
            <div><dt>{label('why')}</dt><dd>{pair.why}</dd></div>
          </dl>
        </li>)}
      </ul>
    </section>}
  </div>
}

function HistoryDetails({ snapshot, previous, label }: { snapshot: Snapshot; previous?: Snapshot | null; label: Label }) {
  const differences = previous ? fields.filter(({ key }) => previous[key] !== snapshot[key]) : []
  const changedStyle = previous && JSON.stringify(previous.style) !== JSON.stringify(snapshot.style)
  return <>
    <details>
      <summary>{label('history.snapshot')}</summary>
      <dl>
        {fields.map(({ key, label: fieldLabel }) => {
          const value = fieldText(snapshot, key, label)
          if (!value) return null
          return <div key={key}><dt>{label(fieldLabel)}</dt><dd>{value}</dd></div>
        })}
      </dl>
      <AuthorStyleDetails style={snapshot.style} legacy={Boolean(snapshot.sourceRef?.startsWith('sha256:'))} />
    </details>
    {previous && (differences.length > 0 || changedStyle) && <details>
      <summary>{label('history.changes')}</summary>
      {differences.map(({ key, label: fieldLabel }) => <div key={key} className="mt-2">
        <div className="font-medium">{label(fieldLabel)}</div>
        <dl>
          <div><dt>{label('history.previous')}</dt><dd>{fieldText(previous, key, label) ?? '—'}</dd></div>
          <div><dt>{label('history.current')}</dt><dd>{fieldText(snapshot, key, label) ?? '—'}</dd></div>
        </dl>
      </div>)}
      {changedStyle && <AuthorStyleDetails style={snapshot.style} legacy compared />}
    </details>}
  </>
}

function HistoryList({ memoryId, revision, loadPage, restore, label }: Props) {
  const [history, setHistory] = useState<AuthorMemoryHistoryPage | null>(null)
  const [request, setRequest] = useState<{ beforeRevision?: number }>({})
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState('')

  useEffect(() => {
    let active = true
    void loadPage({ id: memoryId, ...request }).then(result => {
      if (!active) return
      setHistory(previous => previous && request.beforeRevision !== undefined
        ? { items: [...previous.items, ...result.items], nextBeforeRevision: result.nextBeforeRevision }
        : result)
      setLoading(false)
    }, () => {
      if (!active) return
      setFailed(true)
      setLoading(false)
    })
    return () => { active = false }
  }, [memoryId, loadPage, request])

  const fetchPage = (beforeRevision?: number) => {
    setFailed(false)
    setLoading(true)
    setRequest({ beforeRevision })
  }

  async function restoreFrom(fromRevision: number) {
    if (!restore || restoring) return
    setRestoring(true)
    setRestoreError('')
    try {
      if (await confirm(label('history.restoreConfirm'), { confirmText: label('history.restore'), cancelText: label('cancel') })) {
        await restore({ id: memoryId, expectedRevision: revision, fromRevision })
      }
    } catch (error) {
      setRestoreError(error instanceof Error && error.message.includes('AUTHOR_MEMORY_REVISION_CONFLICT')
        ? 'conflict' : 'history.restoreFailed')
    } finally {
      setRestoring(false)
    }
  }

  return <div className="mt-2 grid gap-2">
    {failed && <div className="author-memory-actions">
      <p role="alert">{label('history.loadFailed')}</p>
      <button className="author-small-button" type="button" onClick={() => fetchPage(request.beforeRevision)}>{label('refresh')}</button>
    </div>}
    {history?.items.length === 0 && <p>{label('history.empty')}</p>}
    {restoreError && <p role="alert">{label(restoreError)}</p>}
    {!!history?.items.length && <ol className="grid gap-1">
      {history.items.map((item, index) => <li className="author-memory-entry" key={item.revision}>
        <div className="author-memory-actions">
          <strong>v{item.revision} · {label(`history.actions.${item.action}`)}</strong>
          <time dateTime={new Date(item.at).toISOString()}>{new Date(item.at).toLocaleString()}</time>
        </div>
        {item.restoredFromRevision != null && <small>{label('history.restoredFrom')} v{item.restoredFromRevision}</small>}
        {item.reason && <p className="author-memory-text">{item.reason}</p>}
        {item.snapshot
          ? <HistoryDetails snapshot={item.snapshot} previous={history.items[index + 1]?.snapshot} label={label} />
          : <small>{label('history.unavailable')}</small>}
        {restore && item.snapshot && item.revision < revision && <div className="mt-1">
          <button type="button" className="author-small-button" disabled={restoring}
            onClick={() => void restoreFrom(item.revision)}>{label('history.restore')}</button>
        </div>}
      </li>)}
    </ol>}
    {loading && <p role="status">{label('history.loading')}</p>}
    {history?.nextBeforeRevision != null && !failed && <div>
      <button type="button" className="author-small-button" disabled={loading}
        onClick={() => fetchPage(history.nextBeforeRevision ?? undefined)}>{label('history.loadMore')}</button>
    </div>}
  </div>
}

export default function AuthorMemoryHistory(props: Props) {
  const [open, setOpen] = useState(false)
  return <details className="mt-2" onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open)
  }}>
    <summary>{props.label('history.title')}</summary>
    {open && <HistoryList key={`${props.memoryId}:${props.revision}`} {...props} />}
  </details>
}
