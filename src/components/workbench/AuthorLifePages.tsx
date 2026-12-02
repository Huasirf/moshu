import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Activity, BookOpen, ChevronLeft, ChevronRight, Clock3, Frame, Mail, MessageCircle, RefreshCw, Settings2, StickyNote } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { AuthorConversationEvent } from '../../shared/author-conversation'
import type { AuthorDiaryEntry, AuthorDiarySettings } from '../../shared/author-life'
import { randomUUID } from '../../utils/id'
import { Button } from '../ui/Button'
import { AuthorConversationCard } from './AuthorConversationEvents'
import { useWakeCopy, useWakeReason } from './author-wake-copy'
import './author-life.css'

export type OpenAuthorActivity = (activityId?: string, sequence?: number) => void
export type OpenAuthorReading = (sourceId: string, noteId?: string) => void

const labels = {
  home: ['大肥鱼的窝', 'Big Fat Fish’s home', 'Дом Большой Рыбы'],
  chat: ['跟她说话', 'Talk to her', 'Поговорить'],
  wake: ['现在叫醒', 'Wake her now', 'Разбудить сейчас'],
  waking: ['正在唤醒…', 'Waking her…', 'Пробуждение…'],
  woke: ['已开始自主活动。', 'An independent activity has started.', 'Началось самостоятельное занятие.'],
  wakeBusy: ['她已经在做事。可在学习活动中查看。', 'She is already busy. View her activity in the log.', 'Она уже занята. Посмотрите журнал.'],
  wakeWaiting: ['已登记叫醒。她会在可以活动时开始。', 'Wake queued until she can act.', 'Пробуждение поставлено в очередь.'],
  wakeUnavailable: ['现在无法开始自主活动，请查看自主权限和可用资料。', 'Could not start an activity. Check autonomy permissions and available sources.', 'Проверьте разрешения и доступные материалы.'],
  running: ['正在活动', 'Active', 'Занята'],
  idle: ['等待活动', 'Waiting for activity', 'Ожидает занятия'],
  paused: ['自主活动已暂停', 'Autonomy paused', 'Самостоятельная работа приостановлена'],
  pause: ['暂停自主活动', 'Pause autonomy', 'Приостановить работу'],
  resume: ['恢复自主活动', 'Resume autonomy', 'Возобновить работу'],
  asleep: ['暂不在活动时段', 'Outside activity hours', 'Вне времени активности'],
  next: ['下次检查', 'Next check', 'Следующая проверка'],
  latestShare: ['她最近的分享', 'Her latest share', 'Недавний рассказ'],
  noShare: ['她还没有在主对话中分享，想聊时可以去找她。', 'She has yet to share anything in your chat. You can talk to her whenever you like.', 'Она пока ничем не поделилась. Вы можете поговорить с ней.'],
  activity: ['学习活动', 'Learning activity', 'История обучения'],
  visits: ['最近访问', 'Recent visits', 'Недавние посещения'],
  noVisits: ['还没有可以查看的访问记录。', 'There are no recorded visits yet.', 'Посещений пока нет.'],
  origin: ['查看来源', 'View source', 'Открыть источник'],
  sharingSettings: ['设置主动分享', 'Sharing settings', 'Настройки рассказов'],
  inbox: ['信箱', 'Inbox', 'Почта'],
  pending: ['待我处理', 'For my attention', 'Требуют внимания'],
  snoozed: ['稍后提醒', 'Snoozed', 'Отложенные'],
  newWork: ['发起作品提案', 'Start a work proposal', 'Предложить произведение'],
  newBudget: ['发起临时额度申请', 'Start a temporary allowance request', 'Запросить временный лимит'],
  proposalTopic: ['申请主题', 'Proposal topic', 'Тема запроса'],
  proposalResource: ['临时额度类型', 'Temporary allowance', 'Временный лимит'],
  proposalQuantity: ['次数', 'Uses', 'Количество'],
  proposalAdd: ['加入信箱', 'Add to inbox', 'Добавить в почту'],
  cancel: ['取消', 'Cancel', 'Отмена'],
  proposalLimit: ['今天已有这类申请，可在信箱继续处理。', 'This type already has a request for today. Continue in the inbox.', 'Запрос этого типа уже есть на сегодня. Его можно открыть в почте.'],
  noPending: ['目前没有新的申请或请教。', 'There are no requests or questions to resolve.', 'Нет новых запросов или вопросов.'],
  diary: ['她的日记', 'Her diary', 'Её дневник'],
  notes: ['便条', 'Notes', 'Заметки'],
  works: ['作品', 'Works', 'Произведения'],
  diaryToday: ['今天', 'Today', 'Сегодня'],
  using: ['使用模型', 'Model', 'Модель'],
  writtenAt: ['写于', 'Written at', 'Написано'],
  diaryDate: ['日记日期', 'Diary date', 'Дата дневника'],
  diarySettings: ['日记设置', 'Diary settings', 'Настройки дневника'],
  diaryTime: ['每日书写时间', 'Daily writing time', 'Время записи'],
  diaryVisible: ['在日记页显示正文', 'Show entries on this page', 'Показывать записи на этой странице'],
  diaryEnabled: ['允许每天写日记', 'Write a daily diary entry', 'Писать дневник каждый день'],
  diaryHidden: ['日记正文已隐藏。', 'The diary text is hidden.', 'Текст дневника скрыт.'],
  diaryMissing: ['这一天还没有日记。', 'There is no diary entry for this date.', 'За этот день записи нет.'],
  diaryWriting: ['她正在写今天的日记。', 'She is writing today’s entry.', 'Она пишет сегодняшнюю запись.'],
  diaryPending: ['这篇日记待写。', 'This entry is pending.', 'Запись ожидает написания.'],
  diaryRetry: ['重试写作', 'Retry writing', 'Повторить запись'],
  diaryWrite: ['现在写一篇', 'Write now', 'Написать сейчас'],
  diaryBackfill: ['补写这一天', 'Write for this date', 'Написать за этот день'],
  diaryNoModel: ['配置日常模型后即可写日记。', 'Configure a daily model to write diary entries.', 'Настройте модель для дневника.'],
  diaryOff: ['每日写作已关闭。', 'Daily diary writing is paused.', 'Ежедневные записи отключены.'],
  older: ['加载更早记录', 'Load older records', 'Загрузить предыдущие записи'],
  all: ['全部', 'All', 'Все'],
  general: ['主动分享', 'Shares', 'Рассказы'],
  request: ['资源申请', 'Requests', 'Запросы'],
  question: ['请教', 'Questions', 'Вопросы'],
  report: ['进度汇报', 'Progress reports', 'Отчёты'],
  reply: ['回复', 'Reply', 'Ответить'],
  replyLabel: ['填写回复', 'Write a reply', 'Написать ответ'],
  replySend: ['发送回复', 'Send reply', 'Отправить ответ'],
  answer: ['你的回复', 'Your reply', 'Ваш ответ'],
  answered: ['已回复', 'Answered', 'Есть ответ'],
  unread: ['未读', 'Unread', 'Не прочитано'],
  inboxEmpty: ['这个列表还没有来信。', 'There are no letters in this view.', 'В этом списке пока нет писем.'],
  inboxSelect: ['选择一封来信查看。', 'Select a letter to read.', 'Выберите письмо для чтения.'],
  settings: ['自主设置', 'Autonomy settings', 'Самостоятельность'],
  configure: ['配置模型', 'Configure model', 'Настроить модель'],
  save: ['保存设置', 'Save settings', 'Сохранить настройки'],
  saved: ['设置已保存。', 'Settings saved.', 'Настройки сохранены.'],
  load: ['正在读取…', 'Loading…', 'Загрузка…'],
  failed: ['暂时无法读取，请刷新重试。', 'Could not load the data. Refresh to retry.', 'Не удалось загрузить данные. Повторите попытку.'],
  actionFailed: ['操作未完成，请刷新后重试。', 'The action did not complete. Refresh and try again.', 'Обновите страницу и повторите попытку.'],
  refresh: ['刷新', 'Refresh', 'Обновить'],
} as const

