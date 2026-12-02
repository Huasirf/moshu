import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { LegacyArchiveEntry, LegacyArchiveKind, LegacyImportPreview } from '../../shared/author-legacy-import'
import { ipc } from '../../services/ipc-client'
import { Button } from '../ui/Button'
import './author-legacy-import.css'

const labels = {
  title: ['大肥鱼旧档案', 'dsh-fish archives', 'Архивы dsh-fish'],
  scope: ['从旧版数据目录预览日记、日报与文字作品。导入后可在这里回看原文和作品版本。', 'Preview diaries, daily reports and written works from a dsh-fish data folder. Imported text and work revisions appear here.', 'Просмотрите дневники, отчёты и тексты из папки dsh-fish. Импортированные записи и версии появятся здесь.'],
  choose: ['选择旧数据目录', 'Choose a data folder', 'Выбрать папку данных'],
  preview: ['导入预览', 'Import preview', 'Предпросмотр импорта'],
  diary: ['日记', 'Diary', 'Дневник'],
  report: ['日报', 'Report', 'Отчёт'],
  work: ['作品', 'Work', 'Произведение'],
  hidden: ['旧版或墨枢的日记可见性未开启。可继续导入日报和作品。', 'Diaries are hidden in dsh-fish or MoShu. Reports and works are still available.', 'Дневники скрыты в dsh-fish или MoShu. Отчёты и произведения доступны.'],
  empty: ['这个目录没有可导入的文字档案。', 'No importable text records were found.', 'Подходящих текстовых записей нет.'],
  limited: ['目录较大，本次预览已达到容量上限。', 'The preview reached its size limit.', 'Достигнут предел размера предпросмотра.'],
  skipped: ['跳过的文件', 'Files skipped', 'Пропущено файлов'],
  duplicate: ['已导入', 'Already imported', 'Уже импортировано'],
  pickAll: ['选中可导入条目', 'Select available records', 'Выбрать доступные записи'],
  commit: ['导入所选', 'Import selected', 'Импортировать выбранное'],
  count: ['已导入条目', 'Records imported', 'Импортировано записей'],
  cancel: ['取消预览', 'Cancel preview', 'Закрыть предпросмотр'],
  local: ['已导入档案', 'Imported archive', 'Импортированный архив'],
  all: ['全部档案', 'All records', 'Все записи'],
  nothing: ['还没有导入的档案。', 'No records have been imported.', 'Архив пока пуст.'],
  working: ['正在读取…', 'Working…', 'Чтение…'],
  previous: ['上一页', 'Previous', 'Назад'],
  next: ['下一页', 'Next', 'Далее'],
  close: ['关闭详情', 'Close details', 'Закрыть'],
  error: ['暂时无法读取档案。请重新选择目录或重试。', 'Could not read the archive. Choose the folder again or retry.', 'Не удалось прочитать архив. Выберите папку повторно.'],
  changed: ['旧目录中的文件已变化。请重新预览后导入。', 'The source files changed. Preview again before importing.', 'Исходные файлы изменились. Повторите предпросмотр.'],
  expired: ['预览已过期。请重新选择目录。', 'The preview expired. Choose the folder again.', 'Срок предпросмотра истёк. Выберите папку снова.'],
} as const

const kinds = ['diary', 'report', 'work'] as const

