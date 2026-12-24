import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type {
  AuthorConversationAppend, AuthorConversationEvent, AuthorConversationEvidence, AuthorConversationPage,
  AuthorConversationPageQuery, AuthorQuotaResource, AuthorResourceRequest, AuthorResourceRequestDecision,
  AuthorResourceRequestItem, AuthorRequestStatus, AuthorInboxReminder, AuthorInboxReminderChange,
} from '../../src/shared/author-conversation'
import type { AuthorGrowthObservation } from '../../src/shared/author-growth'
import type { AuthorLifeReplyInput } from '../../src/shared/author-life'

export const authorConversationTables = {
  author_conversation_events: 'sequence id authorId eventKey kind day at readAt text topic evidence activityId replyToEventId removed',
  author_resource_requests: 'id authorId day purposeKey status revision requestedAt expiresAt resolvedAt decisionKey cooldownUntil items',
  author_resource_usage: 'authorId operationId resource target requestId itemId usedAt',
  author_inbox_reminders: 'authorId eventId remindAt lastRemindedAt dismissed reminderCount',
} as const

const schema = `
  CREATE TABLE IF NOT EXISTS author_conversation_events (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, authorId TEXT NOT NULL,
    eventKey TEXT NOT NULL, kind TEXT NOT NULL, day TEXT NOT NULL, at INTEGER NOT NULL, readAt INTEGER,
    text TEXT NOT NULL, topic TEXT, evidence TEXT NOT NULL, activityId TEXT, replyToEventId TEXT,
    removed INTEGER NOT NULL DEFAULT 0, UNIQUE(authorId, eventKey)
  );
  CREATE INDEX IF NOT EXISTS author_conversation_events_by_author ON author_conversation_events(authorId, sequence);
  CREATE INDEX IF NOT EXISTS author_conversation_events_by_day ON author_conversation_events(authorId, day, kind);
  CREATE INDEX IF NOT EXISTS author_conversation_events_by_reply ON author_conversation_events(authorId, replyToEventId, kind);
  CREATE TABLE IF NOT EXISTS author_resource_requests (
    id TEXT PRIMARY KEY REFERENCES author_conversation_events(id) ON DELETE CASCADE,
    authorId TEXT NOT NULL, day TEXT NOT NULL, purposeKey TEXT NOT NULL, status TEXT NOT NULL,
    revision INTEGER NOT NULL, requestedAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, resolvedAt INTEGER,
    decisionKey TEXT, cooldownUntil INTEGER, items TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS author_resource_requests_by_day ON author_resource_requests(authorId, day, status, expiresAt);
  CREATE INDEX IF NOT EXISTS author_resource_requests_by_purpose ON author_resource_requests(authorId, purposeKey, status, cooldownUntil);
  CREATE TABLE IF NOT EXISTS author_resource_usage (
    authorId TEXT NOT NULL, operationId TEXT NOT NULL, resource TEXT NOT NULL, target TEXT,
    requestId TEXT NOT NULL REFERENCES author_resource_requests(id), itemId TEXT NOT NULL, usedAt INTEGER NOT NULL,
    PRIMARY KEY(authorId, resource, operationId)
  );
  CREATE TABLE IF NOT EXISTS author_inbox_reminders (
    authorId TEXT NOT NULL, eventId TEXT NOT NULL REFERENCES author_conversation_events(id) ON DELETE CASCADE,
    remindAt INTEGER, lastRemindedAt INTEGER, dismissed INTEGER NOT NULL DEFAULT 0,
    reminderCount INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(authorId, eventId)
  );
  CREATE INDEX IF NOT EXISTS author_inbox_due ON author_inbox_reminders(authorId, remindAt);
`

const DAY_MS = 86_400_000
const idPattern = /^[\w.:/-]{1,180}$/
const limits = { book: 1, work: 1, budget: 8, search: 3, video: 2, reading: 4, model: 8 } as const
const inboxModes = ['all', 'pending', 'snoozed', 'request', 'question', 'report', 'observation']
const pendingFilter = `(e.kind = 'request' AND EXISTS (
  SELECT 1 FROM author_resource_requests r WHERE r.id = e.id AND r.authorId = e.authorId AND r.status = 'pending' AND r.expiresAt > @at
) OR e.kind = 'question' AND NOT EXISTS (
  SELECT 1 FROM author_conversation_events a WHERE a.authorId = e.authorId AND a.kind = 'reply' AND a.replyToEventId = e.id AND a.removed = 0
))`
const activeInbox = `e.removed = 0 AND ${pendingFilter} AND coalesce(n.dismissed, 0) = 0`
const joinReminders = 'LEFT JOIN author_inbox_reminders n ON n.authorId = e.authorId AND n.eventId = e.id'
const reminderDelay = 60 * 60_000
const reminderGap = 6 * reminderDelay
const reminderLimits = [15, 60, 240, 1440]
const reminderMax = 1
const proactiveEventPrefix = 'proactive:'
type ProactiveMailPolicy = { enabled: boolean; dailyLimit: number; quietHours: number }
const defaultTimeZone = 'Asia/Shanghai'
const hash = (items: unknown[]) => createHash('sha256').update(JSON.stringify(items)).digest('hex')

