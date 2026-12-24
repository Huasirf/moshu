import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Activity, Globe2, LayoutList, Plug, RefreshCw, Save } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  AUTHOR_RUNTIME_LIMITS,
  type AuthorRuntimeActivity,
  type AuthorRuntimePatch,
  type AuthorRuntimePlugin,
  type AuthorRuntimeSettings,
  type AuthorRuntimeState,
} from '../../shared/author-runtime'
import { Button } from '../ui/Button'
import { NativeSelect } from '../ui/NativeSelect'
import './author-runtime.css'

const labels = {
  runtime: ['运行设置', 'Runtime settings', 'Настройки работы'],
  overview: ['概览', 'Overview', 'Обзор'],
  access: ['联网', 'Online access', 'Доступ к сети'],
  connectors: ['连接器', 'Connectors', 'Подключения'],
  activity: ['活动', 'Activity', 'Активность'],
  save: ['保存联网设置', 'Save access settings', 'Сохранить настройки сети'],
  reload: ['重新读取配置', 'Reload settings', 'Перечитать настройки'],
  reset: ['放弃未保存的编辑', 'Discard unsaved edits', 'Отменить несохранённые правки'],
  refresh: ['刷新', 'Refresh', 'Обновить'],
  check: ['检测', 'Check', 'Проверить'],
  checking: ['检测中…', 'Checking…', 'Проверка…'],
  loading: ['正在读取运行设置…', 'Loading runtime settings…', 'Загрузка настроек…'],
  loadError: ['无法读取运行设置。', 'Could not load runtime settings.', 'Не удалось загрузить настройки.'],
  saveError: ['无法保存运行设置。请检查输入后重试。', 'Could not save the settings. Check the values and try again.', 'Не удалось сохранить настройки. Проверьте значения.'],
  conflict: ['设置已在别处修改。保留了当前编辑，可重新读取最新设置。', 'Settings changed elsewhere. Your edits are still here. Reload to see the latest settings.', 'Настройки изменились в другом окне. Ваши правки сохранены в форме. Можно загрузить актуальные настройки.'],
  saved: ['运行设置已保存。', 'Runtime settings saved.', 'Настройки сохранены.'],
  unavailable: ['当前版本未提供此能力。', 'This capability is unavailable in this version.', 'Эта возможность недоступна в текущей версии.'],
  checkError: ['无法完成检测。可以重试。', 'Could not complete the check. Try again.', 'Не удалось выполнить проверку. Можно повторить.'],
  activityError: ['无法读取活动记录。', 'Could not load activity.', 'Не удалось загрузить журнал активности.'],
  exportActivity: ['导出脱敏记录', 'Export redacted activity', 'Экспортировать журнал без личных данных'],
  exportError: ['无法导出活动记录。', 'Could not export activity.', 'Не удалось экспортировать журнал.'],
  activityEmpty: ['暂无活动记录。', 'No activity yet.', 'Записей пока нет.'],
  activityLoading: ['正在读取活动记录…', 'Loading activity…', 'Загрузка журнала активности…'],
  filterConnector: ['连接器', 'Connector', 'Подключение'],
  filterStatus: ['状态', 'Status', 'Статус'],
  allConnectors: ['全部连接器', 'All connectors', 'Все подключения'],
  allStatuses: ['全部状态', 'All statuses', 'Все статусы'],
  activityNoMatch: ['当前筛选下没有记录。', 'No records match these filters.', 'Нет записей по этим фильтрам.'],
  mode: ['联网权限', 'Online access', 'Доступ к сети'],
  off: ['关闭联网', 'Off', 'Выключено'],
  link_only: ['读取指定链接', 'Read supplied links', 'Читать указанные ссылки'],
  search: ['按主题搜索', 'Search by topic', 'Поиск по теме'],
  scheduled: ['定时研究', 'Scheduled research', 'Исследования по расписанию'],
  conversationMode: ['主对话联网', 'Main chat web access', 'Сеть в главном чате'],
  conversationOutsideWindow: ['允许主对话在活动时段外联网', 'Allow main chat to go online outside activity hours', 'Разрешить сеть в чате вне часов активности'],
  sources: ['允许的来源', 'Allowed sources', 'Разрешённые источники'],
  web: ['公开网页', 'Public web pages', 'Общедоступные веб-страницы'],
  bilibili: ['B 站公开资料', 'Public Bilibili content', 'Общедоступные материалы Bilibili'],
  perDay: ['每日联网请求上限', 'Daily outbound request limit', 'Дневной лимит сетевых запросов'],
  queries: ['每次查询上限', 'Queries per job', 'Запросов на задачу'],
  sourceLimit: ['每次来源上限', 'Sources per job', 'Источников на задачу'],
  timeout: ['超时（秒）', 'Timeout (seconds)', 'Тайм-аут (секунды)'],
  frames: ['最大抽帧数', 'Maximum video frames', 'Максимум кадров'],
  timeZone: ['时区', 'Time zone', 'Часовой пояс'],
  windowStart: ['开始时间', 'Window start', 'Начало интервала'],
  windowEnd: ['截止时间', 'Window end', 'Конец интервала'],
  searchUnavailable: ['配置 Brave 或博查搜索密钥（BRAVE_SEARCH_API_KEY 或 BOCHA_SEARCH_API_KEY），再重启墨枢。', 'Set BRAVE_SEARCH_API_KEY or BOCHA_SEARCH_API_KEY and restart MoShu.', 'Задайте BRAVE_SEARCH_API_KEY или BOCHA_SEARCH_API_KEY и перезапустите MoShu.'],
  quota: ['今日用量', 'Today’s usage', 'Использовано сегодня'],
  searchBudget: ['博查本月用量（本机）', 'Bocha monthly usage (this library)', 'Месячный расход Bocha'],
  searchProvider: ['搜索服务', 'Search provider', 'Поисковый сервис'],
  searchAuto: ['自动选择（优先博查）', 'Automatic (Bocha first)', 'Автоматически (сначала Bocha)'],
  researchRun: ['关联研究回执', 'Research receipt', 'Отчёт об исследовании'],
  capabilities: ['能力', 'Capabilities', 'Возможности'],
  dependencies: ['依赖', 'Dependencies', 'Зависимости'],
  checked: ['最近检测', 'Last check', 'Последняя проверка'],
  successful: ['最近成功', 'Last success', 'Последний успех'],
  diagnostic: ['诊断', 'Diagnostic', 'Диагностика'],
  errorCode: ['错误代码', 'Error code', 'Код ошибки'],
  read: ['已读取项', 'Items read', 'Прочитано'],
  unread: ['未读取项', 'Items unread', 'Не прочитано'],
  noConnectors: ['暂无连接器。', 'No connectors available.', 'Подключений пока нет.'],
  notChecked: ['尚未检测', 'Not checked yet', 'Ещё не проверено'],
  'status.available': ['可用', 'Available', 'Доступно'],
  'status.disabled': ['已停用', 'Disabled', 'Отключено'],
  'status.degraded': ['部分可用', 'Partly available', 'Частично доступно'],
  'status.failed': ['失败', 'Failed', 'Не удалось'],
  'status.not_configured': ['未配置', 'Not configured', 'Не настроено'],
  'status.ok': ['成功', 'Succeeded', 'Успешно'],
  'status.partial': ['部分覆盖', 'Partial coverage', 'Частичный охват'],
  'status.blocked': ['已拦截', 'Blocked', 'Заблокировано'],
  'status.running': ['正在运行', 'Running', 'Выполняется'],
  'error.dns_failed': ['域名解析失败', 'DNS resolution failed', 'Ошибка разрешения DNS'],
  'error.dns_timeout': ['域名解析超时', 'DNS resolution timed out', 'Истекло время разрешения DNS'],
  'error.network_failed': ['HTTPS 连接失败', 'HTTPS connection failed', 'Не удалось подключиться по HTTPS'],
  'error.request_timeout': ['请求超时', 'Request timed out', 'Истекло время ожидания запроса'],
  'error.needs_host': ['适配器需要可用宿主', 'Adapter host required', 'Требуется среда для адаптера'],
  'error.timeout': ['读取超时', 'Reading timed out', 'Время чтения истекло'],
  'error.frame_failed': ['抽帧失败', 'Could not extract frames', 'Не удалось извлечь кадры'],
  'error.AUTHOR_SEARCH_MONTHLY_QUOTA': ['已达到博查本月本机上限', 'Local Bocha monthly limit reached', 'Достигнут месячный лимит Bocha'],
  'error.AUTHOR_AUTONOMOUS_DAILY_QUOTA': ['已用完今日自主搜索额度', 'Daily independent search limit reached', 'Достигнут дневной лимит самостоятельного поиска'],
  'error.AUTHOR_AUTONOMOUS_MONTHLY_QUOTA': ['已用完本月自主搜索额度', 'Monthly independent search limit reached', 'Достигнут месячный лимит самостоятельного поиска'],
  'action.read': ['读取来源', 'Read source', 'Чтение источника'],
  'action.check': ['连接检测', 'Connection check', 'Проверка подключения'],
  'action.search': ['主题搜索', 'Topic search', 'Поиск по теме'],
  'action.research': ['读取研究来源', 'Read a research source', 'Чтение источника исследования'],
  'action.autonomous-search': ['自主试学搜索', 'Independent study search', 'Самостоятельный поиск'],
  'action.autonomous-read': ['自主试学读取', 'Independent study reading', 'Самостоятельное чтение'],
  'action.chat-search': ['对话搜索', 'Chat search', 'Поиск в чате'],
  'action.chat-open': ['对话读取', 'Chat reading', 'Чтение в чате'],
  'action.chat-read': ['对话读取', 'Chat reading', 'Чтение в чате'],
  'action.subtitles': ['读取 B 站字幕', 'Read Bilibili subtitles', 'Чтение субтитров Bilibili'],
  'action.media-read': ['Envoy 媒体读取', 'Read media with Envoy', 'Чтение медиа Envoy'],
  'plugin.web-reader': ['网页阅读器', 'Web reader', 'Чтение веб-страниц'],
  'plugin.bilibili-reader': ['B 站阅读器', 'Bilibili reader', 'Чтение Bilibili'],
  'plugin.search': ['主题搜索', 'Topic search', 'Поиск по теме'],
  'plugin.envoy': ['Envoy 媒体适配器', 'Envoy media adapter', 'Медиаадаптер Envoy'],
} as const

