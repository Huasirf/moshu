import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, Clipboard, ExternalLink, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { AuthorVisit, AuthorVisitQuery } from '../../shared/author-life'
import type { ResearchModelInput } from '../../shared/author-research'
import { Button } from '../ui/Button'
import type { OpenAuthorReading } from './AuthorLifePages'
import './author-life.css'

const labels = {
  heading: ['访问记录', 'Visits', 'Посещения'],
  all: ['全部来源', 'All sources', 'Все источники'],
  web: ['网页', 'Web', 'Веб'],
  bilibili: ['B 站', 'Bilibili', 'Bilibili'],
  reading: ['读书', 'Books', 'Книги'],
  sources: ['来源类型', 'Source type', 'Тип источника'],
  query: ['搜索活动标题或链接', 'Search activity title or URL', 'Искать название занятия или ссылку'],
  refresh: ['刷新', 'Refresh', 'Обновить'],
  loading: ['正在读取访问记录…', 'Loading visits…', 'Загрузка посещений…'],
  failure: ['访问记录暂时无法显示。', 'Visits could not be loaded.', 'Не удалось загрузить посещения.'],
  noVisits: ['还没有访问记录。可以从住所叫醒她，或为她安排一次学习。', 'No visits yet. Wake her from home or schedule a learning activity.', 'Посещений пока нет. Разбудите её или запланируйте занятие.'],
  noMatches: ['没有符合这组筛选条件的访问。', 'No visits match these filters.', 'Нет посещений по этим условиям.'],
  older: ['加载更早访问', 'Load older visits', 'Предыдущие посещения'],
  input: ['取得的内容', 'Retrieved content', 'Получено'],
  at: ['访问时间', 'Visit time', 'Время посещения'],
  open: ['打开原链接', 'Open original link', 'Открыть исходную ссылку'],
  copy: ['复制链接', 'Copy link', 'Копировать ссылку'],
  copied: ['链接已复制。', 'Link copied.', 'Ссылка скопирована.'],
  copyError: ['未能复制，可以选中地址手动复制。', 'Could not copy. Select the address to copy it manually.', 'Не удалось скопировать. Выделите адрес вручную.'],
  ok: ['已取到资料', 'Content retrieved', 'Материал получен'],
  partial: ['部分取到', 'Partially retrieved', 'Частично получено'],
  failed: ['读取失败', 'Read failed', 'Ошибка чтения'],
  unconfirmed: ['已尝试访问，结果无回执', 'Visit attempted, result unconfirmed', 'Попытка посещения, результат не подтверждён'],
  subtitle: ['字幕', 'Subtitles', 'Субтитры'],
  subtitleCount: ['条字幕', 'subtitle cues', 'фрагментов субтитров'],
  fetched: ['取回', 'Fetched', 'Получено'],
  chosen: ['选取', 'Selected', 'Выбрано'],
  danmaku: ['公开弹幕', 'Public danmaku', 'Публичное данмаку'],
  danmakuCount: ['条弹幕', 'danmaku comments', 'комментариев данмаку'],
  danmakuEmpty: ['未取得可用弹幕', 'No usable comments', 'Нет доступных комментариев'],
  danmakuFailed: ['弹幕读取失败', 'Danmaku unavailable', 'Данмаку недоступно'],
  hotComments: ['公开视频热评', 'Public video top comments', 'Популярные комментарии к видео'],
  commentCount: ['条评论', 'comments', 'комментариев'],
  commentsEmpty: ['未取得可用热评', 'No usable top comments', 'Нет доступных комментариев'],
  commentsFailed: ['热评读取失败', 'Top comments unavailable', 'Комментарии недоступны'],
  frame: ['画面采样', 'Frame sample', 'Выборка кадров'],
  audio: ['音频转写', 'Audio transcript', 'Транскрипция аудио'],
  frameDescription: ['画面描述', 'Frame description', 'Описание кадра'],
  mediaUnavailable: ['未能采集', 'Capture unavailable', 'Выборка недоступна'],
  mediaCaptured: ['已采集，尚未投递模型', 'Captured with no model dispatch', 'Выборка сделана, модели не отправлено'],
  noSummaryDelivery: ['这次访问没有学习摘要投递回执。', 'No learning summary delivery receipt.', 'Нет квитанции для итоговой сводки.'],
  discovery: ['发现方式', 'Discovered via', 'Способ обнаружения'],
  home: ['B 站首页', 'Bilibili home feed', 'Главная Bilibili'],
  search: ['搜索', 'Search', 'Поиск'],
  related: ['相关视频', 'Related videos', 'Связанные видео'],
  page: ['网页链接', 'Link on a page', 'Ссылка на странице'],
  provided: ['用户提供', 'Provided link', 'Предоставленная ссылка'],
  videoLevel: ['整条视频', 'Video-wide', 'Для всего видео'],
  videoPart: ['分 P', 'Part', 'Часть'],
  location: ['定位', 'Location', 'Место'],
  delivered: ['模型收到的材料', 'Content sent to the model', 'Передано модели'],
  noDelivery: ['这次访问没有模型投递回执。', 'There is no model delivery receipt for this visit.', 'Нет квитанции о передаче модели.'],
  waitingModel: ['已发送，暂无返回回执。', 'Sent. No response recorded.', 'Отправлено, ответ не получен.'],
  excerpts: ['查看投递选段', 'View delivered excerpts', 'Посмотреть переданные фрагменты'],
  returned: ['已返回', 'Response received', 'Ответ получен'],
  sent: ['发送时间', 'Sent at', 'Отправлено'],
  fragments: ['个片段', 'fragments', 'фрагментов'],
  notes: ['她留下的内容', 'What she kept', 'Что она сохранила'],
  noNotes: ['没有可显示的笔记。', 'There are no notes to show.', 'Нет доступных заметок.'],
  readingOpen: ['打开读书记录', 'Open reading record', 'Открыть запись о чтении'],
  openMemory: ['查看记忆或参考', 'View memory or reference', 'Открыть память или источник'],
  activityFallback: ['这个活动没有单独的访问回执。', 'This activity has no individual visit receipt.', 'Для занятия нет отдельной квитанции о посещении.'],
  openTask: ['查看活动任务', 'View activity task', 'Открыть задачу'],
} as const

