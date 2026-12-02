import { useRef, useState } from 'react'
import { BookOpen, ChevronUp, ExternalLink, Mail, Reply } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type {
  AuthorBookRequestInput, AuthorConversationEvent, AuthorConversationEvidence, AuthorResourceRequestDecision, AuthorResourceRequestItem,
} from '../../shared/author-conversation'
import type { SourceUse } from '../../shared/author-experience'
import { ipc } from '../../services/ipc-client'
import './author-conversation-events.css'

const labels = {
  title: ['作者来信', 'Letter from the author', 'Письмо от автора'],
  request: ['资源申请', 'Resource request', 'Запрос ресурса'],
  question: ['请教', 'Question', 'Вопрос'],
  report: ['进度汇报', 'Progress report', 'Отчёт'],
  answer: ['你的回复', 'Your reply', 'Ваш ответ'],
  answered: ['已回复', 'Answered', 'Есть ответ'],
  unread: ['未读', 'Unread', 'Не прочитано'],
  read: ['标为已读', 'Mark as read', 'Отметить как прочитанное'],
  reply: ['回复', 'Reply', 'Ответить'],
  older: ['更早的来信', 'Earlier letters', 'Более ранние письма'],
  removed: ['来源已移除，来信内容不可用。', 'The source was removed. This letter is unavailable.', 'Источник удалён. Письмо недоступно.'],
  evidence: ['查看来源', 'Open source', 'Открыть источник'],
  activity: ['查看活动', 'View activity', 'Открыть активность'],
  pending: ['待处理', 'Pending', 'Ожидает решения'],
  granted: ['已同意', 'Granted', 'Одобрено'],
  declined: ['已拒绝', 'Declined', 'Отклонено'],
  expired: ['已过期', 'Expired', 'Истёк срок'],
  withdrawn: ['已撤回', 'Withdrawn', 'Отозвано'],
  book: ['阅读 TXT', 'Read a TXT book', 'Читать книгу TXT'],
  search: ['增加搜索次数', 'Additional searches', 'Дополнительный поиск'],
  video: ['增加视频尝试次数', 'Additional video attempts', 'Дополнительные попытки чтения видео'],
  work: ['独立作品样章', 'Independent story sample', 'Отдельный образец рассказа'],
  reading: ['阅读额度', 'Reading allowance', 'Лимит чтения'],
  budgetSearch: ['临时搜索额度', 'Temporary search allowance', 'Временный лимит поиска'],
  budgetVideo: ['临时视频额度', 'Temporary video allowance', 'Временный лимит видео'],
  budgetReading: ['临时阅读额度', 'Temporary reading allowance', 'Временный лимит чтения'],
  budgetModel: ['临时模型额度', 'Temporary model allowance', 'Временный лимит модели'],
  approveWork: ['同意并生成独立样章', 'Approve and create a standalone sample', 'Одобрить и создать отдельный образец'],
  openedWork: ['已保存到作品架', 'Saved to the author shelf', 'Сохранено на полке автора'],
  openWork: ['打开已批准的样章', 'Open the approved sample', 'Открыть одобренный образец'],
  createProject: ['建立独立书稿', 'Create a standalone book', 'Создать отдельную книгу'],
  projectCreated: ['书稿已建立', 'Book created', 'Книга создана'],
  remind: ['催办一次', 'Remind once', 'Напомнить один раз'],
  later: ['稍后提醒', 'Remind later', 'Напомнить позже'],
  dismissReminder: ['停止催办', 'Stop reminders', 'Выключить напоминания'],
  resumeReminder: ['恢复待办', 'Restore to pending', 'Вернуть в список'],
  snoozed: ['下次提醒', 'Reminder due', 'Следующее напоминание'],
  lastReminded: ['最近催办', 'Last reminder', 'Последнее напоминание'],
  delay: ['提醒间隔', 'Reminder delay', 'Задержка напоминания'],
  limit: ['催办过于频繁，请稍后再试。', 'A reminder was sent recently. Try again later.', 'Напоминание отправлено недавно. Повторите позже.'],
  expires: ['有效至', 'Valid until', 'Действует до'],
  resolve: ['同意所选', 'Grant selected', 'Одобрить выбранное'],
  decline: ['拒绝', 'Decline', 'Отклонить'],
  suppress: ['以后不再问', 'Decline and do not ask again', 'Отклонить и больше не спрашивать'],
  withdraw: ['撤回剩余额度', 'Withdraw remaining allowance', 'Отозвать оставшийся лимит'],
  pick: ['选择 TXT 并授权整本', 'Choose TXT and allow the whole book', 'Выбрать TXT и разрешить всю книгу'],
  usage: ['阅读资料用途', 'Reading material use', 'Использование книги'],
  private: ['仅供作者阅读', 'Private reading', 'Только для чтения'],
  trial: ['可用于试写', 'May be used in samples', 'Для пробных текстов'],
  writing: ['可用于正式写作', 'May be used in writing', 'Для написания рукописи'],
  remaining: ['剩余', 'Remaining', 'Осталось'],
  failed: ['操作未完成，请刷新后重试。', 'The action could not be completed. Refresh and try again.', 'Обновите список и повторите попытку.'],
} as const