type Label = (key: keyof typeof labels) => string
type Page = typeof pages[number]['key']
const pages = [
  { key: 'overview', icon: LayoutList },
  { key: 'access', icon: Globe2 },
  { key: 'connectors', icon: Plug },
  { key: 'activity', icon: Activity },
] as const
const modes = ['off', 'link_only', 'search', 'scheduled'] as const
const sourceTypes = ['web', 'bilibili'] as const
const checkable = new Set(['web-reader', 'bilibili-reader', 'search', 'envoy'])

export interface AuthorRuntimePanelProps {
  load: () => Promise<AuthorRuntimeState>
  save?: (request: AuthorRuntimePatch) => Promise<AuthorRuntimeState>
  check?: (pluginId: string) => Promise<AuthorRuntimePlugin>
  listActivity?: () => Promise<AuthorRuntimeActivity[]>
  exportActivity?: () => Promise<boolean>
  renderConnectorSettings?: (connector: AuthorRuntimePlugin, reload: () => void) => ReactNode
  accessOnly?: boolean
}

function Metadata({ items }: { items: Array<[string, ReactNode]> }) {
  return <dl className="author-runtime-description">
    {items.map(([label, value]) => <Fragment key={label}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </Fragment>)}
  </dl>
}

function formatDate(timestamp: number, locale: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)
}