const inputLabels: Record<ResearchModelInput['kind'], keyof typeof labels> = {
  web: 'web',
  bilibili_subtitle: 'subtitle',
  bilibili_danmaku: 'danmaku',
  bilibili_hot_comment: 'hotComments',
  bilibili_frame: 'frameDescription',
  bilibili_audio: 'audio',
}

interface Props {
  initialActivityId?: string
  initialSequence?: number
  openReading: OpenAuthorReading
  openMemories?: (id: string) => void
  openTask?: (id: string) => void
}

function visitKey(visit: AuthorVisit) {
  return `${visit.activityId}:${visit.seq}`
}

function safeUrl(value: string | undefined) {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch { return null }
}

function videoEvidenceUrl(value: string | undefined, anchor: { at?: number; replyId?: string }) {
  const publicUrl = safeUrl(value)
  if (!publicUrl) return null
  const url = new URL(publicUrl)
  if (url.hostname !== 'www.bilibili.com' || !/^\/video\/BV[a-zA-Z0-9]{10}\/$/.test(url.pathname)) return null
  if (anchor.at !== undefined && Number.isFinite(anchor.at) && anchor.at >= 0) url.searchParams.set('t', String(Math.floor(anchor.at / 1000)))
  if (anchor.replyId && /^[1-9]\d{0,19}$/.test(anchor.replyId)) url.hash = 'reply' + anchor.replyId
  return url.href
}

function clock(value: number) {
  const seconds = Math.floor(value / 1000)
  const pair = (number: number) => String(number).padStart(2, '0')
  return seconds >= 3600
    ? `${Math.floor(seconds / 3600)}:${pair(Math.floor(seconds / 60) % 60)}:${pair(seconds % 60)}`
    : `${pair(Math.floor(seconds / 60))}:${pair(seconds % 60)}`
}

function markTime(at: number, display: (at: number) => string) {
  return <time dateTime={new Date(at).toISOString()}>{display(at)}</time>
}

const size = 15
const loadVisits = (query: AuthorVisitQuery) => ipc.invoke('author-core:visit-page', { limit: size, ...query })

