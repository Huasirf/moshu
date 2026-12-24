import { useEffect, useRef, useState } from 'react'
import { Activity, BookOpen, ExternalLink, Eye, RefreshCw, Search, Shield, Video } from 'lucide-react'
import {
  AUTHOR_AUTONOMY_QUOTA_MAX, type AuthorActivityDetail, type AuthorActivityEvent, type AuthorActivityKind,
  type AuthorActivityPage, type AuthorActivityQuery, type AuthorAutonomyPatch, type AuthorAutonomyState,
} from '../../shared/author-research'
import { useTranslation } from 'react-i18next'
import { Button } from '../ui/Button'
import './author-runtime.css'
import './author-learning-timeline.css'

const kindValues: Array<AuthorActivityKind | 'all'> = ['all', 'reading', 'web', 'bilibili', 'reflection', 'mail', 'writing']
const kindLabels = {
  all: ['全部活动', 'All activity', 'Вся активность'],
  reading: ['阅读', 'Reading', 'Чтение'],
  web: ['网页', 'Web', 'Интернет'],
  bilibili: ['B 站', 'Bilibili', 'Bilibili'],
  reflection: ['整理阅历', 'Reflection', 'Анализ опыта'],
  mail: ['来信', 'Message', 'Сообщение'],
  writing: ['写作使用', 'Writing use', 'Использование в тексте'],
} as const
const labels = {
  title: ['活动与自主权限', 'Activity and autonomy', 'Активность и самостоятельность'],
  enable: ['允许在线自由活动', 'Allow independent online activity', 'Разрешить самостоятельную активность'],
  books: ['阅读已授权的书', 'Read authorized books', 'Читать разрешённые книги'],
  web: ['公开网页研究', 'Public web research', 'Открытое исследование в интернете'],
  video: ['读取 B 站字幕', 'Read Bilibili subtitles', 'Читать субтитры Bilibili'],
  danmaku: ['同时读取公开弹幕选段', 'Also read public danmaku excerpts', 'Также читать общедоступные фрагменты данмаку'],
  hotComments: ['同时读取公开视频热评', 'Also read public top comments', 'Также читать популярные комментарии'],
  account: ['使用已绑定的 B 站账号', 'Use linked Bilibili account', 'Использовать связанный аккаунт Bilibili'],
  taskLimit: ['每日自主活动', 'Daily independent activities', 'Самостоятельная активность в день'],
  bookLimit: ['每日阅读段数', 'Reading units per day', 'Фрагменты для чтения в день'],
  videoLimit: ['每日视频尝试', 'Video attempts per day', 'Попытки чтения видео в день'],
  modelLimit: ['每日模型调用', 'Model calls per day', 'Вызовы модели в день'],
  videoQueue: ['已授权的视频链接，每行一个', 'Authorized video links, one per line', 'Разрешённые ссылки на видео, по одной на строку'],
  save: ['保存权限', 'Save permissions', 'Сохранить настройки'],
  saveConflict: ['权限版本已变化，请重新读取后再保存。', 'The permissions changed elsewhere. Reload them before saving.', 'Разрешения изменились в другом окне. Перечитайте их перед сохранением.'],
  saveInvalid: ['权限值不符合当前限制。', 'One or more permission values are outside the allowed limits.', 'Одно или несколько значений разрешений выходят за допустимые пределы.'],
  reloadPolicy: ['重新读取权限', 'Reload permissions', 'Перечитать разрешения'],
  online: ['运行中', 'Online', 'Активна'],
  offline: ['已暂停', 'Paused', 'Приостановлена'],
  suspended: ['当前不在线', 'Currently offline', 'В настоящее время офлайн'],
  active: ['当前活动', 'Current activity', 'Текущая активность'],
  nextAt: ['下次检查', 'Next check', 'Следующая проверка'],
  budget: ['已用 / 每日额度', 'Used / daily allowance', 'Использовано / дневной лимит'],
  searchBudget: ['自主搜索（日／月）', 'Independent searches (day / month)', 'Самостоятельный поиск (день / месяц)'],
  pause: ['暂停自由活动', 'Pause independent activity', 'Приостановить самостоятельную активность'],
  resume: ['恢复自由活动', 'Resume independent activity', 'Возобновить самостоятельную активность'],
  history: ['活动记录', 'Activity history', 'История активности'],
  filter: ['筛选活动', 'Filter activity', 'Фильтр активности'],
  searchText: ['搜索主题、链接或内容', 'Search topic, link or detail', 'Поиск по теме, ссылке или содержимому'],
  status: ['状态', 'Status', 'Статус'],
  loading: ['正在读取活动记录…', 'Loading activity…', 'Загрузка активности…'],
  empty: ['还没有活动记录。', 'No activity recorded.', 'Нет записей активности.'],
  loadError: ['无法读取活动记录。', 'Activity could not be loaded.', 'Не удалось загрузить активность.'],
  saveError: ['权限未保存。', 'Permissions were not saved.', 'Настройки не сохранены.'],
  older: ['加载更早活动', 'Load older activity', 'Загрузить более раннюю активность'],
  source: ['来源', 'Source', 'Источник'],
  quota: ['额度', 'Quota', 'Лимит'],
  decision: ['原因', 'Reason', 'Причина'],
  titleSource: ['来源标题', 'Source title', 'Название источника'],
  quote: ['覆盖范围', 'Coverage', 'Охват'],
  query: ['已发送查询', 'Sent query', 'Отправленный запрос'],
  discover: ['发现链接', 'Discovered link', 'Найдена ссылка'],
  homeDiscovery: ['B 站首页', 'Bilibili home feed', 'Главная Bilibili'],
  searchDiscovery: ['搜索结果', 'Search results', 'Результаты поиска'],
  relatedDiscovery: ['相关视频', 'Related video', 'Похожее видео'],
  pageDiscovery: ['网页链接', 'Page link', 'Ссылка на странице'],
  providedDiscovery: ['用户提供', 'Provided link', 'Предоставленная ссылка'],
  frameSample: ['画面采样', 'Frame sample', 'Выборка кадров'],
  audioSample: ['音频采样', 'Audio sample', 'Выборка аудио'],
  captureUnavailable: ['未能采集', 'Unavailable', 'Недоступно'],
  captured: ['已采集', 'Captured', 'Получено'],
  dispatched: ['已请求模型', 'Model request sent', 'Запрос отправлен'],
  returned: ['模型已返回', 'Model reply returned', 'Модель ответила'],
  opened: ['已打开', 'Opened', 'Открыта'],
  saved: ['入库', 'Saved to library', 'Сохранено'],
  linked: ['关联活动', 'Linked activity', 'Связанная активность'],
  open: ['打开链接', 'Open link', 'Открыть ссылку'],
  task: ['任务数', 'Tasks', 'Задачи'],
  readingUnit: ['阅读段数', 'Reading units', 'Прочитанные фрагменты'],
  videos: ['视频尝试', 'Video attempts', 'Попытки чтения видео'],
  models: ['模型调用', 'Model calls', 'Вызовы модели'],
} as const

