import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { CalendarClock, Play, RefreshCw, Square, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '../ui/Button'
import {
  AUTONOMOUS_RESEARCH_LIMITS, type AuthorResearchState, type ResearchKind,
  type ResearchScheduleDraft, type ResearchReceipt, type ResearchMedium,
} from '../../shared/author-research'
import './author-runtime.css'

const labels = {
  title: ['研究任务', 'Research tasks', 'Исследования'],
  topic: ['公开研究主题', 'Public research topic', 'Тема для открытого поиска'],
  topicHint: ['搜索服务会收到这个主题。', 'The search provider receives this topic.', 'Эта тема передаётся поисковому сервису.'],
  runOnce: ['运行一次', 'Run once', 'Запустить один раз'],
  refresh: ['刷新研究记录', 'Refresh research', 'Обновить исследования'],
  stop: ['停止', 'Stop', 'Остановить'],
  schedule: ['定时主题', 'Scheduled topics', 'Запланированные темы'],
  scheduleKind: ['运行方式', 'Schedule type', 'Тип расписания'],
  fixed: ['固定主题', 'Fixed topic', 'Фиксированная тема'],
  autonomous: ['自主试学', 'Independent study', 'Самостоятельное изучение'],
  interests: ['允许探索的公开兴趣', 'Allowed public interests', 'Разрешённые общедоступные темы'],
  interestsHint: ['每行一个主题，最多 8 个。作者优先从还没有研究过的兴趣中选择。', 'One topic per line, up to eight. The author prioritizes interests it has not researched yet.', 'По одной теме на строку, до восьми. Сначала автор выбирает ещё не изученные темы.'],
  useProfileInterests: ['填入成长页兴趣', 'Fill from growth interests', 'Заполнить темами из настроек'],
  autonomousHint: ['每次最多搜索 1 次。网页最多读 3 个，B 站只读字幕选段。手动试跑同样计入当天额度。', 'Each run makes at most one search, reads up to three web pages or selected Bilibili subtitles. A test run counts toward the daily allowance.', 'За запуск — один поиск, до трёх страниц или отрывки субтитров Bilibili. Пробный запуск учитывается.'],
  medium: ['学习来源', 'Study sources', 'Источники обучения'],
  web: ['公开网页', 'Public web', 'Открытые страницы'],
  bilibili: ['B 站字幕', 'Bilibili subtitles', 'Субтитры Bilibili'],
  alternate: ['网页和 B 站轮换', 'Alternate web and Bilibili', 'Чередовать страницы и Bilibili'],
  useAccount: ['允许此计划使用已绑定的 B 站账号读字幕', 'Allow this schedule to read subtitles using the linked Bilibili account', 'Разрешить использовать подключённый аккаунт Bilibili для субтитров'],
  enableBilibili: ['请先在联网设置里允许 B 站来源。', 'Enable Bilibili in online access settings.', 'Разрешите Bilibili в настройках доступа.'],
  subtitleCount: ['条字幕', 'subtitle cues', 'реплик субтитров'],
  scheduleEnabled: ['允许按此计划自动运行', 'Enable automatic runs on this schedule', 'Разрешить автоматический запуск по этому расписанию'],
  autonomousBudget: ['自主搜索用量（日／月）', 'Independent search usage (day / month)', 'Самостоятельный поиск (день / месяц)'],
  readEvidence: ['实际读取与提炼', 'Sources and findings', 'Источники и выводы'],
  writingUse: ['写作参考', 'Writing use', 'Применение в тексте'],
  noFindings: ['本次阅读没有收藏新观察。', 'No new observations were saved.', 'Новые наблюдения не сохранены.'],
  fullCoverage: ['已读取', 'Read', 'Прочитано'],
  referenceCount: ['参考候选', 'Reference candidates', 'Кандидаты в материалы'],
  reviewReferences: ['查看写作参考', 'View writing references', 'Посмотреть материалы'],
  allResearchTypes: ['全部研究方式', 'All research types', 'Все типы исследований'],
  clearReceipt: ['查看全部回执', 'Show all receipts', 'Показать все отчёты'],
  unmatchedReceipt: ['这条研究回执不在最近记录中。', 'This receipt is outside the recent history.', 'Этот отчёт отсутствует в последних записях.'],
  noMatchingType: ['当前筛选下没有研究回执。', 'No research receipts match this filter.', 'Нет отчётов по этому фильтру.'],
  scheduleTime: ['每日执行时间', 'Daily run time', 'Время ежедневного запуска'],
  scheduleWindow: ['运行窗口', 'Run window', 'Интервал запуска'],
  newSchedule: ['添加定时主题', 'Add scheduled topic', 'Добавить тему'],
  addSchedule: ['保存定时主题', 'Save scheduled topic', 'Сохранить расписание'],
  edit: ['编辑', 'Edit', 'Изменить'],
  cancel: ['取消', 'Cancel', 'Отмена'],
  enable: ['启用', 'Enable', 'Включить'],
  pause: ['暂停', 'Pause', 'Приостановить'],
  remove: ['移除', 'Remove', 'Удалить'],
  nextRun: ['下次运行', 'Next run', 'Следующий запуск'],
  receipts: ['最近回执', 'Recent receipts', 'Последние отчёты'],
  loading: ['正在读取研究任务…', 'Loading research tasks…', 'Загрузка исследований…'],
  loadError: ['无法读取研究任务。', 'Could not load research tasks.', 'Не удалось загрузить исследования.'],
  actionError: ['无法完成操作。请检查设置后重试。', 'Could not complete the action. Check the settings and try again.', 'Не удалось выполнить действие. Проверьте настройки.'],
  disabled: ['在联网设置中启用主题搜索。', 'Enable topic search in online access settings.', 'Включите поиск по темам в настройках доступа к сети.'],
  scheduleDisabled: ['在联网设置中启用定时研究。', 'Enable scheduled research in online access settings.', 'Включите исследования по расписанию в настройках доступа к сети.'],
  emptySchedules: ['暂无定时主题。', 'No scheduled topics yet.', 'Запланированных тем пока нет.'],
  emptyReceipts: ['暂无研究回执。', 'No research receipts yet.', 'Отчётов пока нет.'],
  sources: ['读取来源数', 'Sources read', 'Прочитано источников'],
  gaps: ['未读取来源数', 'Sources unread', 'Непрочитано источников'],
  'status.queued': ['排队中', 'Queued', 'В очереди'],
  'status.running': ['进行中', 'Running', 'В процессе'],
  'status.completed': ['已完成', 'Completed', 'Завершено'],
  'status.failed': ['失败', 'Failed', 'Не удалось'],
  'status.cancelled': ['已取消', 'Cancelled', 'Отменено'],
  'status.interrupted': ['已中断', 'Interrupted', 'Прервано'],
  'status.partial': ['部分覆盖', 'Partial coverage', 'Частичный охват'],
  'status.skipped': ['已跳过', 'Skipped', 'Пропущено'],
  'status.enabled': ['已启用', 'Enabled', 'Включено'],
  'status.paused': ['已暂停', 'Paused', 'Приостановлено'],
} as const

type Label = (key: keyof typeof labels) => string

function formatTime(at: number, locale: string, timeZone: string) {
  return new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(at)
}

function TopicField({ value, change, disabled, label }: {
  value: string
  change: (value: string) => void
  disabled: boolean
  label: Label
}) {
  return <label className="author-runtime-field">
    <span>{label('topic')}</span>
    <input type="text" className="author-runtime-number" value={value} maxLength={180} disabled={disabled}
      required onChange={event => change(event.currentTarget.value)} />
    <small className="author-runtime-muted">{label('topicHint')}</small>
  </label>
}

function ScheduledTopic({ topic, kind, interests, dailyTime, enabled, nextAt, timeZone, locale, label, children, medium }: {
  topic: string
  kind: ResearchKind
  interests: string[]
  dailyTime: string
  enabled: boolean
  nextAt: number | null
  timeZone: string
  locale: string
  label: Label
  children?: ReactNode
  medium?: ResearchMedium
}) {
  return <article className="author-runtime-entry">
    <header>
      <strong>{topic}</strong>
      <span className="author-runtime-status" data-status={enabled ? 'available' : 'disabled'}>
        {label(enabled ? 'status.enabled' : 'status.paused')}
      </span>
    </header>
    <dl className="author-runtime-description">
      <dt>{label('scheduleKind')}</dt><dd>{label(kind)}</dd>
      {kind === 'autonomous' && <><dt>{label('interests')}</dt><dd>{interests.join(' · ')}</dd></>}
      {kind === 'autonomous' && <><dt>{label('medium')}</dt><dd>{label(medium ?? 'web')}</dd></>}
      <dt>{label('scheduleTime')}</dt><dd>{dailyTime}</dd>
      {nextAt !== null && <>
        <dt>{label('nextRun')}</dt>
        <dd><time dateTime={new Date(nextAt).toISOString()}>{formatTime(nextAt, locale, timeZone)}</time></dd>
      </>}
    </dl>
    <div className="author-runtime-actions">{children}</div>
  </article>
}

function ResearchForm({ topic, changeTopic, disabled, label, submit }: {
  topic: string
  changeTopic: (topic: string) => void
  disabled: boolean
  label: Label
  submit: (event: FormEvent<HTMLFormElement>) => void
}) {
  return <form className="author-runtime-fields" onSubmit={submit}>
    <TopicField value={topic} change={changeTopic} disabled={disabled} label={label} />
    <div className="author-runtime-actions">
      <Button type="submit" variant="outline" size="sm" disabled={disabled || !topic.trim()}>
        <Play size={13} aria-hidden="true" />{label('runOnce')}
      </Button>
    </div>
  </form>
}

function ScheduleForm({ draft, update, interestsText, changeInterests, prefillInterests, canAddAutonomous, canReadBilibili, disabled, label, submit, cancel }: {
  draft: ResearchScheduleDraft
  update: (draft: ResearchScheduleDraft) => void
  interestsText: string
  changeInterests: (value: string) => void
  prefillInterests?: () => void
  canAddAutonomous: boolean
  canReadBilibili: boolean
  disabled: boolean
  label: Label
  submit: (event: FormEvent<HTMLFormElement>) => void
  cancel: () => void
}) {
  const autonomous = draft.kind === 'autonomous'
  const video = autonomous && draft.medium !== undefined && draft.medium !== 'web'
  const interests = parseInterests(interestsText)
  return <form className="author-runtime-entry" onSubmit={submit}>
    <label className="author-runtime-field">
      <span>{label('scheduleKind')}</span>
      <select className="author-runtime-number" value={draft.kind ?? 'fixed'} disabled={disabled || Boolean(draft.id)}
        onChange={event => {
          const kind = event.currentTarget.value as ResearchKind
          update({ ...draft, kind, enabled: kind === 'fixed', medium: undefined, useBilibiliAccount: undefined })
        }}>
        <option value="fixed">{label('fixed')}</option>
        {(canAddAutonomous || autonomous) && <option value="autonomous">{label('autonomous')}</option>}
      </select>
    </label>
    {autonomous ? <>
      <label className="author-runtime-field">
        <span>{label('medium')}</span>
        <select className="author-runtime-number" value={draft.medium ?? 'web'} disabled={disabled} onChange={event => {
          const medium = event.currentTarget.value as ResearchMedium
          update({ ...draft, medium, useBilibiliAccount: medium !== 'web' && Boolean(draft.useBilibiliAccount) })
        }}>
          <option value="web">{label('web')}</option>
          <option value="bilibili" disabled={!canReadBilibili}>{label('bilibili')}</option>
          <option value="alternate" disabled={!canReadBilibili}>{label('alternate')}</option>
        </select>
      </label>
      {video && <label>
        <input type="checkbox" checked={Boolean(draft.useBilibiliAccount)} disabled={disabled || !canReadBilibili}
          onChange={event => update({ ...draft, useBilibiliAccount: event.currentTarget.checked })} /> {label('useAccount')}
      </label>}
      {!canReadBilibili && <small className="author-runtime-muted">{label('enableBilibili')}</small>}
      <label className="author-runtime-field">
        <span>{label('interests')}</span>
        <textarea className="author-runtime-number" rows={4} maxLength={AUTONOMOUS_RESEARCH_LIMITS.interests * 181}
          value={interestsText} disabled={disabled} required onChange={event => changeInterests(event.currentTarget.value)} />
        <small className="author-runtime-muted">{label('interestsHint')}</small>
      </label>
      {prefillInterests && !interests.length && <div className="author-runtime-actions">
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={prefillInterests}>
          {label('useProfileInterests')}
        </Button>
      </div>}
      <label>
        <input type="checkbox" checked={draft.enabled} disabled={disabled}
          onChange={event => update({ ...draft, enabled: event.currentTarget.checked })} /> {label('scheduleEnabled')}
      </label>
      <small className="author-runtime-muted">{label('autonomousHint')}</small>
    </> : <TopicField value={draft.topic} change={topic => update({ ...draft, topic })} disabled={disabled} label={label} />}
    <label className="author-runtime-field">
      <span>{label('scheduleTime')}</span>
      <input type="time" className="author-runtime-number" value={draft.dailyTime} required disabled={disabled}
        onChange={event => update({ ...draft, dailyTime: event.currentTarget.value })} />
    </label>
    <div className="author-runtime-actions">
      <Button type="submit" variant="outline" size="sm" disabled={disabled || !draft.dailyTime || video && !canReadBilibili ||
        (autonomous ? !validInterests(interests) : !draft.topic.trim())}>
        {label('addSchedule')}
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={cancel} disabled={disabled}>{label('cancel')}</Button>
    </div>
  </form>
}

export interface AuthorResearchPanelProps {
  load: () => Promise<AuthorResearchState>
  start: (request: { topic: string; scheduleId?: string }) => Promise<unknown>
  stop: (id: string) => Promise<unknown>
  saveSchedule: (draft: ResearchScheduleDraft) => Promise<unknown>
  removeSchedule: (id: string, expectedRevision: number) => Promise<unknown>
  loadInterests?: () => Promise<string[]>
}

const inProgress = (receipt: ResearchReceipt) => receipt.status === 'running'
const parseInterests = (value: string) => value.split(/\r?\n/).map(topic => topic.trim()).filter(Boolean)
const validInterests = (interests: string[]) => interests.length > 0 && interests.length <= AUTONOMOUS_RESEARCH_LIMITS.interests &&
  interests.every(topic => topic.length <= 180)

function ResearchEvidence({ receipt, label }: { receipt: ResearchReceipt; label: Label }) {
  if (!receipt.sources?.length && !receipt.findings?.length) return null
  return <details className="author-runtime-entry">
    <summary>{label('readEvidence')}</summary>
    <ul>
      {receipt.sources.map((source, index) => <li key={`${source.sourceUrl}-${index}`}>
        <code>{source.sourceUrl}</code> · {label(source.coverage === 'ok' ? 'fullCoverage' : 'status.partial')}
        {source.subtitle && <p className="author-runtime-muted">
          {label('bilibili')} · P{source.subtitle.part}
          {source.subtitle.cid !== undefined && ` · CID ${source.subtitle.cid}`}
          {source.subtitle.language && ` · ${source.subtitle.language}`}
          {source.subtitle.kind && source.subtitle.kind !== 'unknown' && ` · ${source.subtitle.kind}`}
          { ` · ${source.subtitle.cueCount} ${label('subtitleCount')}`}
          {source.subtitle.code && ` · ${source.subtitle.code}`}
        </p>}
        <p className="author-runtime-muted">{source.locators.join(' · ')}</p>
      </li>)}
    </ul>
    {receipt.findings.map((finding, index) => <div key={`${finding.sourceId}-${index}`}>
      <strong>{finding.observation}</strong>
      {finding.writingUse && <p>{label('writingUse')} · {finding.writingUse}</p>}
      <small className="author-runtime-muted">{finding.sourceUrl} · {finding.locator}</small>
    </div>)}
    {receipt.kind === 'autonomous' && (receipt.status === 'completed' || receipt.status === 'partial') &&
      receipt.findings.length === 0 && <p className="author-runtime-muted">{label('noFindings')}</p>}
  </details>
}

export default function AuthorResearchPanel({
  load, start, stop, saveSchedule, removeSchedule, loadInterests, activity, openReceipts,
}: AuthorResearchPanelProps & {
  activity?: { receiptId: string | null; clearReceipt: () => void; openReferences: () => void }
  openReceipts?: () => void
}) {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN'
  const fallback = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label: Label = key => t(`writingWorkspace.research.${key}`, { defaultValue: labels[key][fallback] })
  const loadRef = useRef(load)
  const [state, setState] = useState<AuthorResearchState | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [loadError, setLoadError] = useState(false)
  const [actionError, setActionError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [manualTopic, setManualTopic] = useState('')
  const [draft, setDraft] = useState<ResearchScheduleDraft | null>(null)
  const [interestsText, setInterestsText] = useState('')
  const [receiptKind, setReceiptKind] = useState('')
  const runningOperation = useRef(false)

  useEffect(() => { loadRef.current = load }, [load])
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const pull = async () => {
      try {
        const next = await loadRef.current()
        if (!live) return
        setState(next)
        setLoadError(false)
        if (next.receipts.some(inProgress) ||
            next.settings.webAccess === 'scheduled' && next.schedules.some(schedule => schedule.enabled)) {
          timer = setTimeout(() => { void pull() }, 3000)
        }
      } catch {
        if (live) setLoadError(true)
      }
    }
    void pull()
    return () => { live = false; clearTimeout(timer) }
  }, [refresh])

  async function perform(operation: () => Promise<unknown>, onComplete?: () => void) {
    if (runningOperation.current) return
    runningOperation.current = true
    setBusy(true)
    setActionError(false)
    try {
      await operation()
      onComplete?.()
      setRefresh(value => value + 1)
    } catch {
      setActionError(true)
    } finally {
      runningOperation.current = false
      setBusy(false)
    }
  }

  const settings = state?.settings
  const searchAllowed = settings?.webAccess === 'search' || settings?.webAccess === 'scheduled'
  const scheduleAllowed = settings?.webAccess === 'scheduled'
  const running = Boolean(state?.receipts.some(inProgress))
  const timeZone = settings?.timeZone ?? 'UTC'
  const visibleReceipts = state?.receipts.filter(receipt => activity?.receiptId
    ? receipt.id === activity.receiptId : !receiptKind || receipt.kind === receiptKind) ?? []

  function runManual(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const topic = manualTopic.trim()
    if (searchAllowed && !running && topic) void perform(() => start({ topic }), () => setManualTopic(''))
  }

  function commitSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!scheduleAllowed || !draft?.dailyTime) return
    const autonomous = draft.kind === 'autonomous'
    const interests = parseInterests(interestsText)
    const topic = autonomous ? label('autonomous') : draft.topic.trim()
    if (!topic || (autonomous && !validInterests(interests))) return
    void perform(() => saveSchedule({ ...draft, topic, interests: autonomous ? interests : undefined }), () => setDraft(null))
  }

  return <section className="author-runtime-list w-full">
    <div className="author-runtime-heading">
      <h3>{label(activity ? 'receipts' : 'title')}</h3>
      <Button type="button" variant="ghost" size="icon" className="size-7" title={label('refresh')}
        aria-label={label('refresh')} onClick={() => setRefresh(value => value + 1)}>
        <RefreshCw size={14} aria-hidden="true" />
      </Button>
    </div>
    {!state && !loadError && <p role="status" className="author-runtime-muted">{label('loading')}</p>}
    {loadError && <p role="alert" className="author-runtime-error">{label('loadError')}</p>}
    {actionError && <p role="alert" className="author-runtime-error">{label('actionError')}</p>}
    {settings && state && <>
      {!activity && <>
      {searchAllowed
        ? <ResearchForm topic={manualTopic} changeTopic={setManualTopic} disabled={busy || running} label={label} submit={runManual} />
        : <p className="author-runtime-muted">{label('disabled')}</p>}

      <div className="author-runtime-heading">
        <h3>{label('schedule')}</h3>
        {scheduleAllowed && !draft && <Button type="button" variant="ghost" size="sm" disabled={busy}
          onClick={() => {
            setInterestsText('')
            setDraft({ topic: '', dailyTime: settings.windowStart, enabled: true, kind: 'fixed' })
          }}>
          <CalendarClock size={13} aria-hidden="true" />{label('newSchedule')}
        </Button>}
      </div>
      {scheduleAllowed
        ? <p className="author-runtime-muted">{label('scheduleWindow')} · {settings.windowStart}–{settings.windowEnd} ({timeZone})</p>
        : <p className="author-runtime-muted">{label('scheduleDisabled')}</p>}
      {state.autonomousBudget && state.schedules.some(schedule => schedule.kind === 'autonomous') &&
        <p className="author-runtime-muted">{label('autonomousBudget')} · {
          state.autonomousBudget.queriesToday}/{AUTONOMOUS_RESEARCH_LIMITS.queriesPerDay} · {
          state.autonomousBudget.queriesThisMonth}/{AUTONOMOUS_RESEARCH_LIMITS.queriesPerMonth}</p>}
      {draft && scheduleAllowed && <ScheduleForm draft={draft} update={setDraft}
        canReadBilibili={settings.sources?.includes('bilibili') === true}
        interestsText={interestsText} changeInterests={setInterestsText} disabled={busy} label={label}
        prefillInterests={loadInterests && (() => { void perform(async () => {
          const interests = await loadInterests()
          setInterestsText(current => current.trim() ? current : interests.slice(0, AUTONOMOUS_RESEARCH_LIMITS.interests).join('\n'))
        }) })}
        canAddAutonomous={!state.schedules.some(schedule => schedule.kind === 'autonomous')}
        submit={commitSchedule} cancel={() => setDraft(null)} />}
      {scheduleAllowed && !state.schedules.length && !draft && <p className="author-runtime-muted">{label('emptySchedules')}</p>}
      {state.schedules.map(schedule => <ScheduledTopic key={schedule.id} {...schedule} nextAt={schedule.nextAt}
        timeZone={timeZone} locale={locale} label={label}>
        {searchAllowed && <Button type="button" variant="outline" size="sm" disabled={busy || running ||
          (schedule.kind === 'autonomous' && (!scheduleAllowed || !schedule.enabled ||
            (state.autonomousBudget?.queriesToday ?? 0) >= AUTONOMOUS_RESEARCH_LIMITS.queriesPerDay))}
          onClick={() => void perform(() => start({ topic: schedule.topic, scheduleId: schedule.id }))}>
          <Play size={13} aria-hidden="true" />{label('runOnce')}
        </Button>}
        <Button type="button" variant="ghost" size="sm" disabled={busy || !scheduleAllowed}
          onClick={() => {
            setInterestsText(schedule.interests.join('\n'))
            setDraft({ ...schedule, expectedRevision: schedule.revision })
          }}>{label('edit')}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy || (!schedule.enabled && !scheduleAllowed)}
          onClick={() => void perform(() => saveSchedule({
            ...schedule, expectedRevision: schedule.revision, enabled: !schedule.enabled,
          }))}>
          {label(schedule.enabled ? 'pause' : 'enable')}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy}
          onClick={() => void perform(() => removeSchedule(schedule.id, schedule.revision), () => {
            setDraft(current => current?.id === schedule.id ? null : current)
          })}><Trash2 size={13} aria-hidden="true" />{label('remove')}</Button>
      </ScheduledTopic>)}
      </>}

      {!activity && (openReceipts ? <div className="author-runtime-actions">
        <Button type="button" variant="ghost" size="sm" onClick={openReceipts}>{label('receipts')}</Button>
      </div> : <h3>{label('receipts')}</h3>)}
      {activity && (activity.receiptId
        ? <div className="author-runtime-actions">
          <Button type="button" variant="outline" size="sm" onClick={activity.clearReceipt}>{label('clearReceipt')}</Button>
          <code title={activity.receiptId}>{activity.receiptId.slice(0, 8)}</code>
        </div>
        : <label className="author-runtime-field author-runtime-activity-research-filter">
          <span>{label('scheduleKind')}</span>
          <select className="author-runtime-number" value={receiptKind}
            onChange={event => setReceiptKind(event.currentTarget.value)}>
            <option value="">{label('allResearchTypes')}</option>
            <option value="fixed">{label('fixed')}</option>
            <option value="autonomous">{label('autonomous')}</option>
          </select>
        </label>)}
      {!openReceipts && !visibleReceipts.length && <p className="author-runtime-muted">{
        label(activity?.receiptId ? 'unmatchedReceipt' : state.receipts.length ? 'noMatchingType' : 'emptyReceipts')
      }</p>}
      {visibleReceipts.filter(receipt => !openReceipts || inProgress(receipt)).map(receipt => <article className="author-runtime-entry" key={receipt.id}>
        <header>
          <strong>{receipt.topic}</strong>
          <span className="author-runtime-status" data-status={receipt.status}>{label(`status.${receipt.status}`)}</span>
        </header>
        <div className="author-runtime-meta">
          <time dateTime={new Date(receipt.at).toISOString()}>{formatTime(receipt.at, locale, timeZone)}</time>
          {receipt.kind === 'autonomous' && <span>{label('autonomous')}</span>}
          {receipt.medium && <span>{label(receipt.medium)}</span>}
          <code title={receipt.id}>{receipt.id.slice(0, 8)}</code>
          {receipt.code && <code>{receipt.code}</code>}
        </div>
        {(receipt.readCount > 0 || receipt.unreadCount > 0) && <dl className="author-runtime-description">
          <dt>{label('sources')}</dt><dd>{receipt.readCount}</dd>
          <dt>{label('gaps')}</dt><dd>{receipt.unreadCount}</dd>
          {receipt.referenceIds.length > 0 && <><dt>{label('referenceCount')}</dt><dd>{receipt.referenceIds.length}</dd></>}
        </dl>}
        <ResearchEvidence receipt={receipt} label={label} />
        {activity && receipt.referenceIds.length > 0 && <div className="author-runtime-actions">
          <Button type="button" variant="ghost" size="sm" onClick={activity.openReferences}>{label('reviewReferences')}</Button>
        </div>}
        {inProgress(receipt) && <div className="author-runtime-actions">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void perform(() => stop(receipt.id))}>
            <Square size={13} aria-hidden="true" />{label('stop')}
          </Button>
        </div>}
      </article>)}
    </>}
  </section>
}