function useLabels() {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const index = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label = (key: keyof typeof labels) => t(`writingWorkspace.authorLife.${key}`, { defaultValue: labels[key][index] })
  const time = (at: number, timeZone?: string) => new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'short', timeZone,
  }).format(at)
  return { label, time }
}

function isPending(event: AuthorConversationEvent) {
  return !event.removed && (event.request?.status === 'pending' || event.kind === 'question' && !event.answered)
}

function errorCodeMessage(code: string | null | undefined) {
  return code && /^[\w-]{1,100}$/.test(code) ? ` (${code})` : ''
}

interface HomeProps {
  onConfigure: () => void
  openChat: () => void
  openDiary: () => void
  openInbox: (id?: string) => void
  openActivity: OpenAuthorActivity
  openWakeActivity?: OpenAuthorActivity
  openSettings?: () => void
  openSharingSettings?: () => void
  openShelf?: (kind: 'note' | 'work') => void
}

export function AuthorLifeHome({
  onConfigure, openChat, openDiary, openInbox, openActivity, openWakeActivity = openActivity, openSettings, openSharingSettings, openShelf,
}: HomeProps) {
  const { label, time } = useLabels()
  const { text: wakeText } = useWakeCopy()
  const reason = useWakeReason()
  const [state, setState] = useState<Awaited<ReturnType<typeof loadHome>>>()
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState(false)
  const [notice, setNotice] = useState('')
  const [waking, setWaking] = useState(false)
  const [lastWakeId, setLastWakeId] = useState<string>()
  const wakeRequestId = useRef<string | undefined>(undefined)
  const wakeLock = useRef(false)

  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const next = await loadHome()
        if (live) {
          setState(next)
          setError(false)
        }
      } catch {
        if (live) setError(true)
      } finally {
        if (live) timer = setTimeout(() => { void poll() }, 8000)
      }
    }
    void poll()
    return () => { live = false; clearTimeout(timer) }
  }, [refresh])

  async function wake() {
    if (wakeLock.current) return
    wakeLock.current = true
    setWaking(true)
    setNotice('')
    try {
      wakeRequestId.current ??= randomUUID()
      const result = await ipc.invoke('author-core:wake', { requestId: wakeRequestId.current })
      setLastWakeId(wakeRequestId.current)
      wakeRequestId.current = undefined
      setNotice([label(result.status === 'started' ? 'woke' : result.status === 'waiting' ? 'wakeWaiting'
        : result.status === 'busy' ? 'wakeBusy' : 'wakeUnavailable'), reason(result.code)].filter(Boolean).join(' · '))
      setRefresh(value => value + 1)
    } catch {
      setNotice(label('actionFailed'))
    } finally {
      wakeLock.current = false
      setWaking(false)
    }
  }

  const events = state?.conversation.events ?? []
  const share = events.find(event => event.kind === 'observation' && event.sender === 'author' && !event.removed)
  const pending = state?.pending.events ?? []
  const autonomy = state?.autonomy
  const active = autonomy?.activeId
  const latestWake = state?.wake.recent.find(run => run.requestId === lastWakeId) ??
    state?.wake.recent.find(run => !run.appointmentId && (run.status === 'waiting' || run.status === 'running'))
  const isWaiting = latestWake?.status === 'waiting'
  const wakeState = active ? 'running' : autonomy?.policy.enabled ? autonomy.suspended ? 'asleep' : 'idle' : 'paused'
  return <section className="author-life author-life-home" aria-label={label('home')}>
    <section className="author-life-hero">
      <div className="author-life-hero-copy">
        <h2>{label('home')}</h2>
        <div className="author-life-actions">
          <Button size="sm" type="button" onClick={openChat}><MessageCircle size={15} aria-hidden="true" />{label('chat')}</Button>
          <Button size="sm" type="button" variant="outline" disabled={waking || isWaiting || !state?.wake.ready || !state.wake.settings.manualEnabled}
            onClick={() => { void wake() }}><Clock3 size={15} aria-hidden="true" />{label(waking ? 'waking' : 'wake')}</Button>
          {state && !state.wake.ready && <Button size="sm" type="button" variant="ghost" onClick={onConfigure}>{label('configure')}</Button>}
        </div>
        {error && <p className="author-life-error" role="alert">{label('failed')}</p>}
        {!state && !error && <p role="status">{label('load')}</p>}
        {autonomy && <div className="author-life-actions author-life-meta">
          {active ? <button type="button" className="author-life-link" onClick={() => openWakeActivity(active)}>{label(wakeState)}</button>
            : <span>{label(wakeState)}</span>}
          {autonomy.nextAt && <span>{label('next')} <time dateTime={new Date(autonomy.nextAt).toISOString()}>{time(autonomy.nextAt)}</time></span>}
          {openSettings && <button type="button" className="author-life-link" onClick={openSettings}>{label('settings')}</button>}
        </div>}
        {latestWake ? <div className="author-life-actions author-life-meta" role="status">
          <span>{wakeText(latestWake.status)} {reason(latestWake.code)}</span>
          {latestWake.activityId && <button type="button" className="author-life-link"
            onClick={() => openWakeActivity(latestWake.activityId)}>{wakeText('live')}</button>}
        </div> : notice && <p className="author-life-meta" role="status">{notice}</p>}
        <section className="author-life-share" aria-label={label('latestShare')}>
          <h3>{label('latestShare')}</h3>
          {share ? <>
            <blockquote>{share.text}</blockquote>
            <div className="author-life-actions author-life-meta">
              <time dateTime={new Date(share.createdAt).toISOString()}>{time(share.createdAt)}</time>
              {share.activityId && <button type="button" className="author-life-link"
                onClick={() => openActivity(share.activityId)}>{label('origin')}</button>}
            </div>
          </> : state && <div className="author-life-actions">
            <p>{label('noShare')}</p>
            {openSharingSettings && <button type="button" className="author-life-link"
              onClick={openSharingSettings}>{label('sharingSettings')}</button>}
          </div>}
        </section>
      </div>
      <figure className="author-life-illustration">
        <img src={`${import.meta.env.BASE_URL}author-home/fish.jpg`} alt="" width="1024" height="1024" />
        <figcaption><a href="https://github.com/mochi-fish/dsh-fish/blob/c5aea790697ce4ff3259022d8eb672e8643fecf3/media/fish.jpg"
          target="_blank" rel="noreferrer">大肥鱼 · dsh-fish</a></figcaption>
      </figure>
    </section>
    {openShelf && <div className="author-life-actions">
      <Button type="button" size="sm" variant="outline" onClick={() => openShelf('note')}><StickyNote size={14} aria-hidden="true" />{label('notes')}</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => openShelf('work')}><Frame size={14} aria-hidden="true" />{label('works')}</Button>
    </div>}
    <div className="author-life-columns">
      <section className="author-life-card">
        <div className="author-life-heading"><h3>{label('visits')}</h3>
          <Button type="button" size="sm" variant="ghost" onClick={() => openActivity()}><Activity size={14} aria-hidden="true" />{label('activity')}</Button>
        </div>
        {state && (state.visits.items.length ? <ul className="author-life-list">
          {state.visits.items.map(visit => <li key={`${visit.activityId}:${visit.seq}`}>
            <button type="button" className="author-life-list-button" onClick={() => openActivity(visit.activityId, visit.seq)}>
              <strong>{visit.title}</strong><small>{time(visit.at)}</small>
              {visit.notes[0] && <span className="author-life-preview">{visit.notes[0].text}</span>}
            </button>
          </li>)}
        </ul> : <p className="author-life-meta">{label('noVisits')}</p>)}
      </section>
      <section className="author-life-card">
        <div className="author-life-heading"><h3>{label('pending')}</h3>
          <div className="author-life-actions">
            <Button type="button" size="sm" variant="ghost" onClick={openDiary}><BookOpen size={14} aria-hidden="true" />{label('diary')}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => openInbox()}><Mail size={14} aria-hidden="true" />{label('inbox')}</Button>
          </div>
        </div>
        {state && (pending.length ? <ul className="author-life-list">
          {pending.map(event => <li key={event.id}>
            <button type="button" className="author-life-list-button" onClick={() => openInbox(event.id)}>
              <strong>{event.topic ?? label(event.kind === 'request' ? 'request' : 'question')}</strong>
              <small>{time(event.createdAt)}</small>
            </button>
          </li>)}
        </ul> : <p className="author-life-meta">{label('noPending')}</p>)}
      </section>
    </div>
  </section>
}