function formatElapsed(milliseconds: number, locale: string) {
  return new Intl.NumberFormat(locale, {
    style: 'unit', unit: 'second', unitDisplay: 'short', maximumFractionDigits: 1,
  }).format(milliseconds / 1000)
}

function statusLabel(status: AuthorRuntimePlugin['status'] | AuthorRuntimeActivity['status'], label: Label) {
  return <span className="author-runtime-status" data-status={status}>{label(`status.${status}`)}</span>
}

function dynamicLabel(group: 'error' | 'action' | 'plugin', value: string, label: Label) {
  const key = `${group}.${value}`
  return key in labels ? label(key as keyof typeof labels) : value
}

function ActivityList({ entries, label, locale, pluginName, openResearch }: {
  entries: AuthorRuntimeActivity[]
  label: Label
  locale: string
  pluginName: (id: string) => string
  openResearch?: (id: string) => void
}) {
  if (!entries.length) return <p className="author-runtime-muted">{label('activityEmpty')}</p>
  return <ul className="author-runtime-list">
    {entries.map(entry => <li key={entry.id} className="author-runtime-entry">
      <header><strong>{pluginName(entry.pluginId)} · {dynamicLabel('action', entry.action, label)}</strong>{statusLabel(entry.status, label)}</header>
      <div className="author-runtime-meta">
        <time dateTime={new Date(entry.at).toISOString()}>{formatDate(entry.at, locale)}</time>
        <span>{formatElapsed(entry.durationMs, locale)}</span>
        {entry.host && <span>{entry.host}</span>}
        {entry.code && <code title={entry.code}>{dynamicLabel('error', entry.code, label)}</code>}
      </div>
      {(entry.readCount > 0 || entry.unreadCount > 0) && <Metadata items={[
        [label('read'), entry.readCount],
        [label('unread'), entry.unreadCount],
      ]} />}
      {entry.researchRunId && (openResearch
        ? <div className="author-runtime-actions">
          <Button type="button" variant="ghost" size="sm" onClick={() => openResearch(entry.researchRunId!)}
            title={entry.researchRunId}>{label('researchRun')} · {entry.researchRunId.slice(0, 8)}</Button>
        </div>
        : <Metadata items={[
          [label('researchRun'), <code title={entry.researchRunId}>{entry.researchRunId.slice(0, 8)}</code>],
        ]} />)}
    </li>)}
  </ul>
}