type EventRow = Pick<AuthorConversationEvent, 'id' | 'sequence' | 'kind' | 'text' | 'readAt'> & {
  at: number
  topic: string | null
  evidence: string
  activityId: string | null
  replyToEventId: string | null
  removed: number
}

type RequestRow = Omit<AuthorResourceRequest, 'items'> & {
  items: string
  decisionKey: string | null
}

function invalid(): never {
  throw new Error('AUTHOR_CONVERSATION_INVALID_REQUEST')
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value)
}

function clean(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
    Array.from(value).some(character => {
      const code = character.charCodeAt(0)
      return code < 32 && code !== 9 && code !== 10 && code !== 13 || code === 127
    })) invalid()
  return value.trim()
}

function optionalText(value: unknown, max: number) {
  return value === undefined ? undefined : clean(value, max)
}

function time(at: number) {
  if (!Number.isSafeInteger(at) || at < 0 || at >= 8_000_000_000_000_000) invalid()
  return at
}

function dayFormatter(timeZone: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
}

export function authorConversationDay(at = Date.now(), timeZone = defaultTimeZone) {
  return dayFormatter(timeZone).format(time(at))
}

export function authorProactiveUsage(db: Database.Database, authorId: string, day: string) {
  const hasTable = (table: string) =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table))
  const sources: string[] = []
  if (hasTable('author_growth_observations')) {
    sources.push('SELECT day, at FROM author_growth_observations WHERE authorId = @authorId AND notified = 1')
  }
  if (hasTable('author_conversation_events')) {
    sources.push("SELECT day, at FROM author_conversation_events WHERE authorId = @authorId AND eventKey GLOB 'proactive:*'")
  }
  if (!sources.length) return { today: 0, latest: null }
  return db.prepare(`SELECT count(CASE WHEN day = @day THEN 1 END) AS today, max(at) AS latest
    FROM (${sources.join(' UNION ALL ')})`).get({ authorId, day }) as { today: number; latest: number | null }
}

function endOfDay(at: number, format: Intl.DateTimeFormat, day: string) {
  let start = at
  let end = at + 2 * DAY_MS
  while (end - start > 1) {
    const mid = Math.floor((start + end) / 2)
    if (format.format(mid) === day) start = mid
    else end = mid
  }
  return end
}

function cleanEvidence(input: AuthorConversationEvidence[] = []): AuthorConversationEvidence[] {
  if (!Array.isArray(input) || input.length > 12) invalid()
  return input.map(item => {
    if (!item || ![item.sourceId, item.noteId, item.referenceId].some(validId) ||
      [item.sourceId, item.noteId, item.referenceId].some(id => id !== undefined && !validId(id)) ||
      (item.revision !== undefined && (!Number.isSafeInteger(item.revision) || item.revision < 1))) invalid()
    return {
      sourceId: item.sourceId, noteId: item.noteId, referenceId: item.referenceId,
      revision: item.revision, locator: optionalText(item.locator, 350),
    }
  })
}

function cleanItems(draft: NonNullable<AuthorConversationAppend['request']>): AuthorResourceRequestItem[] {
  if (!Array.isArray(draft.items) || draft.items.length < 1 || draft.items.length > 3) invalid()
  const resources = new Set<string>()
  return draft.items.map((item, index) => {
    if (!item || !Object.hasOwn(limits, item.resource) || resources.has(item.resource)) invalid()
    resources.add(item.resource)
    const quantity = item.quantity ?? 1
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > limits[item.resource]) invalid()
    if (item.resource === 'budget' ? (!item.budgetResource || !['search', 'video', 'reading', 'model'].includes(item.budgetResource) ||
      quantity > limits[item.budgetResource]) : item.budgetResource !== undefined) invalid()
    let target = optionalText(item.target, 240)
    if (target && (/[\r\n\t]/u.test(target) || /(?:\b[a-z]:[\\/]|file:\/\/|^\\\\)/iu.test(target))) invalid()
    if ((item.resource === 'video' || item.resource === 'budget' && item.budgetResource === 'video') && target) {
      let url: URL
      try { url = new URL(target) } catch { return invalid() }
      const bvid = /^\/video\/(BV[a-zA-Z0-9]{10})\/?$/.exec(url.pathname)?.[1]
      const parts = url.searchParams.getAll('p')
      if (url.protocol !== 'https:' || !['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'].includes(url.hostname) ||
        url.username || url.password || (url.port && url.port !== '443') || !bvid || parts.length > 1 ||
        (parts.length && !/^[1-9][0-9]{0,3}$/.test(parts[0]))) invalid()
      const part = Number(parts[0] ?? '1')
      target = `https://www.bilibili.com/video/${bvid}/${part === 1 ? '' : '?p=' + part}`
    } else if (target && /^(?:https?:|ftp:|javascript:|data:)/iu.test(target)) {
      invalid()
    }
    return { id: 'item-' + (index + 1), resource: item.resource, quantity, target, budgetResource: item.budgetResource,
      decision: 'pending', remaining: 0 }
  })
}