async function loadHome() {
  const [wake, autonomy, visits, conversation, pending] = await Promise.all([
    ipc.invoke('author-core:wake-prefs-get'), ipc.invoke('author-core:autonomy-get'),
    ipc.invoke('author-core:visit-page', { limit: 3 }), ipc.invoke('author-core:main-thread-page', { limit: 40 }),
    ipc.invoke('author-core:main-thread-page', { limit: 3, inbox: 'pending' }),
  ])
  return { wake, autonomy, visits, conversation, pending }
}

const loadDiary = (before?: string) => ipc.invoke('author-core:diary-page', { before, limit: 30 })

function offsetDay(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function AuthorLifeDiary({ openSettings }: { openSettings: () => void }) {
  const { label, time } = useLabels()
  const [page, setPage] = useState<Awaited<ReturnType<typeof loadDiary>>>()
  const [day, setDay] = useState('')
  const [selectedEntry, setSelectedEntry] = useState<AuthorDiaryEntry | null>()
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [entryError, setEntryError] = useState(false)
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  const lock = useRef(false)
  const selectedDay = day || page?.today || ''

  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const next = await loadDiary()
        if (live) {
          setPage(next)
          setLoadError(false)
        }
      } catch {
        if (live) setLoadError(true)
      } finally {
        if (live) timer = setTimeout(() => { void poll() }, 10000)
      }
    }
    void poll()
    return () => { live = false; clearTimeout(timer) }
  }, [refresh])

  useEffect(() => {
    if (!day || day === page?.today || page?.entries.some(entry => entry.day === day)) return
    let active = true
    setEntryError(false)
    void loadDiary(offsetDay(day, 1)).then(result => {
      if (active) setSelectedEntry(result.entries.find(entry => entry.day === day) ?? null)
    }, () => {
      if (active) setEntryError(true)
    })
    return () => { active = false }
  }, [day, page])

  function chooseDay(value: string) {
    if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || page && value > page.today)) return
    setSelectedEntry(undefined)
    setDay(value)
  }

  async function run(action: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setNotice('')
    try {
      await action()
      setRefresh(value => value + 1)
    } catch { setNotice(label('actionFailed')) }
    finally {
      lock.current = false
      setBusy(false)
    }
  }

  const entry = page?.entries.find(item => item.day === selectedDay) ??
    (selectedEntry?.day === selectedDay ? selectedEntry : null)
  const loadingEntry = !!page && day !== '' && day !== page.today && !entry && selectedEntry === undefined && !entryError
  const dateControls = Boolean(page && selectedDay)
  return <section className="author-life" aria-label={label('diary')}>
    <div className="author-life-heading"><h2>{label('diary')}</h2>
      <div className="author-life-actions">
        <Button type="button" size="sm" variant="ghost" onClick={openSettings}><Settings2 size={14} aria-hidden="true" />{label('diarySettings')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setRefresh(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />{label('refresh')}</Button>
      </div>
    </div>
    {loadError && <p className="author-life-error" role="alert">{label('failed')}</p>}
    {!page && !loadError && <p role="status">{label('load')}</p>}
    {page && <div className="author-life-columns author-life-reader">
      <aside className="author-life-card">
        <label className="author-life-field"><span>{label('diaryDate')}</span>
          <input type="date" value={selectedDay} max={page.today} onChange={event => chooseDay(event.currentTarget.value)} />
        </label>
        <div className="author-life-actions author-life-date-actions">
          <button type="button" className="author-small-button" disabled={!dateControls} aria-label={dateControls ? offsetDay(selectedDay, -1) : undefined}
            onClick={() => chooseDay(offsetDay(selectedDay, -1))}><ChevronLeft size={15} /></button>
          <Button type="button" variant="outline" size="sm" onClick={() => chooseDay('')}>{label('diaryToday')}</Button>
          <button type="button" className="author-small-button" disabled={!dateControls || selectedDay >= page.today}
            aria-label={dateControls ? offsetDay(selectedDay, 1) : undefined} onClick={() => chooseDay(offsetDay(selectedDay, 1))}><ChevronRight size={15} /></button>
        </div>
        {page.entries.length > 0 && <ul className="author-life-list">
          {page.entries.slice(0, 10).map(item => <li key={item.day}><button type="button" className="author-life-list-button"
            aria-current={selectedDay === item.day ? 'date' : undefined} onClick={() => chooseDay(item.day)}>
            <span>{item.day}</span>{item.status !== 'written' && <small>{label('diaryPending')}</small>}
          </button></li>)}
        </ul>}
      </aside>
      <article className="author-life-card author-life-entry" aria-live="polite">
        <h3>{selectedDay}</h3>
        {entryError && <p role="alert" className="author-life-error">{label('failed')}</p>}
        {entry?.status === 'written'
          ? <>
              <p className="author-life-entry-text">{entry.text ?? label('diaryHidden')}</p>
              <p className="author-life-meta">
                {entry.writtenAt !== null && <>{label('writtenAt')} <time dateTime={new Date(entry.writtenAt).toISOString()}>{time(entry.writtenAt, page.timeZone)}</time></>}
                {entry.model && <> · {label('using')} {entry.model}</>}
              </p>
            </>
          : <p>{label(loadingEntry ? 'load' : entry?.status === 'writing' ? 'diaryWriting' : entry?.status === 'pending' ? 'diaryPending' : 'diaryMissing')}
              {errorCodeMessage(entry?.code)}</p>}
        {!page.enabled && <p className="author-life-meta">{label('diaryOff')}</p>}
        {page.enabled && !page.ready && <p className="author-life-meta">{label('diaryNoModel')}</p>}
        {page.enabled && page.ready && !loadingEntry && entry?.status !== 'written' && <Button type="button" size="sm"
          disabled={busy || entry?.status === 'writing'} onClick={() => { void run(async () => {
            const next = await ipc.invoke('author-core:diary-write', { day: selectedDay })
            setPage(current => current ? { ...current, entries: [next, ...current.entries.filter(item => item.day !== next.day)] } : current)
          }) }}>{label(entry ? 'diaryRetry' : selectedDay === page.today ? 'diaryWrite' : 'diaryBackfill')}</Button>}
      </article>
    </div>}
    {notice && <p role="status" className="author-life-meta">{notice}</p>}
  </section>
}

export function AuthorDiaryPermissions() {
  const { label } = useLabels()
  const [settings, setSettings] = useState<AuthorDiarySettings>()
  const [timeZone, setTimeZone] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<'saved' | 'failed' | 'actionFailed'>()
  useEffect(() => {
    let live = true
    void ipc.invoke('author-core:diary-page', { limit: 1 }).then(page => {
      if (live) { setSettings(page.settings); setTimeZone(page.timeZone) }
    }, () => { if (live) setResult('failed') })
    return () => { live = false }
  }, [])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!settings || busy) return
    setBusy(true)
    try {
      setSettings(await ipc.invoke('author-core:diary-settings', settings))
      setResult('saved')
    } catch { setResult('actionFailed') }
    finally { setBusy(false) }
  }
  return <section className="author-control-card">
    <h3>{label('diarySettings')}</h3>
    {settings && <form className="author-life-settings" onSubmit={event => { void save(event) }}>
      <label className="author-life-field"><span>{label('diaryTime')} · {timeZone}</span>
        <input type="time" required disabled={busy} value={settings.time}
          onChange={event => setSettings({ ...settings, time: event.currentTarget.value })} />
      </label>
      <label className="author-life-checkbox">
        <input type="checkbox" checked={settings.visible} disabled={busy}
          onChange={event => setSettings({ ...settings, visible: event.currentTarget.checked })} />{label('diaryVisible')}
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={busy}>{label('save')}</Button>
    </form>}
    {result && <p role={result === 'saved' ? 'status' : 'alert'}>{label(result)}</p>}
  </section>
}