export function AuthorNetworkActivityPanel({ load, exportActivity, openResearch }: {
  load: NonNullable<AuthorRuntimePanelProps['listActivity']>
  exportActivity?: AuthorRuntimePanelProps['exportActivity']
  openResearch?: (id: string) => void
}) {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN'
  const fallback = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label: Label = key => t(`writingWorkspace.runtime.${key}`, { defaultValue: labels[key][fallback] })
  const pluginName = (id: string) => t(`writingWorkspace.pluginName.${id}`, { defaultValue: dynamicLabel('plugin', id, label) })
  const [activity, setActivity] = useState<AuthorRuntimeActivity[] | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [activityError, setActivityError] = useState(false)
  const [exportError, setExportError] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [connector, setConnector] = useState('')
  const [status, setStatus] = useState('')

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const read = async () => {
      try {
        const entries = await load()
        if (alive) { setActivity(entries); setActivityError(false) }
      } catch { if (alive) setActivityError(true) }
      if (alive) timer = setTimeout(() => { void read() }, 2000)
    }
    void read()
    return () => { alive = false; clearTimeout(timer) }
  }, [load, refresh])

  const connectors = [...new Set([connector, ...(activity ?? []).map(entry => entry.pluginId)])].filter(Boolean)
  const statuses = ['running', 'ok', 'partial', 'failed', 'blocked'] as const
  const filtered = activity?.filter(entry => (!connector || entry.pluginId === connector) && (!status || entry.status === status))
  return <>
    <div className="author-runtime-actions author-runtime-activity-filters">
      <label className="author-runtime-field">
        <span>{label('filterConnector')}</span>
        <NativeSelect value={connector} onChange={event => setConnector(event.currentTarget.value)}>
          <option value="">{label('allConnectors')}</option>
          {connectors.map(id => <option key={id} value={id}>{pluginName(id)}</option>)}
        </NativeSelect>
      </label>
      <label className="author-runtime-field">
        <span>{label('filterStatus')}</span>
        <NativeSelect value={status} onChange={event => setStatus(event.currentTarget.value)}>
          <option value="">{label('allStatuses')}</option>
          {statuses.map(value => <option key={value} value={value}>{label(`status.${value}`)}</option>)}
        </NativeSelect>
      </label>
      <Button type="button" variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)}>
        <RefreshCw size={13} aria-hidden="true" />{label('refresh')}
      </Button>
      {exportActivity && <Button type="button" variant="outline" size="sm" disabled={exporting}
        onClick={() => {
          setExporting(true)
          setExportError(false)
          void exportActivity().catch(() => setExportError(true)).finally(() => setExporting(false))
        }}>{label('exportActivity')}</Button>}
    </div>
    {exportError && <p className="author-runtime-error" role="alert">{label('exportError')}</p>}
    {activityError && <p className="author-runtime-error" role="alert">{label('activityError')}</p>}
    {!filtered && !activityError && <p className="author-runtime-muted" role="status">{label('activityLoading')}</p>}
    {filtered && (activity?.length && !filtered.length
      ? <p className="author-runtime-muted">{label('activityNoMatch')}</p>
      : <ActivityList entries={filtered} label={label} locale={locale} pluginName={pluginName} openResearch={openResearch} />)}
  </>
}