export class AuthorConversationRepository {
  readonly threadId: string

  constructor(private readonly db: Database.Database, private readonly authorId: string) {
    if (!validId(authorId)) invalid()
    this.threadId = 'persona-main-' + hash([authorId]).slice(0, 20)
    db.exec(schema)
    const columns = db.pragma('table_info(author_inbox_reminders)') as Array<{ name: string }>
    if (!columns.some(column => column.name === 'reminderCount')) {
      db.exec('ALTER TABLE author_inbox_reminders ADD COLUMN reminderCount INTEGER NOT NULL DEFAULT 0')
    }
  }

  private event(id: string) {
    return this.db.prepare('SELECT * FROM author_conversation_events WHERE authorId = ? AND id = ?')
      .get(this.authorId, id) as EventRow | undefined
  }

  private request(id: string) {
    return this.db.prepare('SELECT * FROM author_resource_requests WHERE authorId = ? AND id = ?')
      .get(this.authorId, id) as RequestRow | undefined
  }

  private view(row: EventRow, at: number, includeReplies = false): AuthorConversationEvent {
    const request = row.kind === 'request' ? this.request(row.id) : undefined
    const status = request && this.requestStatus(request, at)
    const answered = row.kind === 'question' && Boolean(this.db.prepare(`SELECT 1 FROM author_conversation_events
      WHERE authorId = ? AND replyToEventId = ? AND kind = 'reply' AND removed = 0 LIMIT 1`).get(this.authorId, row.id))
    const state = !row.removed && (row.kind === 'question' || row.kind === 'request')
      ? this.db.prepare(`SELECT remindAt, lastRemindedAt, dismissed, reminderCount FROM author_inbox_reminders WHERE authorId = ? AND eventId = ?`)
        .get(this.authorId, row.id) as (Omit<AuthorInboxReminder, 'dismissed' | 'canRemind'> & { dismissed: number }) | undefined : undefined
    const replies = includeReplies && !row.removed && row.kind !== 'reply'
      ? this.db.prepare(`SELECT id, text, at AS createdAt FROM author_conversation_events WHERE authorId = ? AND replyToEventId = ?
          AND kind = 'reply' AND removed = 0 ORDER BY sequence DESC LIMIT 50`).all(this.authorId, row.id) as AuthorConversationEvent['replies']
      : undefined
    return {
      id: row.id, threadId: this.threadId, sequence: row.sequence, kind: row.kind, sender: row.kind === 'reply' ? 'owner' : 'author',
      text: row.text, topic: row.topic ?? undefined, evidence: JSON.parse(row.evidence) as AuthorConversationEvidence[],
      activityId: row.activityId ?? undefined, replyToEventId: row.replyToEventId ?? undefined,
      createdAt: row.at, readAt: row.readAt, ...(row.removed ? { removed: true } : {}),
      ...(row.kind === 'question' ? { answered } : {}),
      ...(state ? { reminder: {
        ...state, dismissed: Boolean(state.dismissed),
        canRemind: state.reminderCount < reminderMax && (!state.lastRemindedAt || state.lastRemindedAt <= at - reminderDelay),
      } } : {}),
      ...(replies ? { replies: replies.reverse() } : {}),
      ...(request && status && { request: {
        id: request.id, day: request.day, purposeKey: request.purposeKey, status, revision: request.revision,
        items: (JSON.parse(request.items) as AuthorResourceRequestItem[]).map(item =>
          status === 'granted' && request.expiresAt > at ? item : { ...item, remaining: 0 }),
        expiresAt: request.expiresAt, resolvedAt: request.resolvedAt,
      } }),
    }
  }

  private requestStatus(request: RequestRow, at: number): AuthorRequestStatus {
    if (request.expiresAt > at || (request.status !== 'pending' && request.status !== 'granted')) return request.status
    if (request.status === 'granted' && (JSON.parse(request.items) as AuthorResourceRequestItem[]).some(item =>
      (item.resource === 'book' || item.resource === 'work') && item.decision === 'granted')) return 'granted'
    return 'expired'
  }

  get(id: string, at = Date.now(), includeReplies = false): AuthorConversationEvent | null {
    if (!validId(id)) invalid()
    const row = this.event(id)
    return row ? this.view(row, time(at), includeReplies) : null
  }