type Label = keyof typeof labels

export interface AuthorLearningTimelineProps {
  loadPage: (query?: AuthorActivityQuery) => Promise<AuthorActivityPage>
  loadDetail: (id: string) => Promise<AuthorActivityDetail | null>
  loadAutonomy: () => Promise<AuthorAutonomyState>
  saveAutonomy: (patch: AuthorAutonomyPatch) => Promise<AuthorAutonomyState>
  initialActivityId?: string
  openSource?: (event: AuthorActivityEvent) => void
  openMemory?: (id: string) => void
  onRequestPermissions?: () => void
  mode: 'monitor' | 'permissions'
}

function time(at: number | null | undefined, locale: string) {
  return at === undefined || at === null ? '' : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at)
}

function eventTitle(event: AuthorActivityEvent, label: (key: Label) => string) {
  switch (event.type) {
    case 'reflection': return [event.model, event.text].filter(Boolean).join(' · ')
    case 'decision': return label('decision') + ': ' + event.reason
    case 'query': return label('query') + ': ' + event.query
    case 'discovered': {
      const origins = { home: 'homeDiscovery', search: 'searchDiscovery', related: 'relatedDiscovery',
        page: 'pageDiscovery', provided: 'providedDiscovery' } as const
      return [label(event.origin ? origins[event.origin] : 'discover'), event.url, event.fromUrl].filter(Boolean).join(' · ')
    }
    case 'open': return label('opened') + ': ' + event.url
    case 'source': return (event.title ? event.title + ' · ' : '') + event.url + ' · ' + (event.media
      ? label(event.media.kind === 'frame' ? 'frameSample' : 'audioSample') + ' · ' +
        label(event.media.status === 'unavailable' ? 'captureUnavailable' : event.media.status)
      : event.coverage) + (event.subtitle
      ? ` · P${event.subtitle.part} · CID ${event.subtitle.cid ?? '?'} · ${event.subtitle.language ?? 'unknown'} · ${event.subtitle.cueCount} cues · ${event.subtitle.startMs ?? '?'}–${event.subtitle.endMs ?? '?'} ms`
      : '')
    case 'reading': return `${label('source')}: ${event.title} · ${event.chapterTitle ?? ''} · #${event.ordinal} · ${event.locator ?? ''}`
    case 'saved': return `${label('saved')}: ${event.ids.length}${event.skipped ? ` · skipped ${event.skipped}` : ''}`
    case 'learning': return `${label('saved')}: ${event.id} · ${event.result}${event.reason ? ` · ${event.reason}` : ''}`
    case 'message': return `${label('saved')}: ${event.id}`
    case 'used': return `${label('linked')}: ${event.projectId} · ${event.draftId} · ${event.ids.length}`
  }
}