function ConnectorCard({ plugin, name, label, locale, action, checking, busy, error, settings }: {
  plugin: AuthorRuntimePlugin
  name: string
  label: Label
  locale: string
  action?: () => void
  checking: boolean
  busy: boolean
  error: boolean
  settings?: ReactNode
}) {
  const details: Array<[string, ReactNode]> = [
    [label('checked'), plugin.checkedAt === null ? label('notChecked') : formatDate(plugin.checkedAt, locale)],
  ]
  if (plugin.capabilities?.length) details.push([label('capabilities'), plugin.capabilities.join(' · ')])
  if (plugin.dependencies?.length) details.push([label('dependencies'), plugin.dependencies.join(' · ')])
  if (plugin.lastSuccessAt !== null) details.push([label('successful'), formatDate(plugin.lastSuccessAt, locale)])
  if (plugin.errorCode) {
    details.push([label('errorCode'), <code>{plugin.errorCode}</code>])
    const diagnostic = dynamicLabel('error', plugin.errorCode, label)
    if (diagnostic !== plugin.errorCode) details.push([label('diagnostic'), diagnostic])
  }
  return <article className="author-runtime-card">
    <header className="author-runtime-heading">
      <h3>{name} {plugin.version && <small className="author-plugin-version">v{plugin.version}</small>}</h3>
      {statusLabel(plugin.status, label)}
    </header>
    <Metadata items={details} />
    {(action || settings) && <div className="author-runtime-actions">
      {action && <Button type="button" size="sm" variant="outline" onClick={action} disabled={busy}>
        <RefreshCw size={12} aria-hidden="true" />{label(checking ? 'checking' : 'check')}
      </Button>}
      {settings}
    </div>}
    {error && <p role="alert" className="author-runtime-error">{label('checkError')}</p>}
  </article>
}

const numericFields = [
  ['dailyLimit', 'perDay'],
  ['maxQueries', 'queries'],
  ['maxSources', 'sourceLimit'],
  ['timeoutSeconds', 'timeout'],
  ['maxVideoFrames', 'frames'],
] as const