  page(input: AuthorConversationPageQuery = {}, at = Date.now()): AuthorConversationPage {
    const { beforeSequence, limit = 30, inbox } = input ?? {}
    if ((beforeSequence !== undefined && (!Number.isSafeInteger(beforeSequence) || beforeSequence < 1)) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || inbox !== undefined && !inboxModes.includes(inbox)) invalid()
    const query = { author: this.authorId, before: beforeSequence ?? Number.MAX_SAFE_INTEGER, limit: limit + 1,
      inbox: inbox ?? null, at: time(at) }
    const rows = this.db.prepare(`SELECT e.* FROM author_conversation_events e ${joinReminders}
      WHERE e.authorId = @author AND e.sequence < @before AND (
        @inbox IS NULL OR (@inbox = 'all' AND e.kind <> 'reply') OR
        (@inbox = 'pending' AND ${activeInbox} AND coalesce(n.remindAt, 0) <= @at) OR
        (@inbox = 'snoozed' AND ${activeInbox} AND n.remindAt > @at) OR e.kind = @inbox
      )
      ORDER BY e.sequence DESC LIMIT @limit`).all(query) as EventRow[]
    return {
      threadId: this.threadId, events: rows.slice(0, limit).map(row => this.view(row, at, Boolean(inbox))),
      nextBeforeSequence: rows.length > limit ? rows[limit - 1].sequence : null, unread: this.unreadCount(),
      ...(inbox ? { pending: this.db.prepare(`SELECT count(*) FROM author_conversation_events e ${joinReminders}
        WHERE e.authorId = @author AND ${activeInbox} AND coalesce(n.remindAt, 0) <= @at`)
        .pluck().get({ author: this.authorId, at }) as number } : {}),
    }
  }

  reminder(input: AuthorInboxReminderChange, at = Date.now()) {
    if (!input || !validId(input.eventId) || !['later', 'remind', 'dismiss', 'resume'].includes(input.action) ||
      input.delayMinutes !== undefined && (input.action !== 'later' || !reminderLimits.includes(input.delayMinutes))) invalid()
    return this.db.transaction(() => {
      const now = time(at)
      if (!this.db.prepare(`SELECT 1 FROM author_conversation_events e
        WHERE e.authorId = @author AND e.id = @id AND e.removed = 0 AND ${pendingFilter}`)
        .get({ author: this.authorId, id: input.eventId, at: now })) throw new Error('AUTHOR_CONVERSATION_REQUEST_CLOSED')
      const current = this.db.prepare(`SELECT lastRemindedAt, reminderCount FROM author_inbox_reminders
        WHERE authorId = ? AND eventId = ?`).get(this.authorId, input.eventId) as
        { lastRemindedAt: number | null; reminderCount: number } | undefined
      if (input.action === 'remind') {
        const global = this.db.prepare(`SELECT max(lastRemindedAt) FROM author_inbox_reminders
          WHERE authorId = ?`).pluck().get(this.authorId) as number | null
        if ((current?.reminderCount ?? 0) >= reminderMax || current?.lastRemindedAt && current.lastRemindedAt > now - reminderDelay ||
          global && global > now - reminderDelay) throw new Error('AUTHOR_INBOX_REMINDER_RATE_LIMIT')
      }
      const remindAt = input.action === 'later' ? now + (input.delayMinutes ?? 240) * 60_000 : null
      const dismissed = input.action === 'dismiss'
      const count = input.action === 'later' ? 0 : (current?.reminderCount ?? 0) + Number(input.action === 'remind')
      const last = input.action === 'remind' ? now : current?.lastRemindedAt ?? null
      this.db.prepare(`INSERT INTO author_inbox_reminders(authorId,eventId,remindAt,lastRemindedAt,dismissed,reminderCount)
        VALUES(?,?,?,?,?,?) ON CONFLICT(authorId,eventId) DO UPDATE SET remindAt=excluded.remindAt,
        lastRemindedAt=excluded.lastRemindedAt,dismissed=excluded.dismissed,reminderCount=excluded.reminderCount`)
        .run(this.authorId, input.eventId, remindAt, last, Number(dismissed), count)
      return this.get(input.eventId, at)!
    }).immediate()
  }

  dueReminder(at = Date.now()) {
    return this.db.transaction(() => {
      const now = time(at)
      const id = this.db.prepare(`SELECT e.id FROM author_conversation_events e ${joinReminders}
        WHERE e.authorId = @author AND ${activeInbox} AND coalesce(n.remindAt, e.at + @gap) <= @at
          AND coalesce(n.reminderCount, 0) < @max AND (n.lastRemindedAt IS NULL OR n.lastRemindedAt <= @at - @gap) AND NOT EXISTS (
            SELECT 1 FROM author_inbox_reminders b WHERE b.authorId = e.authorId AND b.lastRemindedAt > @at - @gap
          )
        ORDER BY coalesce(n.remindAt, e.at + @gap), e.sequence LIMIT 1`)
        .pluck().get({ author: this.authorId, at: now, gap: reminderGap, max: reminderMax }) as string | undefined
      if (!id) return null
      this.db.prepare(`INSERT INTO author_inbox_reminders(authorId,eventId,lastRemindedAt,reminderCount) VALUES(?,?,?,1)
        ON CONFLICT(authorId,eventId) DO UPDATE SET remindAt=NULL,lastRemindedAt=excluded.lastRemindedAt,
        reminderCount=author_inbox_reminders.reminderCount+1`).run(this.authorId, id, now)
      return this.get(id, now)
    }).immediate()
  }