interface InboxProps {
  initialEventId?: string
  initialEventNonce?: number
  openActivity: OpenAuthorActivity
  openReading: OpenAuthorReading
  openChat: () => void
}

const inboxModes = ['pending', 'snoozed', 'all', 'request', 'question', 'report', 'general'] as const
type InboxMode = typeof inboxModes[number]

function matchesInbox(event: AuthorConversationEvent, mode: InboxMode) {
  if (event.sender !== 'author') return false
  if (mode === 'all') return true
  if (mode === 'pending') return isPending(event) && !event.reminder?.dismissed && (!event.reminder?.remindAt || event.reminder.remindAt <= Date.now())
  if (mode === 'snoozed') return isPending(event) && !event.reminder?.dismissed && Boolean(event.reminder?.remindAt && event.reminder.remindAt > Date.now())
  return event.kind === (mode === 'general' ? 'observation' : mode)
}

function uniqueEvents(events: AuthorConversationEvent[]) {
  return [...new Map(events.map(event => [event.id, event])).values()]
    .sort((left, right) => right.sequence - left.sequence)
}

export function AuthorLifeInbox({ initialEventId, initialEventNonce, openActivity, openReading, openChat }: InboxProps) {
  const { label, time } = useLabels()
  const [mode, setMode] = useState<InboxMode>(initialEventId ? 'all' : 'pending')
  const [pendingCount, setPendingCount] = useState(0)
  const [proposal, setProposal] = useState<'work' | 'budget'>()
  const [proposalTopic, setProposalTopic] = useState('')
  const [proposalResource, setProposalResource] = useState<'search' | 'video' | 'reading' | 'model'>('search')
  const [proposalQuantity, setProposalQuantity] = useState(1)
  const [proposalLimit, setProposalLimit] = useState(false)
  const [events, setEvents] = useState<AuthorConversationEvent[]>()
  const [cursor, setCursor] = useState<number | null>(null)
  const [selected, setSelected] = useState(initialEventId)
  const [replying, setReplying] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [replyError, setReplyError] = useState(false)
  const loadLock = useRef(false)
  const replyLock = useRef(false)
  const initialSelection = useRef<HTMLButtonElement>(null)
  const replyAttempt = useRef<{ id: string; text: string; requestId: string } | undefined>(undefined)

  const reload = useCallback(async (detailId = selected) => {
    const [page, detail] = await Promise.all([
      ipc.invoke('author-core:main-thread-page', { limit: 70, inbox: mode === 'general' ? 'observation' : mode }),
      detailId ? ipc.invoke('author-core:main-thread-event', detailId) : null,
    ])
    setEvents(current => uniqueEvents([...current ?? [], ...page.events, ...(detail ? [detail] : [])]))
    setPendingCount(page.pending ?? 0)
    if (!events?.length) setCursor(page.nextBeforeSequence)
    setError(false)
  }, [events?.length, mode, selected])

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    async function poll(first = false) {
      try {
        const page = await ipc.invoke('author-core:main-thread-page', { limit: 70, inbox: mode === 'general' ? 'observation' : mode })
        if (!alive) return
        setEvents(current => uniqueEvents([...current ?? [], ...page.events]))
        if (first) setCursor(page.nextBeforeSequence)
        setPendingCount(page.pending ?? 0)
        setError(false)
      } catch {
        if (alive) setError(true)
      } finally {
        if (alive) timer = setTimeout(() => { void poll() }, 8000)
      }
    }
    void poll(true)
    return () => { alive = false; clearTimeout(timer) }
  }, [mode])

  useEffect(() => {
    if (!initialEventId) return
    let live = true
    setSelected(initialEventId)
    setMode('all')
    setReplying(false)
    setText('')
    setReplyError(false)
    replyAttempt.current = undefined
    void ipc.invoke('author-core:main-thread-event', initialEventId).then(event => {
      if (live && event) setEvents(current => uniqueEvents([...current ?? [], event]))
      else if (live) setError(true)
    }, () => { if (live) setError(true) })
    return () => { live = false }
  }, [initialEventId, initialEventNonce])

  async function loadOlder() {
    if (loadLock.current || cursor === null) return
    loadLock.current = true
    setBusy(true)
    try {
      const page = await ipc.invoke('author-core:main-thread-page', {
        beforeSequence: cursor, limit: 60, inbox: mode === 'general' ? 'observation' : mode,
      })
      setEvents(current => uniqueEvents([...current ?? [], ...page.events]))
      setCursor(page.nextBeforeSequence)
      setError(false)
    } catch { setError(true) }
    finally { loadLock.current = false; setBusy(false) }
  }

  function pick(id: string | undefined) {
    setSelected(id)
    setReplying(false)
    setText('')
    setReplyError(false)
    replyAttempt.current = undefined
  }

  async function send(event: FormEvent, id: string) {
    event.preventDefault()
    const answer = text.trim()
    if (!answer || replyLock.current) return
    replyLock.current = true
    setReplyError(false)
    setBusy(true)
    try {
      if (replyAttempt.current?.id !== id || replyAttempt.current.text !== answer) {
        replyAttempt.current = { id, text: answer, requestId: randomUUID() }
      }
      const sent = await ipc.invoke('author-core:main-thread-reply', {
        eventId: id, requestId: replyAttempt.current.requestId, text: answer,
      })
      setEvents(current => uniqueEvents([
        ...(current ?? []).map(item => item.id === id ? { ...item, answered: true, readAt: item.readAt ?? sent.createdAt,
          replies: [...item.replies ?? [], { id: sent.id, text: sent.text, createdAt: sent.createdAt }] } : item),
      ]))
      setText('')
      setReplying(false)
      replyAttempt.current = undefined
    } catch { setReplyError(true) }
    finally { replyLock.current = false; setBusy(false) }
  }

  async function submitProposal(event: FormEvent) {
    event.preventDefault()
    if (!proposal || busy || !proposalTopic.trim()) return
    setBusy(true)
    setProposalLimit(false)
    try {
      const proposed = await ipc.invoke('author-core:proposal-start', {
        requestId: randomUUID(), kind: proposal, topic: proposalTopic.trim(),
        ...(proposal === 'budget' ? { budgetResource: proposalResource, quantity: proposalQuantity } : {}),
      })
      if (!proposed) { setProposalLimit(true); return }
      setEvents(current => uniqueEvents([...current ?? [], proposed]))
      setProposal(undefined)
      setProposalTopic('')
      setMode('request')
      pick(proposed.id)
    } catch { setError(true) } finally { setBusy(false) }
  }

  const visible = (events ?? []).filter(event => matchesInbox(event, mode))
  const selectedEvent = selected ? events?.find(event => event.id === selected && event.sender === 'author') : visible[0]
  const answers = selectedEvent?.replies
  useEffect(() => {
    if (initialEventId && selectedEvent?.id === initialEventId) {
      initialSelection.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [initialEventId, initialEventNonce, selectedEvent?.id])
  return <section className="author-life" aria-label={label('inbox')}>
    <div className="author-life-heading"><h2>{label('inbox')}</h2>
      <div className="author-life-actions">
        <Button type="button" size="sm" variant="ghost" onClick={() => { setProposal('work'); setProposalLimit(false) }}>{label('newWork')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setProposal('budget'); setProposalLimit(false) }}>{label('newBudget')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={openChat}><MessageCircle size={14} aria-hidden="true" />{label('chat')}</Button>
      </div>
    </div>
    {proposal && <form className="author-life-card author-life-settings" onSubmit={event => { void submitProposal(event) }}>
      <label className="author-life-field"><span>{label('proposalTopic')}</span>
        <input value={proposalTopic} onChange={event => setProposalTopic(event.currentTarget.value)} maxLength={120} required disabled={busy} /></label>
      {proposal === 'budget' && <>
        <label className="author-life-field"><span>{label('proposalResource')}</span>
          <select value={proposalResource} onChange={event => setProposalResource(event.currentTarget.value as typeof proposalResource)} disabled={busy}>
            <option value="search">搜索</option><option value="video">视频</option><option value="reading">阅读</option><option value="model">模型调用</option>
          </select>
        </label>
        <label className="author-life-field"><span>{label('proposalQuantity')}</span>
          <input type="number" min={1} max={proposalResource === 'search' ? 3 : proposalResource === 'video' ? 2 : proposalResource === 'reading' ? 4 : 8}
            value={proposalQuantity} onChange={event => setProposalQuantity(Number(event.currentTarget.value))} disabled={busy} />
        </label>
      </>}
      {proposalLimit && <p role="status">{label('proposalLimit')}</p>}
      <div className="author-life-actions">
        <Button type="submit" size="sm" disabled={busy || !proposalTopic.trim()}>{label('proposalAdd')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setProposal(undefined)}>{label('cancel')}</Button>
      </div>
    </form>}
    <nav className="author-life-tabs" aria-label={label('inbox')}>
      {inboxModes.map(value => <button type="button" key={value} aria-pressed={mode === value} disabled={busy}
        onClick={() => { setMode(value); pick(undefined) }}>{label(value)}{value === 'pending' && pendingCount > 0 ? ` (${pendingCount})` : ''}</button>)}
    </nav>
    {error && <div className="author-life-actions"><p className="author-life-error" role="alert">{label('failed')}</p>
      <Button type="button" variant="outline" size="sm" onClick={() => { void reload().catch(() => setError(true)) }}>{label('refresh')}</Button></div>}
    {!events && !error && <p role="status">{label('load')}</p>}
    {events && <div className="author-life-columns author-life-reader">
      <aside className="author-life-card">
        {visible.length ? <ul className="author-life-list">
          {visible.map(event => <li key={event.id}>
            <button type="button" className="author-life-list-button" disabled={busy} aria-current={event.id === selectedEvent?.id}
              ref={event.id === initialEventId ? initialSelection : undefined}
              onClick={() => pick(event.id)}>
              <strong>{event.topic ?? label(event.request ? 'request' : event.kind === 'question' ? 'question' : event.kind === 'report' ? 'report' : 'general')}</strong>
              <small>{time(event.createdAt)}{event.readAt === null && !event.removed && ` · ${label('unread')}`}
                {event.answered && ` · ${label('answered')}`}</small>
            </button>
          </li>)}
        </ul> : <p className="author-life-meta">{label('inboxEmpty')}</p>}
        {cursor !== null && <Button type="button" size="sm" variant="outline" disabled={busy}
          onClick={() => { void loadOlder() }}>{label('older')}</Button>}
      </aside>
      <div className="author-life-inbox-detail">
        {selectedEvent ? <>
          <AuthorConversationCard key={selectedEvent.id} event={selectedEvent} onRefresh={async () => {
            await reload(selectedEvent.id)
            setSelected(selectedEvent.id)
          }}
            onRead={id => ipc.invoke('author-core:main-thread-read', id)}
            onDecide={input => ipc.invoke('author-core:request-decide', input)}
            onBook={input => ipc.invoke('author-core:request-book', input)}
            onReply={() => { setSelected(selectedEvent.id); setReplying(true) }} onOpenActivity={openActivity}
            onOpenSource={source => {
              if (source.sourceId && source.noteId) openReading(source.sourceId, source.noteId)
              else if (selectedEvent.activityId) openActivity(selectedEvent.activityId)
            }} />
          {answers?.map(answer => <article className="author-life-card" key={answer.id}>
            <div className="author-life-heading"><h3>{label('answer')}</h3>
              <time className="author-life-meta" dateTime={new Date(answer.createdAt).toISOString()}>{time(answer.createdAt)}</time></div>
            <p className="author-life-entry-text">{answer.text}</p>
          </article>)}
          {replying && <form className="author-life-card author-life-settings" onSubmit={event => { void send(event, selectedEvent.id) }}>
            <label className="author-life-field"><span>{label('replyLabel')}</span>
              <textarea value={text} rows={4} maxLength={1500} required disabled={busy}
                onChange={event => setText(event.currentTarget.value)} /></label>
            {replyError && <p className="author-life-error" role="alert">{label('actionFailed')}</p>}
            <Button type="submit" size="sm" disabled={busy || !text.trim()}>{label('replySend')}</Button>
          </form>}
        </> : <p className="author-life-meta">{label('inboxSelect')}</p>}
      </div>
    </div>}
  </section>
}