function SettingsForm({ snapshot, draft, change, saving, label, submit, reset, searchReady, framesReady }: {
  snapshot: AuthorRuntimeState
  draft: AuthorRuntimeSettings
  change: (draft: AuthorRuntimeSettings) => void
  saving: boolean
  label: Label
  submit?: (event: FormEvent<HTMLFormElement>) => void
  reset: () => void
  searchReady: boolean
  framesReady: boolean
}) {
  const dirty = JSON.stringify(draft) !== JSON.stringify(snapshot.settings)
  const disabled = !submit || saving
  const off = draft.webAccess === 'off'
  const searching = draft.webAccess === 'search' || draft.webAccess === 'scheduled'
  const conversationMode = draft.conversationWebAccess ?? 'off'
  const providerChanged = (draft.searchProvider ?? 'auto') !== (snapshot.settings.searchProvider ?? 'auto')
  const canSelectSearch = searchReady || providerChanged
  return <form className="author-runtime-card" onSubmit={submit}>
    <fieldset className="author-runtime-fields" disabled={disabled}>
      <label className="author-runtime-field">
        <span>{label('searchProvider')}</span>
        <NativeSelect value={draft.searchProvider ?? 'auto'} onChange={event => change({
          ...draft, searchProvider: event.currentTarget.value as AuthorRuntimeSettings['searchProvider'],
        })}>
          <option value="auto">{label('searchAuto')}</option>
          <option value="bocha">Bocha</option>
          <option value="brave">Brave</option>
        </NativeSelect>
      </label>
      <label className="author-runtime-field">
        <span>{label('mode')}</span>
        <NativeSelect value={draft.webAccess} onChange={event => change({
          ...draft, webAccess: event.currentTarget.value as AuthorRuntimeSettings['webAccess'],
        })}>
          {modes.map(mode => <option key={mode} value={mode} disabled={!canSelectSearch && (mode === 'search' || mode === 'scheduled')}>
            {label(mode)}
          </option>)}
        </NativeSelect>
      </label>
      {!searchReady && <small className="author-runtime-muted">{label('searchUnavailable')}</small>}
      <label className="author-runtime-field">
        <span>{label('conversationMode')}</span>
        <NativeSelect value={conversationMode} disabled={off} onChange={event => change({
          ...draft, conversationWebAccess: event.currentTarget.value as NonNullable<AuthorRuntimeSettings['conversationWebAccess']>,
        })}>
          <option value="off">{label('off')}</option>
          <option value="link_only">{label('link_only')}</option>
          <option value="search" disabled={!searching || !canSelectSearch}>{label('search')}</option>
        </NativeSelect>
      </label>
      <label className="author-runtime-field">
        <span>{label('conversationOutsideWindow')}</span>
        <input type="checkbox" disabled={off || conversationMode === 'off'}
          checked={draft.conversationOutsideWindow ?? true}
          onChange={event => change({ ...draft, conversationOutsideWindow: event.currentTarget.checked })} />
      </label>
    </fieldset>
    <fieldset className="author-runtime-fields" disabled={disabled || off}>
      <legend>{label('sources')}</legend>
      <div className="author-runtime-sources">
        {sourceTypes.map(source => <label key={source}>
          <input type="checkbox" checked={draft.sources.includes(source)}
            onChange={event => change({
              ...draft,
              sources: event.currentTarget.checked ? [...draft.sources, source] : draft.sources.filter(value => value !== source),
            })} />
          {label(source)}
        </label>)}
      </div>
      <div className="author-runtime-inputs">
        {numericFields.map(([key, title]) => <label key={key} className="author-runtime-field">
          <span>{label(title)}</span>
          <input className="author-runtime-number" type="number" min={AUTHOR_RUNTIME_LIMITS[key][0]}
            max={AUTHOR_RUNTIME_LIMITS[key][1]} step={1} required
            value={Number.isFinite(draft[key]) ? draft[key] : ''}
            disabled={key === 'maxQueries' && !(canSelectSearch && searching) || key === 'maxVideoFrames' && !framesReady}
            onChange={event => change({ ...draft, [key]: event.currentTarget.valueAsNumber })} />
        </label>)}
      </div>
    </fieldset>
    {draft.webAccess === 'scheduled' && <fieldset className="author-runtime-fields" disabled={disabled || !canSelectSearch}>
      <legend>{label('scheduled')}</legend>
      <div className="author-runtime-inputs">
        {(['windowStart', 'windowEnd'] as const).map(key => <label key={key} className="author-runtime-field">
          <span>{label(key)}</span>
          <input className="author-runtime-number" type="time" value={draft[key]} required
            onChange={event => change({ ...draft, [key]: event.currentTarget.value })} />
        </label>)}
      </div>
      <label className="author-runtime-field">
        <span>{label('timeZone')}</span>
        <NativeSelect value={draft.timeZone} required onChange={event => change({ ...draft, timeZone: event.currentTarget.value })}>
          {[...new Set([draft.timeZone, 'UTC', ...Intl.supportedValuesOf('timeZone')])].map(zone => <option key={zone} value={zone}>{zone}</option>)}
        </NativeSelect>
      </label>
    </fieldset>}
    {submit && <div className="author-runtime-actions">
      <Button type="submit" size="sm" disabled={disabled || !dirty}><Save size={13} aria-hidden="true" />{label('save')}</Button>
      {dirty && <Button type="button" size="sm" variant="ghost" onClick={reset} disabled={disabled}>{label('reset')}</Button>}
    </div>}
  </form>
}