export default function AuthorLegacyImportPanel() {
  const { i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const index = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label = (entry: keyof typeof labels) => labels[entry][index]
  const [preview, setPreview] = useState<LegacyImportPreview | null>()
  const [keys, setKeys] = useState<string[]>([])
  const [result, setResult] = useState<{ imported: number; alreadyImported: number }>()
  const [error, setError] = useState<'hidden' | 'expired' | 'changed' | 'error'>()
  const [loading, setLoading] = useState(false)
  const [group, setGroup] = useState<LegacyArchiveKind>()
  const [page, setPage] = useState(1)
  const [listing, setListing] = useState<{ entries: LegacyArchiveEntry[]; hasMore: boolean }>()
  const [detail, setDetail] = useState<LegacyArchiveEntry & { body: string }>()

  useEffect(() => {
    let alive = true
    ipc.invoke('author-legacy:list', { kind: group, page }).then(value => {
      if (alive) setListing(value)
    }).catch(() => { if (alive) setError('error') })
    return () => { alive = false }
  }, [group, page, result])

  const choose = async () => {
    setLoading(true)
    setError(undefined)
    try {
      const next = await ipc.invoke('author-legacy:choose')
      if (next) {
        setPreview(next)
        setKeys([])
        setResult(undefined)
      }
    } catch { setError('error') } finally { setLoading(false) }
  }

  const commit = async () => {
    if (!preview || !keys.length) return
    setLoading(true)
    setError(undefined)
    try {
      const receipt = await ipc.invoke('author-legacy:commit', { token: preview.token, keys })
      setResult(receipt)
      setPage(1)
      setPreview(null)
    } catch (failure) {
      const code = String(failure)
      setError(code.includes('DIARY_HIDDEN') ? 'hidden' : code.includes('PREVIEW_EXPIRED') ? 'expired'
        : code.includes('SOURCE_CHANGED') ? 'changed' : 'error')
    } finally { setLoading(false) }
  }

  const view = async (entry: LegacyArchiveEntry) => {
    setLoading(true)
    setError(undefined)
    setDetail(undefined)
    try {
      const next = await ipc.invoke('author-legacy:detail', entry.id)
      if (next) setDetail(next)
      else setError(entry.kind === 'diary' ? 'hidden' : 'error')
    } catch { setError('error') } finally { setLoading(false) }
  }

  return <section className="author-life-card author-legacy-import">
    <header>
      <h3>{label('title')}</h3>
      <p className="author-life-meta">{label('scope')}</p>
    </header>
    <div className="author-life-actions">
      <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => { void choose() }}>
        <FolderOpen size={15} /> {label('choose')}
      </Button>
      {loading && <p className="author-life-meta" role="status">{label('working')}</p>}
    </div>
    {error && <p className="author-life-error" role="alert">{label(error)}</p>}
    {result && <p className="author-life-meta" role="status">{label('count')} {result.imported} · {label('duplicate')} {result.alreadyImported}</p>}
    {preview && <section className="author-legacy-section">
      <h4>{label('preview')}</h4>
      {!preview.diaryVisible && <p className="author-life-meta">{label('hidden')}</p>}
      {preview.limited && <p className="author-life-meta">{label('limited')}</p>}
      {preview.skipped > 0 && <p className="author-life-meta">{label('skipped')} {preview.skipped}</p>}
      {!preview.files.length && <p className="author-life-meta">{label('empty')}</p>}
      {!!preview.files.length && <div className="author-life-actions">
        <Button type="button" variant="outline" size="sm" disabled={loading || preview.files.every(file => file.alreadyImported)}
          onClick={() => setKeys(preview.files.filter(file => !file.alreadyImported).map(file => file.key))}>{label('pickAll')}</Button>
        <Button type="button" size="sm" disabled={loading || !keys.length} onClick={() => { void commit() }}>{label('commit')} ({keys.length})</Button>
        <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => setPreview(null)}>{label('cancel')}</Button>
      </div>}
      <ul className="author-legacy-files">
        {preview.files.map(file => <li key={file.key}>
          <label>
            <input type="checkbox" checked={keys.includes(file.key)} disabled={file.alreadyImported || loading}
              onChange={event => setKeys(prior => event.target.checked ? [...prior, file.key] : prior.filter(key => key !== file.key))} />
            <span>{file.title}</span> <small>{label(file.kind)}{file.alreadyImported ? ' · ' + label('duplicate') : ''}</small>
          </label>
        </li>)}
      </ul>
    </section>}
    <section className="author-legacy-section">
      <h4>{label('local')}</h4>
      <div className="author-life-actions">
        <Button type="button" size="sm" variant={group ? 'ghost' : 'outline'} aria-pressed={!group}
          onClick={() => { setGroup(undefined); setPage(1); setDetail(undefined) }}>{label('all')}</Button>
        {kinds.map(kind => <Button type="button" key={kind} size="sm" variant={group === kind ? 'outline' : 'ghost'} aria-pressed={group === kind}
          onClick={() => { setGroup(kind); setPage(1); setDetail(undefined) }}>{label(kind)}</Button>)}
      </div>
      {detail && <article className="author-legacy-detail">
        <header className="author-life-heading">
          <strong>{detail.title}</strong>
          <Button type="button" variant="ghost" size="sm" onClick={() => setDetail(undefined)}>{label('close')}</Button>
        </header>
        <small>{detail.key}</small>
        <pre>{detail.body}</pre>
      </article>}
      {listing && !listing.entries.length && <p className="author-life-meta">{label('nothing')}</p>}
      <ul className="author-legacy-files">
        {listing?.entries.map(entry => <li key={entry.id}>
          <button type="button" disabled={loading} onClick={() => { void view(entry) }}>
            <span>{entry.title}</span> <small>{label(entry.kind)} · {new Date(entry.importedAt).toLocaleDateString(locale)}</small>
          </button>
        </li>)}
      </ul>
      {(page > 1 || listing?.hasMore) && <div className="author-life-actions">
        <Button type="button" size="sm" variant="outline" disabled={page === 1} onClick={() => setPage(value => value - 1)}>{label('previous')}</Button>
        <Button type="button" size="sm" variant="outline" disabled={!listing?.hasMore} onClick={() => setPage(value => value + 1)}>{label('next')}</Button>
      </div>}
    </section>
  </section>
}