export default function AuthorLifeVisits({ initialActivityId, initialSequence, openReading, openTask, openMemories }: Props) {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label = (key: keyof typeof labels) => t(`writingWorkspace.authorVisits.${key}`, { defaultValue: labels[key][language] })
  const display = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at)
  const [kind, setKind] = useState('all' as NonNullable<AuthorVisitQuery['kind']> | 'all')
  const [text, setText] = useState('')
  const [search, setSearch] = useState('')
  const [exact, setExact] = useState(Boolean(initialActivityId))
  const [selected, setSelected] = useState<string>()
  const [page, setPage] = useState<Awaited<ReturnType<typeof loadVisits>>>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [notice, setNotice] = useState('')
  const epoch = useRef(0)
  const olderLock = useRef(false)
  const invalidate = useCallback(() => { epoch.current++ }, [])
  const request = useCallback((before?: AuthorVisitQuery['before']) => loadVisits({
    before,
    kind: kind === 'all' ? undefined : kind,
    text: search || undefined,
    activityId: exact ? initialActivityId : undefined,
  }), [kind, search, exact, initialActivityId])

  const reload = useCallback(async () => {
    const key = ++epoch.current
    setLoading(true)
    setError(false)
    try {
      const next = await request()
      if (key !== epoch.current) return
      setPage(next)
    } catch { if (key === epoch.current) setError(true) }
    finally { if (key === epoch.current) setLoading(false) }
  }, [request])

  useEffect(() => {
    const timer = setTimeout(() => { setSearch(text.trim()) }, 260)
    return () => clearTimeout(timer)
  }, [text])

  useEffect(() => {
    setExact(Boolean(initialActivityId))
    setSelected(initialActivityId && initialSequence !== undefined ? `${initialActivityId}:${initialSequence}` : undefined)
    setText('')
    setSearch('')
    setKind('all')
  }, [initialActivityId, initialSequence])

  useEffect(() => {
    void reload()
    return invalidate
  }, [reload, invalidate])

  async function older() {
    if (!page?.nextBefore || loading || olderLock.current) return
    const key = epoch.current
    olderLock.current = true
    setLoading(true)
    try {
      const next = await request(page.nextBefore)
      if (key !== epoch.current) return
      setPage({ items: [...new Map([...page.items, ...next.items].map(item => [visitKey(item), item])).values()], nextBefore: next.nextBefore })
      setError(false)
    } catch { if (key === epoch.current) setError(true) }
    finally {
      olderLock.current = false
      if (key === epoch.current) setLoading(false)
    }
  }

  async function copy(url: string) {
    setNotice('')
    try {
      await navigator.clipboard.writeText(url)
      setNotice(label('copied'))
    } catch { setNotice(label('copyError')) }
  }

  const items = page?.items ?? []
  const current = items.find(visit => visitKey(visit) === selected) ?? items[0]
  const url = safeUrl(current?.url)
  return <section className="author-life author-life-visits" aria-label={label('heading')}>
    <div className="author-life-heading">
      <h3>{label('heading')}</h3>
      <div className="author-life-actions">
        {exact && <Button type="button" size="sm" variant="outline" onClick={() => setExact(false)}>{label('all')}</Button>}
        <Button type="button" size="sm" variant="ghost" disabled={loading} onClick={() => { void reload() }}>
          <RefreshCw size={14} aria-hidden="true" />{label('refresh')}
        </Button>
      </div>
    </div>
    {!exact && <div className="author-life-actions author-life-visit-filters">
      <label className="author-life-field"><span>{label('sources')}</span>
        <select value={kind} onChange={event => setKind(event.currentTarget.value as typeof kind)}>
          {(['all', 'web', 'bilibili', 'reading'] as const).map(value => <option key={value} value={value}>{label(value)}</option>)}
        </select>
      </label>
      <label className="author-life-field"><span>{label('query')}</span>
        <input type="search" value={text} maxLength={120} onChange={event => setText(event.currentTarget.value)} />
      </label>
    </div>}
    {error && <p className="author-life-error" role="alert">{label('failure')}</p>}
    {!page && !error && <p role="status">{label('loading')}</p>}
    {page && !loading && !items.length && <div className="author-life-card">
      <p>{label(exact ? 'activityFallback' : kind !== 'all' || search ? 'noMatches' : 'noVisits')}</p>
      {exact && initialActivityId && openTask && <Button type="button" size="sm" variant="outline"
        onClick={() => openTask(initialActivityId)}>{label('openTask')}</Button>}
    </div>}
    {items.length > 0 && <div className="author-life-columns author-life-reader" aria-busy={loading}>
      <div className="author-life-card">
        <ul className="author-life-list">
          {items.map(visit => <li key={visitKey(visit)}>
            <button type="button" className="author-life-list-button" aria-current={visit === current}
              onClick={() => { setNotice(''); setSelected(visitKey(visit)) }}>
              <strong>{visit.title}</strong>
              <small>{markTime(visit.at, display)} · {label(visit.kind)} · {label(visit.coverage ?? 'unconfirmed')}</small>
              {visit.url && <small className="author-life-url">{visit.url}</small>}
              {visit.notes[0] && <span className="author-life-preview">{visit.notes[0].text}</span>}
            </button>
          </li>)}
        </ul>
        {page?.nextBefore && <Button type="button" size="sm" variant="outline" disabled={loading}
          onClick={() => { void older() }}>{label('older')}</Button>}
      </div>
      {current && <article className="author-life-card author-life-visit-detail" aria-live="polite">
        <h3>{current.title}</h3>
        <p className="author-life-meta">{label('at')} {markTime(current.at, display)} · {label(current.kind)}</p>
        {current.discovery?.origin && <p className="author-life-meta">
          {label('discovery')} · {label(current.discovery.origin)}
          {safeUrl(current.discovery.fromUrl) && <> · <a href={safeUrl(current.discovery.fromUrl)!}
            target="_blank" rel="noopener noreferrer">{current.discovery.fromUrl}</a></>}
        </p>}
        {url && <>
          <a className="author-life-url" href={url} target="_blank" rel="noopener noreferrer">{url}</a>
          <div className="author-life-actions">
            <Button asChild size="sm" variant="outline"><a href={url} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} aria-hidden="true" />{label('open')}</a></Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { void copy(url) }}>
              <Clipboard size={14} aria-hidden="true" />{label('copy')}
            </Button>
          </div>
        </>}
        {notice && <p className="author-life-meta" role="status">{notice}</p>}
        <section>
          <h4>{label('input')}</h4>
          <p>{label(current.coverage ?? 'unconfirmed')}</p>
          {current.subtitle && <p>{label('subtitle')} · {label('videoPart')} {current.subtitle.part} · {label('chosen')} {current.subtitle.cueCount} {label('subtitleCount')}
            {current.subtitle.fetchedCueCount !== undefined && ` · ${label('fetched')} ${current.subtitle.fetchedCueCount} ${label('subtitleCount')}`}
            {current.subtitle.language && ` · ${current.subtitle.language}`}
            {current.subtitle.startMs !== undefined && current.subtitle.endMs !== undefined &&
              ` · ${clock(current.subtitle.startMs)}–${clock(current.subtitle.endMs)}`}
            {current.subtitle.startMs !== undefined && videoEvidenceUrl(current.url, { at: current.subtitle.startMs }) &&
              <> · <a href={videoEvidenceUrl(current.url, { at: current.subtitle.startMs })!}
                target="_blank" rel="noopener noreferrer">{label('location')}</a></>}
            {current.subtitle.code && <small className="author-life-meta"> · {current.subtitle.code}</small>}
          </p>}
          {current.danmaku && <p>{label('danmaku')} · {label('videoPart')} {current.danmaku.part}
            {current.danmaku.status === 'partial'
              ? ` · ${label('fetched')} ${current.danmaku.fetchedCount} ${label('danmakuCount')} · ${label('chosen')} ${current.danmaku.retainedCount} ${label('danmakuCount')}`
              : ` · ${label(current.danmaku.status === 'empty' ? 'danmakuEmpty' : 'danmakuFailed')}`}
            {current.danmaku.startMs !== undefined && current.danmaku.endMs !== undefined &&
              ` · ${clock(current.danmaku.startMs)}–${clock(current.danmaku.endMs)}`}
            {current.danmaku.code && <small className="author-life-meta"> · {current.danmaku.code}</small>}
          </p>}
          {current.hotComments && <p>{label('hotComments')} · {label('videoLevel')}
            {current.hotComments.status === 'partial'
              ? ` · ${label('fetched')} ${current.hotComments.fetchedCount} ${label('commentCount')} · ${label('chosen')} ${current.hotComments.retainedCount} ${label('commentCount')}`
              : ` · ${label(current.hotComments.status === 'empty' ? 'commentsEmpty' : 'commentsFailed')}`}
            {current.hotComments.code && <small className="author-life-meta"> · {current.hotComments.code}</small>}
            {current.hotComments.nestedCode && <small className="author-life-meta"> · {current.hotComments.nestedCode}</small>}
          </p>}
          {current.hotComments?.comments?.length ? <ul>{current.hotComments.comments.map(comment => {
            const link = videoEvidenceUrl(current.url, { replyId: comment.replyId })
            return <li key={comment.replyId}>{link
              ? <a href={link} target="_blank" rel="noopener noreferrer">{comment.locator}</a> : comment.locator}</li>
          })}</ul> : null}
          {current.media?.map(sample => <div key={sample.kind}>
            <p>{label(sample.kind)} · {label('videoPart')} {sample.part}{sample.cid && ` · CID ${sample.cid}`}
              {sample.startMs !== undefined && ` · ${sample.startMs}${sample.endMs === undefined ? '' : `–${sample.endMs}`} ms`}
              {' · '}{label(sample.status === 'unavailable' ? 'mediaUnavailable' : sample.status === 'captured' ? 'mediaCaptured' :
                sample.status === 'dispatched' ? 'waitingModel' : 'returned')}
              {sample.code && <small> · {sample.code}</small>}
            </p>
            {sample.dispatchedAt !== undefined && <p className="author-life-meta">{sample.model && `${sample.model} · `}
              {label('sent')} {markTime(sample.dispatchedAt, display)}
              {sample.returnedAt !== undefined && <> · {label('returned')} {markTime(sample.returnedAt, display)}</>}
            </p>}
          </div>)}
          {current.locator && <p>{label('location')} {current.locator}</p>}
          {current.locators.length > 0 && <ul>{current.locators.map((locator, index) => <li key={`${locator}:${index}`}>{locator}</li>)}</ul>}
          {current.sourceId && <Button type="button" size="sm" variant="outline"
            onClick={() => { if (current.sourceId) openReading(current.sourceId, current.notes[0]?.id) }}>
            <BookOpen size={14} aria-hidden="true" />{label('readingOpen')}
          </Button>}
        </section>
        <section>
          <h4>{label('delivered')}</h4>
          {current.model ? <>
            <p>{current.model.name && `${current.model.name} · `}{current.model.fragmentCount} {label('fragments')}</p>
            <p className="author-life-meta">{label('sent')} {markTime(current.model.requestedAt, display)} · {current.model.returnedAt === undefined
              ? label('waitingModel') : <>{label('returned')} {markTime(current.model.returnedAt, display)}</>}</p>
            {current.model.inputs?.length ? <ul>{current.model.inputs.map(input => <li key={input.kind}>
              {label(inputLabels[input.kind])} · {input.fragmentCount} {label('fragments')}
              {input.locators.length > 0 && <ul>{input.locators.map((locator, index) => <li key={`${locator}:${index}`}>{locator}</li>)}</ul>}
              {input.excerpts?.length ? <details className="author-life-excerpts">
                <summary>{label('excerpts')}</summary>
                {input.excerpts.map((excerpt, index) => <blockquote key={`${excerpt.locator}:${index}`}>
                  <small className="author-life-meta">{excerpt.locator}</small>
                  <p className="author-life-entry-text">{excerpt.text}</p>
                </blockquote>)}
              </details> : null}
            </li>)}</ul> : current.model.locators.length > 0 && <ul>
              {current.model.locators.map((locator, index) => <li key={`${locator}:${index}`}>{locator}</li>)}
            </ul>}
          </> : <p className="author-life-meta">{label(current.media?.some(sample => sample.dispatchedAt) ? 'noSummaryDelivery' : 'noDelivery')}</p>}
        </section>
        <section>
          <h4>{label('notes')}</h4>
          {current.notes.length > 0 ? <ul className="author-life-list">
            {current.notes.map(note => <li key={note.id} className="author-life-note">
              <strong>{note.title}</strong><p className="author-life-entry-text">{note.text}</p>
              {note.locator && <small className="author-life-meta">{note.locator}</small>}
              {openMemories && !current.sourceId && <Button type="button" size="sm" variant="ghost"
                onClick={() => openMemories(note.id)}>{label('openMemory')}</Button>}
            </li>)}
          </ul> : <p className="author-life-meta">{label('noNotes')}</p>}
        </section>
        {openTask && <Button type="button" size="sm" variant="outline" onClick={() => openTask(current.activityId)}>{label('openTask')}</Button>}
      </article>}
    </div>}
  </section>
}