export default function AuthorRuntimePanel({
  load, save, check, listActivity, exportActivity, renderConnectorSettings, accessOnly = false,
}: AuthorRuntimePanelProps) {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN'
  const fallback = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label: Label = key => t(`writingWorkspace.runtime.${key}`, { defaultValue: labels[key][fallback] })
  const [page, setPage] = useState<Page>(accessOnly ? 'access' : 'overview')
  const [snapshot, setSnapshot] = useState<AuthorRuntimeState | null>(null)
  const [draft, setDraft] = useState<AuthorRuntimeSettings | null>(null)
  const [loadKey, setLoadKey] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<'saved' | 'saveError' | 'conflict' | null>(null)
  const [checking, setChecking] = useState<string | null>(null)
  const [checkError, setCheckError] = useState<string | null>(null)
  const loadRef = useRef(load)
  const pluginName = (id: string) => t(`writingWorkspace.pluginName.${id}`, { defaultValue: dynamicLabel('plugin', id, label) })
  const searchReady = snapshot?.plugins.some(plugin => plugin.id === 'search' && plugin.status !== 'not_configured') ?? false
  const framesReady = snapshot?.plugins.some(plugin => plugin.id === 'envoy' && plugin.status === 'available' && plugin.capabilities.includes('video_frames')) ?? false

  useEffect(() => {
    loadRef.current = load
  }, [load])

  useEffect(() => {
    let alive = true
    void loadRef.current().then(next => {
      if (!alive) return
      setSnapshot(next)
      setDraft(next.settings)
      setLoading(false)
      setLoadError(false)
      setNotice(null)
    }, () => {
      if (!alive) return
      setLoading(false)
      setLoadError(true)
    })
    return () => { alive = false }
  }, [loadKey])

  function reload() {
    setLoading(true)
    setLoadError(false)
    setLoadKey(value => value + 1)
  }

  function changeSettings(next: AuthorRuntimeSettings) {
    setDraft(next)
    setNotice(current => current === 'conflict' ? current : null)
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!save || !snapshot || !draft || saving || loading || checking || notice === 'conflict') return
    setSaving(true)
    setNotice(null)
    const { revision, ...settings } = draft
    for (const [key] of numericFields) {
      const [min, max] = AUTHOR_RUNTIME_LIMITS[key]
      if (!Number.isInteger(settings[key]) || settings[key] < min || settings[key] > max) settings[key] = snapshot.settings[key]
    }
    try {
      const next = await save({ expectedRevision: revision, settings })
      setSnapshot(next)
      setDraft(next.settings)
      setNotice('saved')
    } catch (error) {
      setNotice(error instanceof Error && error.message.includes('CONFLICT') ? 'conflict' : 'saveError')
    } finally {
      setSaving(false)
    }
  }

  async function checkConnector(pluginId: string) {
    if (!check || checking || saving || loading) return
    setChecking(pluginId)
    setCheckError(null)
    try {
      const next = await check(pluginId)
      setSnapshot(current => current && {
        ...current,
        plugins: current.plugins.map(plugin => plugin.id === next.id ? next : plugin),
      })
    } catch {
      setCheckError(pluginId)
    } finally {
      setChecking(null)
    }
  }

  return <section className="author-runtime">
    <nav className="author-runtime-nav" aria-label={label('runtime')}>
      {pages.filter(({ key }) => !accessOnly || key === 'access' || key === 'connectors').map(({ key, icon: Icon }) => <button type="button" key={key} aria-pressed={page === key} onClick={() => setPage(key)}>
        <Icon size={13} aria-hidden="true" />{label(key)}
      </button>)}
    </nav>
    <div className="author-runtime-content">
      {loading && <p role="status" className="author-runtime-muted">{label('loading')}</p>}
      {loadError && <div className="author-runtime-actions" role="alert">
        <span className="author-runtime-error">{label('loadError')}</span>
        <Button type="button" variant="ghost" size="sm" onClick={reload}>{label('refresh')}</Button>
      </div>}

      {snapshot && page === 'overview' && <Metadata items={[
        [label('mode'), label(snapshot.settings.webAccess)],
        [label('sources'), snapshot.settings.webAccess !== 'off' && snapshot.settings.sources.length
          ? snapshot.settings.sources.map(source => label(source)).join(' · ') : '—'],
        [label('quota'), `${snapshot.quotaUsed} / ${snapshot.settings.dailyLimit}`],
        ...(snapshot.searchBudget ? [[label('searchBudget'), `${snapshot.searchBudget.used} / ${snapshot.searchBudget.limit}`] as [string, string]] : []),
      ]} />}

      {snapshot && draft && page === 'access' && <>
        {!save && <p className="author-runtime-muted">{label('unavailable')}</p>}
        <SettingsForm snapshot={snapshot} draft={draft} change={changeSettings} label={label}
          searchReady={searchReady} framesReady={framesReady}
          saving={saving || loading || Boolean(checking) || notice === 'conflict'}
          reset={() => changeSettings(snapshot.settings)}
          submit={save ? event => { void saveSettings(event) } : undefined} />
        {notice && <div className="author-runtime-actions" role={notice === 'saved' ? 'status' : 'alert'}>
          <span className={notice === 'saved' ? 'author-runtime-muted' : 'author-runtime-error'}>{label(notice)}</span>
          {notice === 'conflict' && <Button type="button" variant="outline" size="sm" onClick={reload} disabled={loading}>{label('reload')}</Button>}
        </div>}
      </>}

      {snapshot && page === 'connectors' && <>
        {!snapshot.plugins.length && <p className="author-runtime-muted">{label('noConnectors')}</p>}
        {snapshot.plugins.map(plugin => <ConnectorCard key={plugin.id} plugin={plugin} name={pluginName(plugin.id)} label={label} locale={locale}
          action={check && checkable.has(plugin.id) ? () => { void checkConnector(plugin.id) } : undefined}
          checking={checking === plugin.id} busy={Boolean(checking) || saving || loading} error={checkError === plugin.id}
          settings={renderConnectorSettings?.(plugin, reload)} />)}
      </>}

      {page === 'activity' && <>
        {listActivity ? <AuthorNetworkActivityPanel load={listActivity} exportActivity={exportActivity} />
          : <p className="author-runtime-muted">{label('unavailable')}</p>}
      </>}
    </div>
  </section>
}