type Labels = (key: keyof typeof labels) => string

export interface AuthorConversationCardProps {
  event: AuthorConversationEvent
  onRefresh: () => void | Promise<void>
  onReply: (event: AuthorConversationEvent) => void
  onRead: (id: string) => Promise<unknown>
  onDecide: (input: AuthorResourceRequestDecision) => Promise<unknown>
  onBook: (input: AuthorBookRequestInput) => Promise<unknown>
  onOpenSource?: (source: AuthorConversationEvidence) => void
  onOpenActivity?: (id: string) => void
  onReminder?: (input: import('../../shared/author-conversation').AuthorInboxReminderChange) => Promise<unknown>
  onApproveWork?: (input: { id: string; expectedRevision: number; itemId: string }) => Promise<unknown>
  onOpenWork?: () => void
}

export interface AuthorConversationEventsProps extends Omit<AuthorConversationCardProps, 'event'> {
  events: AuthorConversationEvent[]
  onLoadOlder?: () => void
  hasOlder?: boolean
}

function useLabels() {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label: Labels = key => t(`writingWorkspace.authorConversation.${key}`, { defaultValue: labels[key][language] })
  const time = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(at)
  return { label, time }
}

function videoLink(item: AuthorResourceRequestItem) {
  if (item.resource !== 'video' || !item.target) return null
  // Only link to the supported, public direct-video format. Leave other targets as text.
  return /^https:\/\/www\.bilibili\.com\/video\/BV[a-zA-Z0-9]{10}\/(?:\?p=[1-9][0-9]{0,3})?$/.test(item.target) ? item.target : null
}