function SafeLink({ value, label }: { value: string; label: string }) {
  let safe: URL | null = null
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
      (!parsed.hostname.toLowerCase().includes('bilibili.com') || /^\/(?:video\/BV[a-zA-Z0-9]{10}\/?)$/.test(parsed.pathname))) {
      parsed.hash = ''
      for (const key of [...parsed.searchParams.keys()]) if (!['id', 'article', 'doc', 'page', 'p'].includes(key)) parsed.searchParams.delete(key)
      safe = parsed
    }
  } catch { /* The event detail remains visible, the link is omitted. */ }
  return safe ? <a href={safe.href} target="_blank" rel="noreferrer noopener">{label} <ExternalLink size={12} /></a>
    : <span>{value}</span>
}

export default function AuthorLearningTimeline({
  loadPage, loadDetail, loadAutonomy, saveAutonomy, initialActivityId, openSource, openMemory, onRequestPermissions, mode,
}: AuthorLearningTimelineProps) {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label = (key: Label) => t(`writingWorkspace.learningTimeline.${key}`, { defaultValue: labels[key][language] })
  const [policy, setPolicy] = useState<AuthorAutonomyState>()
  const [policyDraft, setPolicyDraft] = useState<AuthorAutonomyState['policy']>()
  const [page, setPage] = useState<AuthorActivityPage>()
  const [detail, setDetail] = useState<AuthorActivityDetail | null>()
  const [activityId, setActivityId] = useState(initialActivityId)
  const [kind, setKind] = useState<AuthorActivityKind | 'all'>('all')
  const [filter, setFilter] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [saveErrorCode, setSaveErrorCode] = useState<string | null>(null)
  const [queue, setQueue] = useState('')
  const [filterDraft, setFilterDraft] = useState('')
  const requestEpoch = useRef(0)
  const [loaded, setLoaded] = useState(false)

  async function reload() {
    const epoch = ++requestEpoch.current
    setBusy(true)
    try {
      const query: AuthorActivityQuery = {
        kind: kind === 'all' ? undefined : kind, text: filter.trim() || undefined, limit: 30,
      }
      const [nextPage, nextPolicy] = await Promise.all([mode === 'monitor' ? loadPage(query) : undefined, loadAutonomy()])
      if (epoch !== requestEpoch.current) return
      setPage(nextPage)
      setPolicy(current => current && isDirty ? current : nextPolicy)
      setPolicyDraft(current => current && isDirty ? current : nextPolicy.policy)
      setQueue(current => isDirty ? current : nextPolicy.policy.videoQueue.join('\n'))
      setError(false)
      const selected = activityId ? await loadDetail(activityId) : null
      if (epoch !== requestEpoch.current) return
      setDetail(selected ?? undefined)
      if (activityId && !selected) setActivityId(undefined)
      setLoaded(true)
    } catch {
      if (epoch === requestEpoch.current) setError(true)
    } finally { setBusy(false) }
  }

  // reload is intentionally recreated with the active filter and API callbacks. The refresh key
  // controls when the panel performs a new read and avoids polling while the user edits permissions.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void reload() }, [kind, filter, refresh, mode])
  useEffect(() => {
    if (!initialActivityId) return
    setActivityId(initialActivityId)
    let active = true
    setDetail(undefined)
    const load = loadDetail
    void load(initialActivityId).then(next => {
      if (active) setDetail(next ?? null)
    }).catch(() => {
      if (active) { setError(true); setDetail(null) }
    })
    return () => { active = false }
  }, [initialActivityId, loadDetail])
  useEffect(() => {
    const handle = setTimeout(() => setFilter(filterDraft.trim()), 300)
    return () => clearTimeout(handle)
  }, [filterDraft])
  useEffect(() => {
    if (mode !== 'monitor' || detail?.status !== 'running') return
    const timer = setTimeout(() => setRefresh(value => value + 1), 1200)
    return () => clearTimeout(timer)
  }, [detail, mode])

  async function patch(patch: Partial<AuthorAutonomyState['policy']>) {
    if (!policyDraft) return
    setPolicyDraft(previous => previous ? { ...previous, ...patch } : previous)
  }

  async function savePolicy() {
    if (!policy || !policyDraft || saving) return
    setSaving(true)
    setSaveError(false)
    setSaveErrorCode(null)
    try {
      const { revision: _revision, ...nextPolicy } = policyDraft
      nextPolicy.videoQueue = queue.split(/\r?\n/u).map(value => value.trim()).filter(Boolean)
      const next = await saveAutonomy({ expectedRevision: policyDraft.revision, policy: nextPolicy })
      setPolicy(next)
      setPolicyDraft(next.policy)
      setQueue(next.policy.videoQueue.join('\n'))
    } catch (error) {
      setSaveError(true)
      setSaveErrorCode(error instanceof Error ? error.message : 'AUTHOR_AUTONOMY_SAVE_FAILED')
    }
    finally { setSaving(false) }
  }

  async function loadOlder() {
    if (!page?.nextBefore || busy) return
    setBusy(true)
    try {
      const older = await loadPage({ before: page.nextBefore, limit: 30, kind: kind === 'all' ? undefined : kind, text: filter.trim() || undefined })
      setPage({ items: [...page.items, ...older.items], nextBefore: older.nextBefore })
    } catch { setError(true) }
    finally { setBusy(false) }
  }

  async function select(id: string) {
    setActivityId(id)
    setDetail(undefined)
    try { setDetail(await loadDetail(id) ?? null) }
    catch { setError(true); setDetail(null) }
  }

  const selectedPolicy = policy?.policy
  const isDirty = Boolean(selectedPolicy && policyDraft && (
    queue !== policyDraft.videoQueue.join('\n') ||
    JSON.stringify({ ...policyDraft, videoQueue: selectedPolicy.videoQueue }) !== JSON.stringify(selectedPolicy)
  ))
  const events = detail?.events ?? []

  return <section className="author-runtime">
    <header className="author-runtime-heading author-runtime-content-heading">
      <h3><Activity size={15} aria-hidden="true" />{mode === 'permissions'
        ? ['自主活动权限', 'Autonomy permissions', 'Разрешения для самостоятельной работы'][language]
        : ['活动监控', 'Activity monitor', 'Монитор активности'][language]}</h3>
      <Button type="button" variant="outline" size="sm" disabled={busy || saving} onClick={() => setRefresh(value => value + 1)}>
        <RefreshCw size={13} aria-hidden="true" />{label('history')}
      </Button>
    </header>
    <div className="author-runtime-content author-learning-timeline">
      {error && <p className="author-runtime-error" role="alert">{label('loadError')}</p>}
      {saveError && <div className="author-runtime-error" role="alert">
        <p>{saveErrorCode === 'AUTHOR_AUTONOMY_REVISION_CONFLICT' ? label('saveConflict')
          : saveErrorCode === 'AUTHOR_AUTONOMY_INVALID_POLICY' ? label('saveInvalid') : label('saveError')}</p>
        {saveErrorCode && <p><code>{saveErrorCode}</code></p>}
        {saveErrorCode === 'AUTHOR_AUTONOMY_REVISION_CONFLICT' && <Button type="button" variant="outline" size="sm"
          disabled={saving || busy} onClick={() => {
            setPolicy(undefined)
            setPolicyDraft(undefined)
            setSaveError(false)
            setSaveErrorCode(null)
            setRefresh(value => value + 1)
          }}>{label('reloadPolicy')}</Button>}
      </div>}
      {policy && selectedPolicy && <section className="author-runtime-card">
        <header className="author-runtime-heading">
          <strong>{policy.online && !policy.suspended ? label('online') : label('offline')}</strong>
          {onRequestPermissions && <Button type="button" variant="outline" size="sm" onClick={onRequestPermissions}><Shield size={13} />{label('quota')}</Button>}
        </header>
        <dl className="author-runtime-description">
          <dt>{label('active')}</dt><dd>{policy.activeId ?? label(policy.online ? 'offline' : 'suspended')}</dd>
          <dt>{label('nextAt')}</dt><dd>{time(policy.nextAt, locale)}</dd>
          <dt>{label('budget')}</dt><dd>
            {label('taskLimit')} {policy.used.tasks}/{selectedPolicy.dailyTasks} · {label('readingUnit')} {policy.used.readingUnits}/{selectedPolicy.dailyReadingUnits} · {label('videos')} {policy.used.videos}/{selectedPolicy.dailyVideos} · {label('models')} {policy.used.modelCalls}/{selectedPolicy.dailyModelCalls}
          </dd>
          <dt>{label('searchBudget')}</dt><dd>{policy.searchBudget.queriesToday} / {policy.searchBudget.queriesThisMonth}</dd>
        </dl>
        {mode === 'permissions' && <fieldset className="author-runtime-fields author-learning-policy">
          <label><input type="checkbox" checked={policyDraft?.enabled ?? selectedPolicy.enabled} disabled={saving} onChange={event => { void patch({ enabled: event.currentTarget.checked }) }} />{label('enable')}</label>
          <label><input type="checkbox" checked={policyDraft?.readBooks ?? selectedPolicy.readBooks} disabled={saving} onChange={event => { void patch({ readBooks: event.currentTarget.checked }) }} />{label('books')}</label>
          <label><input type="checkbox" checked={policyDraft?.searchWeb ?? selectedPolicy.searchWeb} disabled={saving} onChange={event => { void patch({ searchWeb: event.currentTarget.checked }) }} />{label('web')}</label>
          <label><input type="checkbox" checked={policyDraft?.watchBilibili ?? selectedPolicy.watchBilibili} disabled={saving} onChange={event => { void patch({ watchBilibili: event.currentTarget.checked }) }} />{label('video')}</label>
          <label><input type="checkbox" checked={policyDraft?.readDanmaku ?? selectedPolicy.readDanmaku ?? false}
            disabled={saving || !(policyDraft?.watchBilibili ?? selectedPolicy.watchBilibili)}
            onChange={event => { void patch({ readDanmaku: event.currentTarget.checked }) }} />{label('danmaku')}</label>
          <label><input type="checkbox" checked={policyDraft?.readHotComments ?? selectedPolicy.readHotComments ?? false}
            disabled={saving || !(policyDraft?.watchBilibili ?? selectedPolicy.watchBilibili)}
            onChange={event => { void patch({ readHotComments: event.currentTarget.checked }) }} />{label('hotComments')}</label>
          <label><input type="checkbox" checked={policyDraft?.useBilibiliAccount ?? selectedPolicy.useBilibiliAccount} disabled={saving || !(policyDraft?.watchBilibili ?? selectedPolicy.watchBilibili)}
            onChange={event => { void patch({ useBilibiliAccount: event.currentTarget.checked }) }} />{label('account')}</label>
          {([
            ['dailyTasks', 'taskLimit'], ['dailyReadingUnits', 'bookLimit'],
            ['dailyVideos', 'videoLimit'], ['dailyModelCalls', 'modelLimit'],
          ] as const).map(([field, name]) => <label className="author-runtime-field" key={field}>
            <span>{label(name)}</span><input className="author-runtime-number" type="number" min={0}
              max={AUTHOR_AUTONOMY_QUOTA_MAX}
              value={policyDraft?.[field] ?? selectedPolicy[field]} disabled={saving}
              onChange={event => { const value = Number(event.currentTarget.value); if (Number.isSafeInteger(value)) void patch({ [field]: value }) }} />
          </label>)}
            <label className="author-runtime-field">
            <span>{label('videoQueue')}</span><textarea value={queue} maxLength={12_000} rows={3} disabled={saving}
              onChange={event => setQueue(event.currentTarget.value)} />
          </label>
          {isDirty && <Button type="button" variant="outline" size="sm" disabled={saving}
            onClick={() => { void savePolicy() }}>{label('save')}</Button>}
        </fieldset>}
        {policy.suspended && <p>{label('suspended')}</p>}
      </section>}
      {mode === 'monitor' && <>
      <div className="author-runtime-activity-filters">
        <label className="author-runtime-field"><span>{label('filter')}</span><select value={kind} onChange={event => setKind(event.currentTarget.value as typeof kind)}>
          {kindValues.map(value => <option key={value} value={value}>{t(`writingWorkspace.learningTimeline.kind.${value}`, {
            defaultValue: kindLabels[value][language],
          })}</option>)}
        </select></label>
        <label className="author-runtime-field"><span>{label('searchText')}</span><input value={filterDraft} maxLength={120}
          onChange={event => setFilterDraft(event.currentTarget.value)} /></label>
      </div>
      {!loaded && !error && <p className="author-empty">{label('loading')}</p>}
      {page?.items.length === 0 && <p className="author-empty">{label('empty')}</p>}
      <div className="author-learning-columns">
        <div className="author-runtime-list author-learning-list">
          {page?.items.map(item => <button type="button" className="author-runtime-entry author-learning-entry"
            aria-current={item.id === activityId} key={item.id} onClick={() => { void select(item.id) }}>
            <span className="author-learning-entry-icon">{item.kind === 'reading' ? <BookOpen size={14} /> :
              item.kind === 'bilibili' ? <Video size={14} /> : item.kind === 'web' ? <Search size={14} /> : <Eye size={14} />}</span>
            <span><strong>{item.title}</strong><small>{time(item.at, locale)} · {item.status} · {item.trigger}</small></span>
          </button>)}
          {page?.nextBefore && <Button variant="outline" size="sm" disabled={busy} onClick={() => { void loadOlder() }}>{label('older')}</Button>}
        </div>
        <section className="author-learning-detail" aria-live="polite">
          {!detail && activityId && <p className="author-empty">{label('loading')}</p>}
          {detail && <><h4>{detail.title}</h4>
            <p>{time(detail.at, locale)}{detail.finishedAt ? ` – ${time(detail.finishedAt, locale)}` : ''} · {detail.status} · {detail.trigger}</p>
            {events.map((event, index) => <article className="author-runtime-entry author-learning-event" key={`${event.seq}:${index}`}>
              <time>{time(event.at, locale)}</time><p>{eventTitle(event, label)}</p>
              {event.type === 'source' && openSource && <Button size="sm" variant="outline" onClick={() => openSource(event)}>
                <ExternalLink size={12} />{label('source')}
              </Button>}
              {event.type === 'learning' && openMemory && <Button size="sm" variant="outline" onClick={() => openMemory(event.id)}>
                <BookOpen size={12} />{label('saved')}
              </Button>}
              {(event.type === 'discovered' || event.type === 'open' || event.type === 'source') && <SafeLink
                value={event.url} label={label(event.type === 'open' ? 'opened' : 'open')} />}
            </article>)}
          </>}
        </section>
      </div>
      </>}
    </div>
  </section>
}