  unreadCount() {
    return this.db.prepare(`SELECT count(*) FROM author_conversation_events WHERE authorId = ? AND readAt IS NULL AND removed = 0`)
      .pluck().get(this.authorId) as number
  }

  markRead(id: string, at = Date.now()) {
    if (!validId(id)) invalid()
    return this.db.transaction(() => {
      const changed = this.db.prepare(`UPDATE author_conversation_events SET readAt = coalesce(readAt, ?)
        WHERE authorId = ? AND id = ? AND removed = 0`).run(time(at), this.authorId, id)
      if (!changed.changes) throw new Error('AUTHOR_CONVERSATION_EVENT_NOT_FOUND')
      if (this.hasLegacyGrowth()) {
        this.db.prepare(`UPDATE author_growth_observations SET readAt = coalesce(readAt, ?)
          WHERE authorId = ? AND id = ? AND notified = 1`).run(at, this.authorId, id)
      }
      return this.get(id, at)!
    }).immediate()
  }

  append(input: AuthorConversationAppend): AuthorConversationEvent | null {
    if (!input || !['observation', 'request', 'question', 'report', 'reply'].includes(input.kind) ||
      Boolean(input.request) !== (input.kind === 'request') ||
      [input.activityId, input.replyToEventId].some(id => id !== undefined && !validId(id))) invalid()
    const key = clean(input.key, 256)
    if (key.startsWith(proactiveEventPrefix)) invalid()
    const text = clean(input.text, 1_500)
    const topic = optionalText(input.topic, 180)
    const evidence = cleanEvidence(input.evidence)
    const at = time(input.at ?? Date.now())
    const format = dayFormatter(input.timeZone ?? defaultTimeZone)
    const day = format.format(at)
    const id = hash([this.authorId, key])
    const draft = input.request
    const purposeKey = draft ? clean(draft.purposeKey, 180).normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ') : undefined
    const items = draft ? cleanItems(draft) : undefined
    const requestLimit = items?.every(item => item.resource === 'book' || item.resource === 'work')
      ? at + 7 * DAY_MS : endOfDay(at, format, day)
    const expiresAt = draft ? Math.min(requestLimit, time(draft.expiresAt ?? requestLimit)) : at
    if (draft && expiresAt <= at) invalid()
    return this.db.transaction(() => {
      const previous = this.get(id, at)
      if (previous) return previous
      const inReplyTo = input.replyToEventId ? this.event(input.replyToEventId) : undefined
      if (input.replyToEventId && (!inReplyTo || inReplyTo.removed)) throw new Error('AUTHOR_CONVERSATION_EVENT_NOT_FOUND')
      if (purposeKey && items) {
        const pending = this.db.prepare(`SELECT id FROM author_resource_requests
          WHERE authorId = ? AND purposeKey = ? AND status = 'pending' AND expiresAt > ?
          ORDER BY requestedAt DESC LIMIT 1`).pluck().get(this.authorId, purposeKey, at) as string | undefined
        if (pending) {
          const row = this.event(pending)!
          const merged = [...new Map(
        [...JSON.parse(row.evidence) as AuthorConversationEvidence[], ...evidence].map(item => [JSON.stringify(item), item]),
          ).values()].slice(0, 12)
          this.db.prepare('UPDATE author_conversation_events SET evidence = ? WHERE id = ?').run(JSON.stringify(merged), pending)
          return this.get(pending, at)
        }
        const suppressed = this.db.prepare(`SELECT 1 FROM author_resource_requests
          WHERE authorId = ? AND purposeKey = ? AND cooldownUntil > ? LIMIT 1`).get(this.authorId, purposeKey, at)
        if (suppressed) return null
      }
      const separateRequest = items?.find(item => item.resource === 'work' || item.resource === 'budget')?.resource
      if (input.kind !== 'reply' && this.db.prepare(`SELECT 1 FROM author_conversation_events e
        WHERE e.authorId = @author AND e.day = @day AND e.kind = @kind AND (@kind <> 'request' OR
          @type = coalesce((SELECT json_extract(i.value, '$.resource') FROM author_resource_requests r, json_each(r.items) i
            WHERE r.id = e.id AND json_extract(i.value, '$.resource') IN ('work', 'budget') LIMIT 1), 'resource')) LIMIT 1`)
        .get({ author: this.authorId, day, kind: input.kind, type: separateRequest ?? 'resource' })) return null
      this.db.prepare(`INSERT INTO author_conversation_events
        (id, authorId, eventKey, kind, day, at, readAt, text, topic, evidence, activityId, replyToEventId)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, this.authorId, key, input.kind, day, at, input.kind === 'reply' ? at : null, text, topic ?? null, JSON.stringify(evidence),
          input.activityId ?? null, input.replyToEventId ?? null)
      if (purposeKey && items) {
        this.db.prepare(`INSERT INTO author_resource_requests
          (id, authorId, day, purposeKey, status, revision, requestedAt, expiresAt, items)
          VALUES (?, ?, ?, ?, 'pending', 1, ?, ?, ?)`).run(id, this.authorId, day, purposeKey, at, expiresAt, JSON.stringify(items))
      }
      return this.get(id, at)
    }).immediate()
  }

  canAppendProactive(timeZone: string, policy: ProactiveMailPolicy, at = Date.now()): boolean {
    if (!policy.enabled || policy.dailyLimit <= 0) return false
    const sent = authorProactiveUsage(this.db, this.authorId, authorConversationDay(at, timeZone))
    return sent.today < policy.dailyLimit && (sent.latest === null || at - sent.latest >= policy.quietHours * 3_600_000)
  }

  appendProactive(input: {
    activityId: string; text: string; topic?: string; evidence: AuthorConversationEvidence[]; timeZone: string; at?: number
  }, policy: ProactiveMailPolicy): AuthorConversationEvent | null {
    if (!validId(input.activityId)) invalid()
    const text = clean(input.text, 1_500)
    const topic = optionalText(input.topic, 180)
    const evidence = cleanEvidence(input.evidence)
    const at = time(input.at ?? Date.now())
    const day = authorConversationDay(at, input.timeZone)
    const key = proactiveEventPrefix + input.activityId
    const id = hash([this.authorId, key])
    return this.db.transaction(() => {
      if (this.event(id) || !this.canAppendProactive(input.timeZone, policy, at)) return null
      this.db.prepare(`INSERT INTO author_conversation_events
        (id, authorId, eventKey, kind, day, at, text, topic, evidence, activityId)
        VALUES (?, ?, ?, 'observation', ?, ?, ?, ?, ?, ?)`)
        .run(id, this.authorId, key, day, at, text, topic ?? null, JSON.stringify(evidence), input.activityId)
      return this.get(id, at)
    }).immediate()
  }

  reply(input: AuthorLifeReplyInput, at = Date.now()): AuthorConversationEvent {
    if (!input || !validId(input.eventId) || !validId(input.requestId)) invalid()
    const text = clean(input.text, 1500)
    return this.db.transaction(() => {
      const key = 'owner-reply:' + input.requestId
      const previous = this.get(hash([this.authorId, key]), at)
      if (previous) {
        if (previous.replyToEventId !== input.eventId || previous.text !== text) {
          throw new Error('AUTHOR_CONVERSATION_REPLY_CONFLICT')
        }
        return previous
      }
      const target = this.event(input.eventId)
      if (!target || target.removed || target.kind === 'reply') throw new Error('AUTHOR_CONVERSATION_EVENT_NOT_FOUND')
      const response = this.append({ key, kind: 'reply', text, replyToEventId: input.eventId, at })!
      this.markRead(input.eventId, at)
      return response
    }).immediate()
  }

  attachLegacyActivity(id: string, activityId?: string, question?: string, reportNext?: string) {
    if (!validId(id) || activityId !== undefined && !validId(activityId)) invalid()
    return this.db.transaction(() => {
      this.importLegacy()
      const source = this.event(id)
      if (!source || source.removed) return null
      if (activityId) this.db.prepare(`UPDATE author_conversation_events SET activityId = coalesce(activityId, ?)
        WHERE authorId = ? AND id = ?`).run(activityId, this.authorId, id)
      if ((question || reportNext) && source.kind === 'observation') {
        const content = question ? clean(question, 140) : '接下来，我想' + clean(reportNext, 140)
        this.db.prepare(`UPDATE author_conversation_events SET kind = ?, text = ?
          WHERE authorId = ? AND id = ?`).run(question ? 'question' : 'report',
          source.text.slice(0, 1300) + '\n\n' + content, this.authorId, id)
      }
      return this.get(id)
    }).immediate()
  }

  resolve(input: AuthorResourceRequestDecision, options: {
    bookBindings?: Readonly<Record<string, string>>
    bindBook?: (item: AuthorResourceRequestItem) => string
    bindWork?: (item: AuthorResourceRequestItem) => { workId: string; chapterCount: number }
    at?: number
  } = {}) {
    if (!input || !validId(input.id) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1 ||
      !['grant', 'decline', 'withdraw'].includes(input.decision) ||
      (input.itemIds !== undefined && (!Array.isArray(input.itemIds) || !input.itemIds.length || input.itemIds.length > 3 ||
        input.itemIds.some(id => !validId(id)) || input.decision !== 'grant')) ||
      (input.neverAskAgain !== undefined && (typeof input.neverAskAgain !== 'boolean' || input.decision !== 'decline'))) invalid()
    const at = time(options.at ?? Date.now())
    return this.db.transaction(() => {
      const row = this.request(input.id)
      if (!row) throw new Error('AUTHOR_CONVERSATION_REQUEST_NOT_FOUND')
      const items = JSON.parse(row.items) as AuthorResourceRequestItem[]
      const chosen = input.decision === 'grant' ? [...new Set(input.itemIds ?? items.map(item => item.id))].sort() : []
      if (chosen.some(id => !items.some(item => item.id === id))) invalid()
      const decisionKey = hash([input.expectedRevision, input.decision, chosen, Boolean(input.neverAskAgain)])
      if (row.decisionKey === decisionKey) return this.get(row.id, at)!
      if (row.revision !== input.expectedRevision) throw new Error('AUTHOR_CONVERSATION_REVISION_CONFLICT')
      const prior = this.requestStatus(row, at)
      if (prior !== 'pending' && !(input.decision === 'withdraw' && prior === 'granted')) {
        throw new Error('AUTHOR_CONVERSATION_REQUEST_CLOSED')
      }
      const status = input.decision === 'grant' ? 'granted' : input.decision === 'decline' ? 'declined' : 'withdrawn'
      const next = items.map(item => {
        const granted = chosen.includes(item.id)
        if (!granted) return { ...item, decision: 'declined', remaining: 0 }
        const sourceId = item.resource === 'book' ? options.bindBook?.(item) ?? options.bookBindings?.[item.id] : undefined
        if (item.resource === 'book' && !validId(sourceId)) throw new Error('AUTHOR_CONVERSATION_BOOK_BINDING_REQUIRED')
        const work = item.resource === 'work' ? options.bindWork?.(item) : undefined
        if (item.resource === 'work' && (!work || !validId(work.workId) || !Number.isSafeInteger(work.chapterCount) ||
          work.chapterCount < 1 || work.chapterCount > 60)) throw new Error('AUTHOR_CONVERSATION_WORK_REQUIRED')
        return { ...item, sourceId, ...work, decision: 'granted', remaining: item.resource === 'book' || item.resource === 'work' ? 0 : item.quantity }
      })
      const cooldownUntil = input.decision === 'grant' ? null : input.neverAskAgain ? Number.MAX_SAFE_INTEGER : at + 7 * DAY_MS
      this.db.prepare(`UPDATE author_resource_requests SET status = ?, revision = revision + 1, resolvedAt = ?,
        decisionKey = ?, cooldownUntil = ?, items = ? WHERE id = ?`)
        .run(status, at, decisionKey, cooldownUntil, JSON.stringify(next), row.id)
      return this.get(row.id, at)!
    }).immediate()
  }

  private grants(resource: AuthorQuotaResource, day: string, target: string | undefined, at: number) {
    if (!['search', 'video', 'reading', 'model'].includes(resource) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) invalid()
    const cleanTarget = optionalText(target, 240)
    const rows = this.db.prepare(`SELECT id, items FROM author_resource_requests
      WHERE authorId = ? AND day = ? AND status = 'granted' AND expiresAt > ?
      ORDER BY expiresAt, requestedAt, id`).all(this.authorId, day, time(at)) as Pick<RequestRow, 'id' | 'items'>[]
    return rows.flatMap(row => {
      const items = JSON.parse(row.items) as AuthorResourceRequestItem[]
      const grant = items.find(item => (item.resource === resource || item.resource === 'budget' && item.budgetResource === resource) &&
        item.decision === 'granted' && item.remaining > 0 && (item.target === undefined || item.target === cleanTarget))
      return grant ? [{ requestId: row.id, items, grant }] : []
    })
  }

  availableExtra(resource: AuthorQuotaResource, day: string, target?: string, at = Date.now()): number {
    return this.grants(resource, day, target, at).reduce((total, { grant }) => total + grant.remaining, 0)
  }

  /** True authorizes this single reservation. A replay returns false to prevent a second outbound call. */
  consumeExtra(resource: AuthorQuotaResource, day: string, target: string | undefined, operationId: string, at = Date.now()): boolean {
    if (!validId(operationId)) invalid()
    return this.db.transaction(() => {
      const previous = this.db.prepare(`SELECT 1 FROM author_resource_usage
        WHERE authorId = ? AND resource = ? AND operationId = ?`).get(this.authorId, resource, operationId)
      if (previous) return false
      const reservation = this.grants(resource, day, target, at)[0]
      if (!reservation) return false
      const { requestId, items, grant } = reservation
      grant.remaining--
      this.db.prepare(`INSERT INTO author_resource_usage (authorId, operationId, resource, target, requestId, itemId, usedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(this.authorId, operationId, resource, target ?? null, requestId, grant.id, at)
      this.db.prepare('UPDATE author_resource_requests SET items = ? WHERE id = ?').run(JSON.stringify(items), requestId)
      return true
    }).immediate()
  }

  private hasLegacyGrowth() {
    return Boolean(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'author_growth_observations'").get())
  }

  importLegacy() {
    if (!this.hasLegacyGrowth()) return 0
    return this.db.transaction(() => {
      const rows = this.db.prepare(`SELECT id, day, at, readAt, content FROM author_growth_observations
        WHERE authorId = ? AND notified = 1 ORDER BY at, rowid`).all(this.authorId) as Array<{
        id: string; day: string; at: number; readAt: number | null; content: string
      }>
      const insert = this.db.prepare(`INSERT OR IGNORE INTO author_conversation_events
        (id, authorId, eventKey, kind, day, at, readAt, text, topic, evidence)
        VALUES (?, ?, ?, 'observation', ?, ?, ?, ?, ?, ?)`)
      let imported = 0
      for (const row of rows) {
        const observation = JSON.parse(row.content) as AuthorGrowthObservation & { removed?: true }
        if (observation.removed) {
          this.redact(row.id, Date.now())
          this.redact(hash([this.authorId, 'growth:' + row.id]), Date.now())
          continue
        }
        const evidence = [
          ...(observation.experienceEvidence ?? []),
          ...observation.referenceIds.map(referenceId => ({ referenceId })),
        ]
        imported += insert.run(row.id, this.authorId, 'legacy:' + row.id, row.day, row.at, row.readAt,
          observation.text, observation.topic, JSON.stringify(evidence)).changes
        // Older builds could append a second delivery with the same growth identity.
        const duplicate = this.event(hash([this.authorId, 'growth:' + row.id]))
        if (duplicate && duplicate.id !== row.id) {
          this.db.prepare(`UPDATE author_conversation_events SET readAt = coalesce(readAt, ?),
            activityId = coalesce(activityId, ?) WHERE authorId = ? AND id = ?`)
            .run(duplicate.readAt, duplicate.activityId, this.authorId, row.id)
          this.db.prepare('UPDATE author_conversation_events SET replyToEventId = ? WHERE authorId = ? AND replyToEventId = ?')
            .run(row.id, this.authorId, duplicate.id)
          this.db.prepare('DELETE FROM author_conversation_events WHERE authorId = ? AND id = ?').run(this.authorId, duplicate.id)
        }
        if (row.readAt !== null) {
          this.db.prepare(`UPDATE author_conversation_events SET readAt = coalesce(readAt, ?)
            WHERE authorId = ? AND id = ?`).run(row.readAt, this.authorId, row.id)
        }
      }
      return imported
    }).immediate()
  }

  redactEvidence(match: Pick<AuthorConversationEvidence, 'sourceId' | 'noteId' | 'referenceId'>, at = Date.now()) {
    if (!match || ![match.sourceId, match.noteId, match.referenceId].some(validId)) invalid()
    return this.db.transaction(() => {
      const rows = this.db.prepare(`SELECT e.id FROM author_conversation_events e, json_each(e.evidence) i
        WHERE e.authorId = ? AND e.removed = 0 AND
        (json_extract(i.value, '$.sourceId') = ? OR json_extract(i.value, '$.noteId') = ? OR json_extract(i.value, '$.referenceId') = ?)
        UNION
        SELECT r.id FROM author_resource_requests r, json_each(r.items) i
        WHERE r.authorId = ? AND json_extract(i.value, '$.sourceId') = ?`)
        .pluck().all(this.authorId, match.sourceId ?? null, match.noteId ?? null, match.referenceId ?? null,
          this.authorId, match.sourceId ?? null) as string[]
      rows.forEach(id => this.redact(id, time(at)))
      return rows.length
    }).immediate()
  }

  private redact(id: string, at: number) {
    this.db.prepare(`UPDATE author_conversation_events SET removed = 1, evidence = '[]', text = '', topic = NULL,
      activityId = NULL, readAt = coalesce(readAt, ?) WHERE authorId = ? AND id = ?`).run(at, this.authorId, id)
    this.db.prepare(`UPDATE author_resource_requests SET status = 'withdrawn', revision = revision + 1, items = '[]',
      purposeKey = '', decisionKey = NULL WHERE authorId = ? AND id = ? AND purposeKey <> ''`).run(this.authorId, id)
    this.db.prepare('UPDATE author_resource_usage SET target = NULL WHERE authorId = ? AND requestId = ?').run(this.authorId, id)
  }

  /** Restore and policy reset never grant permission left over from an earlier desktop session. */
  interruptGrants() {
    return this.db.transaction(() => {
      const closed = this.db.prepare(`UPDATE author_resource_requests SET status = 'withdrawn', revision = revision + 1,
        decisionKey = NULL WHERE authorId = ? AND (status = 'pending' OR (status = 'granted' AND NOT EXISTS (
          SELECT 1 FROM json_each(items) WHERE json_extract(value, '$.resource') IN ('book','work')
          AND json_extract(value, '$.decision') = 'granted')))`).run(this.authorId).changes
      const mixed = this.db.prepare(`SELECT id, items FROM author_resource_requests r
        WHERE r.authorId = ? AND r.status = 'granted' AND EXISTS (
          SELECT 1 FROM json_each(r.items) WHERE json_extract(value, '$.resource') IN ('search','video','budget')
          AND json_extract(value, '$.remaining') > 0)`).all(this.authorId) as Pick<RequestRow, 'id' | 'items'>[]
      const clear = this.db.prepare(`UPDATE author_resource_requests SET items = ?, revision = revision + 1, decisionKey = NULL WHERE id = ?`)
      for (const row of mixed) {
        const items = (JSON.parse(row.items) as AuthorResourceRequestItem[]).map(item => ({ ...item, remaining: 0 }))
        clear.run(JSON.stringify(items), row.id)
      }
      return closed + mixed.length
    }).immediate()
  }
}