export function AuthorConversationCard({
  event, onRead, onDecide, onBook, onRefresh, onReply, onOpenActivity, onOpenSource,
}: AuthorConversationCardProps) {
  const { label, time } = useLabels()
  const [selected, setSelected] = useState<string[] | null>(null)
  const [usage, setUsage] = useState<SourceUse>('private')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [rateLimit, setRateLimit] = useState(false)
  const [workSample, setWorkSample] = useState<string>()
  const [delay, setDelay] = useState<15 | 60 | 240 | 1440>(240)
  const [projectPath, setProjectPath] = useState<string>()
  const action = useRef(false)
  const request = event.request
  const extras = request?.items.filter(item => item.resource !== 'book' && item.resource !== 'work') ?? []
  const included = new Set(selected ?? extras.map(item => item.id))
  const pending = request?.status === 'pending' || event.kind === 'question' && !event.answered

  async function run(operation: () => Promise<unknown>) {
    if (action.current) return
    action.current = true
    setBusy(true)
    setError(false)
    setRateLimit(false)
    try {
      await operation()
      await onRefresh()
    } catch (failure) {
      if (String(failure).includes('AUTHOR_INBOX_REMINDER_RATE_LIMIT')) setRateLimit(true)
      else setError(true)
    } finally {
      action.current = false
      setBusy(false)
    }
  }

  function resolve(decision: AuthorResourceRequestDecision['decision'], itemIds?: string[], neverAskAgain?: boolean) {
    if (!request) return
    void run(() => onDecide({ id: request.id, expectedRevision: request.revision, decision, itemIds, neverAskAgain }))
  }

  function resourceLabel(item: AuthorResourceRequestItem) {
    if (item.resource === 'budget') {
      return label(item.budgetResource === 'video' ? 'budgetVideo' : item.budgetResource === 'reading' ? 'budgetReading'
        : item.budgetResource === 'model' ? 'budgetModel' : 'budgetSearch')
    }
    return item.resource === 'model' ? label('budgetModel') : label(item.resource)
  }

  return <article className="author-conversation-card" data-sender={event.sender} data-unread={event.readAt === null && !event.removed}>
    <header>
      <div className="author-conversation-heading">
        {event.sender === 'owner' ? <Reply size={15} aria-hidden="true" /> : <Mail size={15} aria-hidden="true" />}
        <strong>{event.topic ?? label(event.kind === 'observation' ? 'title' : event.kind === 'reply' ? 'answer' : event.kind)}</strong>
        {event.readAt === null && !event.removed && <small>{label('unread')}</small>}
        {event.answered && <small>{label('answered')}</small>}
      </div>
      <time dateTime={new Date(event.createdAt).toISOString()}>{time(event.createdAt)}</time>
    </header>
    {event.removed ? <p className="author-control-muted">{label('removed')}</p> : <>
      <p className="author-conversation-text">{event.text}</p>
      {event.evidence.length > 0 && <ul className="author-conversation-evidence">
        {event.evidence.map(source => <li key={JSON.stringify(source)}>
          {source.locator && <span>{source.locator}</span>}
          {onOpenSource && <button type="button" className="author-small-button" onClick={() => onOpenSource(source)}>
            <BookOpen size={12} aria-hidden="true" />{label('evidence')}
          </button>}
        </li>)}
      </ul>}
      {request && <section className="author-conversation-request" aria-label={label('request')}>
        <div className="author-conversation-heading">
          <strong>{label(request.status)}</strong>
          {request.status === 'pending' && <small>{label('expires')} {time(request.expiresAt)}</small>}
        </div>
        <ul className="author-conversation-request-items">
          {request.items.map(item => {
            const link = videoLink(item)
            const temporary = extras.includes(item)
            return <li key={item.id}>
              <div className="author-conversation-item-details">
                <label>
                  {request.status === 'pending' && temporary && <input type="checkbox"
                    checked={included.has(item.id)} disabled={busy}
                    onChange={event => {
                      if (event.currentTarget.checked) included.add(item.id)
                      else included.delete(item.id)
                      setSelected([...included])
                    }} />}
                  <span>{resourceLabel(item)}{temporary && ` × ${item.quantity}`}</span>
                </label>
                {link ? <a href={link} target="_blank" rel="noreferrer noopener" className="author-conversation-link">
                  <ExternalLink size={12} aria-hidden="true" />{link}
                </a> : item.target && <small>{item.target}</small>}
                {request.status === 'granted' && temporary && item.decision === 'granted' &&
                  <small>{label('remaining')} {item.remaining} · {label('expires')} {time(request.expiresAt)}</small>}
              </div>
              {request.status === 'pending' && item.resource === 'book' && <div className="author-conversation-actions">
                <select aria-label={label('usage')} value={usage} disabled={busy}
                  onChange={event => setUsage(event.currentTarget.value as SourceUse)}>
                  <option value="private">{label('private')}</option>
                  <option value="trial">{label('trial')}</option>
                  <option value="writing">{label('writing')}</option>
                </select>
                <button type="button" className="author-small-button" disabled={busy}
                  onClick={() => { void run(() => onBook({ id: request.id, expectedRevision: request.revision, itemId: item.id, usage })) }}>
                  {label('pick')}
                </button>
              </div>}
              {item.resource === 'work' && request.status === 'pending' && <button type="button" className="author-small-button" disabled={busy}
                onClick={() => { void run(() => ipc.invoke('author-core:proposal-approve', {
                  id: request.id, expectedRevision: request.revision, itemId: item.id,
                })) }}>{label('approveWork')}</button>}
              {item.resource === 'work' && request.status === 'granted' && item.workId && <>
                <small>{label('openedWork')}</small>
                {projectPath ? <small>{label('projectCreated')} · {projectPath}</small> : <>
                  <button type="button" className="author-small-button" disabled={busy} onClick={() => {
                    void run(async () => {
                      const sample = await ipc.invoke('author-core:shelf-history', item.workId!, 2)
                      setWorkSample(sample.revisions.find(revision => revision.revision === 1)?.text)
                    })
                  }}>{label('openWork')}</button>
                  {workSample && <button type="button" className="author-small-button" disabled={busy} onClick={() => {
                    void run(async () => {
                      const created = await ipc.invoke('author-core:proposal-project', request.id)
                      if (created) setProjectPath(created.path)
                    })
                  }}>{label('createProject')}</button>}
                </>}
                {workSample && <p className="author-conversation-text">{workSample}</p>}
              </>}
            </li>
          })}
        </ul>
        {request.status === 'pending' && <div className="author-conversation-actions">
          {extras.length > 0 && <button type="button" className="author-small-button" disabled={busy || !included.size}
            onClick={() => resolve('grant', [...included])}>{label('resolve')}</button>}
          <button type="button" className="author-small-button" disabled={busy} onClick={() => resolve('decline')}>{label('decline')}</button>
          <button type="button" className="author-small-button" disabled={busy}
            onClick={() => resolve('decline', undefined, true)}>{label('suppress')}</button>
        </div>}
        {request.status === 'granted' && extras.some(item => item.remaining > 0) && <button type="button"
          className="author-small-button" disabled={busy} onClick={() => resolve('withdraw')}>{label('withdraw')}</button>}
      </section>}
      {pending && <section className="author-conversation-actions">
        {event.reminder?.remindAt && <small>{label('snoozed')} {time(event.reminder.remindAt)}</small>}
        {event.reminder?.lastRemindedAt && <small>{label('lastReminded')} {time(event.reminder.lastRemindedAt)}</small>}
        {event.reminder?.dismissed || event.reminder?.remindAt ? <button type="button" className="author-small-button" disabled={busy}
          onClick={() => { void run(() => ipc.invoke('author-core:inbox-reminder', { eventId: event.id, action: 'resume' })) }}>
          {label('resumeReminder')}
        </button> : <>
          <button type="button" className="author-small-button" disabled={busy || event.reminder?.canRemind === false}
            onClick={() => { void run(() => ipc.invoke('author-core:inbox-reminder', { eventId: event.id, action: 'remind' })) }}>
            {label('remind')}
          </button>
          <select aria-label={label('delay')} value={delay} disabled={busy}
            onChange={change => setDelay(Number(change.currentTarget.value) as typeof delay)}>
            <option value={15}>15 min</option><option value={60}>1 h</option><option value={240}>4 h</option><option value={1440}>24 h</option>
          </select>
          <button type="button" className="author-small-button" disabled={busy}
            onClick={() => { void run(() => ipc.invoke('author-core:inbox-reminder', { eventId: event.id, action: 'later', delayMinutes: delay })) }}>
            {label('later')}
          </button>
          <button type="button" className="author-small-button" disabled={busy}
            onClick={() => { void run(() => ipc.invoke('author-core:inbox-reminder', { eventId: event.id, action: 'dismiss' })) }}>
            {label('dismissReminder')}
          </button>
        </>}
      </section>}
      {rateLimit && <p className="author-error" role="alert">{label('limit')}</p>}
      {error && <p className="author-error" role="alert">{label('failed')}</p>}
      {event.sender === 'author' && <footer className="author-conversation-actions">
        <button type="button" className="author-small-button" disabled={busy}
          onClick={() => { onReply(event); if (event.readAt === null) void run(() => onRead(event.id)) }}>
          <Reply size={13} aria-hidden="true" />{label('reply')}
        </button>
        {event.readAt === null && <button type="button" className="author-small-button" disabled={busy}
          onClick={() => { void run(() => onRead(event.id)) }}>{label('read')}</button>}
        {event.activityId && onOpenActivity && <button type="button" className="author-small-button"
          onClick={() => onOpenActivity(event.activityId!)}>{label('activity')}</button>}
      </footer>}
    </>}
  </article>
}

export default function AuthorConversationEvents({ events, onLoadOlder, hasOlder, ...actions }: AuthorConversationEventsProps) {
  const { label } = useLabels()
  if (!events.length && !hasOlder) return null
  return <section className="author-conversation-events" aria-label={label('title')}>
    {hasOlder && onLoadOlder && <button type="button" className="author-small-button" onClick={onLoadOlder}>
      <ChevronUp size={13} aria-hidden="true" />{label('older')}
    </button>}
    {[...events].sort((left, right) => left.createdAt - right.createdAt || left.sequence - right.sequence)
      .map(event => <AuthorConversationCard key={event.id} event={event} {...actions} />)}
  </section>
}
