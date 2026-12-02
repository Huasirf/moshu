import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import type { AuthorAppointment, AuthorAppointmentInput, AuthorAppointmentKey, AuthorDiaryEntry, AuthorDiarySettings,
  AuthorWakeRun, AuthorWakeSettings } from '../../src/shared/author-life'

export const authorLifeTables = {
  author_diary_policy: 'authorId revision time visible',
  author_diary_entries: 'authorId day status revision attempt attemptedAt writtenAt model code',
  author_diary_revisions: 'authorId day revision text at',
  author_wake_policy: 'authorId revision manualEnabled manualOutsideWindow manualMode waitMinutes appointmentsEnabled',
  author_appointments: 'authorId id title at revision cancelled',
  author_wake_runs: 'authorId requestId appointmentId appointmentRevision createdAt expiresAt updatedAt status activityId code',
} as const

const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w.:-]{1,160}$/.test(id)
export const validWakeRequestId = (id: unknown): id is string => validId(id) && !id.startsWith('appointment:')

const dailyTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const isoDay = /^\d{4}-\d{2}-\d{2}$/
export const authorDiaryDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !isoDay.test(value)) return false
  const milliseconds = Date.parse(value + 'T00:00:00.000Z')
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString().slice(0, 10) === value
}

interface DiaryRow extends AuthorDiaryEntry {
  attempt: number
  attemptedAt: number
}

type WakeRunRow = Omit<AuthorWakeRun, 'appointmentId' | 'activityId' | 'code'> & {
  appointmentId: string | null
  appointmentRevision: number | null
  activityId: string | null
  code: string | null
}

type AppointmentRow = AuthorAppointment & { activityId: string | null; code: string | null }
const appointmentSelect = `SELECT a.id, a.title, a.at, a.revision,
  CASE WHEN a.cancelled = 1 THEN 'cancelled' ELSE coalesce(r.status, 'planned') END AS status,
  r.activityId, r.code FROM author_appointments a
  LEFT JOIN author_wake_runs r ON (r.authorId, r.appointmentId, r.appointmentRevision) = (a.authorId, a.id, a.revision)`

const appointmentView = ({ activityId, code, ...row }: AppointmentRow): AuthorAppointment => ({
  ...row, activityId: activityId ?? undefined, code: code ?? undefined,
})

export class AuthorLifeRepository {
  constructor(private readonly db: Database.Database, private readonly authorId: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS author_diary_policy (
        authorId TEXT PRIMARY KEY, revision INTEGER NOT NULL, time TEXT NOT NULL, visible INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS author_diary_entries (
        authorId TEXT NOT NULL, day TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
        attempt INTEGER NOT NULL, attemptedAt INTEGER NOT NULL, writtenAt INTEGER, model TEXT, code TEXT,
        PRIMARY KEY(authorId, day)
      );
      CREATE TABLE IF NOT EXISTS author_diary_revisions (
        authorId TEXT NOT NULL, day TEXT NOT NULL, revision INTEGER NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY(authorId, day, revision),
        FOREIGN KEY(authorId, day) REFERENCES author_diary_entries(authorId, day) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS author_wake_policy (
        authorId TEXT PRIMARY KEY, revision INTEGER NOT NULL, manualEnabled INTEGER NOT NULL, manualOutsideWindow INTEGER NOT NULL,
        manualMode TEXT NOT NULL, waitMinutes INTEGER NOT NULL, appointmentsEnabled INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS author_appointments (
        authorId TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, at INTEGER NOT NULL, revision INTEGER NOT NULL,
        cancelled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(authorId, id)
      );
      CREATE INDEX IF NOT EXISTS author_appointments_due ON author_appointments(authorId, at) WHERE cancelled = 0;
      CREATE TABLE IF NOT EXISTS author_wake_runs (
        authorId TEXT NOT NULL, requestId TEXT NOT NULL, appointmentId TEXT, appointmentRevision INTEGER,
        createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, status TEXT NOT NULL,
        activityId TEXT, code TEXT, PRIMARY KEY(authorId, requestId), UNIQUE(authorId, appointmentId, appointmentRevision)
      );`)
  }

  interrupt() {
    this.db.prepare(`UPDATE author_diary_entries SET status = 'pending', code = 'interrupted'
      WHERE authorId = ? AND status = 'writing'`).run(this.authorId)
  }

  settings(): AuthorDiarySettings {
    const row = this.db.prepare('SELECT revision, time, visible FROM author_diary_policy WHERE authorId = ?')
      .get(this.authorId) as { revision: number; time: string; visible: number } | undefined
    return row ? { ...row, visible: Boolean(row.visible) } : { revision: 0, time: '21:30', visible: true }
  }

  update(input: AuthorDiarySettings) {
    if (!input || !Number.isSafeInteger(input.revision) || typeof input.visible !== 'boolean' ||
      typeof input.time !== 'string' || !dailyTime.test(input.time)) throw new Error('AUTHOR_DIARY_INVALID_SETTINGS')
    return this.db.transaction(() => {
      if (this.settings().revision !== input.revision) throw new Error('AUTHOR_DIARY_REVISION_CONFLICT')
      const settings = { revision: input.revision + 1, time: input.time, visible: input.visible }
      this.db.prepare(`INSERT INTO author_diary_policy VALUES (?, ?, ?, ?)
        ON CONFLICT(authorId) DO UPDATE SET revision = excluded.revision, time = excluded.time, visible = excluded.visible`)
        .run(this.authorId, settings.revision, settings.time, Number(settings.visible))
      return settings
    }).immediate()
  }

  row(day: string): DiaryRow | undefined {
    return this.db.prepare(`SELECT e.day, e.status, e.revision, e.writtenAt, e.model, e.code, e.attempt, e.attemptedAt, r.text
      FROM author_diary_entries e LEFT JOIN author_diary_revisions r
        ON (r.authorId, r.day, r.revision) = (e.authorId, e.day, e.revision)
      WHERE e.authorId = ? AND e.day = ?`).get(this.authorId, day) as DiaryRow | undefined
  }

  list(before: string, count: number) {
    return this.db.prepare(`SELECT e.day, e.status, e.revision, e.writtenAt, e.model, e.code, r.text
      FROM author_diary_entries e LEFT JOIN author_diary_revisions r
        ON (r.authorId, r.day, r.revision) = (e.authorId, e.day, e.revision)
      WHERE e.authorId = ? AND e.day < ? ORDER BY e.day DESC LIMIT ?`).all(this.authorId, before, count) as AuthorDiaryEntry[]
  }

  claim(day: string, at: number, auto: boolean) {
    return this.db.transaction(() => {
      const prior = this.row(day)
      if (prior && (prior.status !== 'pending' || auto && (prior.attempt >= 3 || at - prior.attemptedAt < 60 * 60_000))) return null
      this.db.prepare(`INSERT INTO author_diary_entries (authorId, day, status, attempt, attemptedAt)
        VALUES (?, ?, 'writing', 1, ?)
        ON CONFLICT(authorId, day) DO UPDATE SET status = 'writing', attemptedAt = excluded.attemptedAt,
          attempt = author_diary_entries.attempt + 1, code = NULL`).run(this.authorId, day, at)
      return this.row(day)!.attempt
    }).immediate()
  }

  finish(day: string, attempt: number, result: { text: string; model: string; at: number } | { code: string }) {
    this.db.transaction(() => {
      const row = this.row(day)
      if (!row || row.status !== 'writing' || row.attempt !== attempt) return
      if ('code' in result) {
        this.db.prepare(`UPDATE author_diary_entries SET status = 'pending', code = ? WHERE authorId = ? AND day = ?`)
          .run(result.code, this.authorId, day)
        return
      }
      const revision = row.revision + 1
      this.db.prepare('INSERT INTO author_diary_revisions VALUES (?, ?, ?, ?, ?)')
        .run(this.authorId, day, revision, result.text, result.at)
      this.db.prepare(`UPDATE author_diary_entries SET status = 'written', revision = ?, writtenAt = ?, model = ?, code = NULL
        WHERE authorId = ? AND day = ?`).run(revision, result.at, result.model, this.authorId, day)
    }).immediate()
  }

  wakeSettings(): AuthorWakeSettings {
    const row = this.db.prepare('SELECT * FROM author_wake_policy WHERE authorId = ?').get(this.authorId) as
      (Omit<AuthorWakeSettings, 'manualEnabled' | 'manualOutsideWindow' | 'appointmentsEnabled'> & {
        manualEnabled: number; manualOutsideWindow: number; appointmentsEnabled: number
      }) | undefined
    if (!row) return { revision: 0, manualEnabled: true, manualOutsideWindow: true,
      manualMode: 'available', waitMinutes: 10, appointmentsEnabled: false }
    return { revision: row.revision, manualMode: row.manualMode, waitMinutes: row.waitMinutes,
      manualEnabled: Boolean(row.manualEnabled), manualOutsideWindow: Boolean(row.manualOutsideWindow),
      appointmentsEnabled: Boolean(row.appointmentsEnabled) }
  }

  updateWakeSettings(input: AuthorWakeSettings) {
    if (!input || !Number.isSafeInteger(input.revision) || typeof input.manualEnabled !== 'boolean' ||
      typeof input.manualOutsideWindow !== 'boolean' || typeof input.appointmentsEnabled !== 'boolean' ||
      (input.manualMode !== 'available' && input.manualMode !== 'reflection') || !Number.isSafeInteger(input.waitMinutes) ||
      input.waitMinutes < 1 || input.waitMinutes > 180) throw new Error('AUTHOR_WAKE_INVALID_SETTINGS')
    this.db.transaction(() => {
      if (this.wakeSettings().revision !== input.revision) throw new Error('AUTHOR_WAKE_REVISION_CONFLICT')
      this.db.prepare(`INSERT INTO author_wake_policy VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(authorId) DO UPDATE SET revision = excluded.revision, manualEnabled = excluded.manualEnabled,
          manualOutsideWindow = excluded.manualOutsideWindow, manualMode = excluded.manualMode,
          waitMinutes = excluded.waitMinutes, appointmentsEnabled = excluded.appointmentsEnabled`)
        .run(this.authorId, input.revision + 1, Number(input.manualEnabled), Number(input.manualOutsideWindow),
          input.manualMode, input.waitMinutes, Number(input.appointmentsEnabled))
    }).immediate()
  }

  appointments() {
    const rows = this.db.prepare(`${appointmentSelect} WHERE a.authorId = ?
      ORDER BY (status IN ('planned', 'waiting', 'running')) DESC,
        CASE WHEN status IN ('planned', 'waiting', 'running') THEN a.at ELSE -a.at END LIMIT 100`)
      .all(this.authorId) as AppointmentRow[]
    return rows.map(appointmentView)
  }

  appointment(id: string) {
    const row = this.db.prepare(`${appointmentSelect} WHERE a.authorId = ? AND a.id = ?`).get(this.authorId, id) as
      AppointmentRow | undefined
    return row && appointmentView(row)
  }

  saveAppointment(input: AuthorAppointmentInput, now: number) {
    if (!input || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 160 ||
      Array.from(input.title).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || !Number.isSafeInteger(input.at) ||
      input.at <= now || input.at > now + 366 * 86_400_000 ||
      (input.id !== undefined && (!validId(input.id) || !Number.isSafeInteger(input.revision))) ||
      (input.id === undefined && input.revision !== undefined)) throw new Error('AUTHOR_APPOINTMENT_INVALID')
    return this.db.transaction(() => {
      const id = input.id ?? randomUUID()
      const current = input.id ? this.appointment(id) : undefined
      if (input.id && (!current || current.revision !== input.revision || current.status === 'running')) {
        throw new Error('AUTHOR_APPOINTMENT_CONFLICT')
      }
      if (!current || !['planned', 'waiting'].includes(current.status)) {
        const count = this.db.prepare(`SELECT count(*) FROM (${appointmentSelect}
          WHERE a.authorId = ?) WHERE status IN ('planned', 'waiting', 'running')`).pluck().get(this.authorId) as number
        if (count >= 100) throw new Error('AUTHOR_APPOINTMENT_LIMIT')
      }
      const revision = (current?.revision ?? 0) + 1
      if (current?.status === 'waiting') this.finishWake(this.appointmentRequestId(current), 'cancelled', now, 'appointment_updated')
      this.db.prepare(`INSERT INTO author_appointments VALUES (?, ?, ?, ?, ?, 0)
        ON CONFLICT(authorId, id) DO UPDATE SET title = excluded.title, at = excluded.at, revision = excluded.revision, cancelled = 0`)
        .run(this.authorId, id, input.title.trim(), input.at, revision)
      return this.appointment(id)!
    }).immediate()
  }

  cancelAppointment(input: AuthorAppointmentKey, now: number) {
    if (!input || !validId(input.id) || !Number.isSafeInteger(input.revision)) throw new Error('AUTHOR_APPOINTMENT_INVALID')
    return this.db.transaction(() => {
      const appointment = this.appointment(input.id)
      if (!appointment || appointment.revision !== input.revision || !['planned', 'waiting', 'running'].includes(appointment.status)) {
        throw new Error('AUTHOR_APPOINTMENT_CONFLICT')
      }
      this.finishWake(this.appointmentRequestId(appointment), 'cancelled', now, 'appointment_cancelled')
      this.db.prepare('UPDATE author_appointments SET cancelled = 1 WHERE authorId = ? AND id = ?').run(this.authorId, input.id)
      return this.appointment(input.id)!
    }).immediate()
  }

  appointmentRequestId(appointment: AuthorAppointmentKey) {
    return `appointment:${appointment.id}:${appointment.revision}`
  }

  queueDue(now: number, waitMinutes: number) {
    const due = this.db.prepare(`${appointmentSelect}
      WHERE a.authorId = ? AND a.cancelled = 0 AND a.at <= ? AND r.requestId IS NULL ORDER BY a.at LIMIT 100`)
      .all(this.authorId, now) as AppointmentRow[]
    for (const appointment of due) {
      this.queueWake(this.appointmentRequestId(appointment), appointment.at, waitMinutes, appointment)
    }
  }

  queueWake(id: string, at: number, waitMinutes: number, appointment?: AuthorAppointmentKey) {
    return this.db.prepare(`INSERT OR IGNORE INTO author_wake_runs VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', NULL, NULL)`)
      .run(this.authorId, id, appointment?.id ?? null, appointment?.revision ?? null, at, at + waitMinutes * 60_000, at).changes > 0
  }

  wakeRun(id: string) {
    return this.db.prepare('SELECT * FROM author_wake_runs WHERE authorId = ? AND requestId = ?')
      .get(this.authorId, id) as WakeRunRow | undefined
  }

  recentWakes(): AuthorWakeRun[] {
    const rows = this.db.prepare('SELECT * FROM author_wake_runs WHERE authorId = ? ORDER BY updatedAt DESC, rowid DESC LIMIT 20')
      .all(this.authorId) as WakeRunRow[]
    return rows.map(({ requestId, appointmentId, createdAt, expiresAt, updatedAt, status, activityId, code }) => ({
      requestId, createdAt, expiresAt, updatedAt, status, appointmentId: appointmentId ?? undefined,
      activityId: activityId ?? undefined, code: code ?? undefined,
    }))
  }

  pendingWakes(status: 'waiting' | 'running') {
    return this.db.prepare('SELECT * FROM author_wake_runs WHERE authorId = ? AND status = ? ORDER BY createdAt, rowid')
      .all(this.authorId, status) as WakeRunRow[]
  }

  finishWake(id: string, status: AuthorWakeRun['status'], at: number, code?: string, activityId?: string) {
    this.db.prepare(`UPDATE author_wake_runs SET status = ?, updatedAt = ?, activityId = coalesce(?, activityId), code = ?
      WHERE authorId = ? AND requestId = ? AND status IN ('waiting', 'running')`)
      .run(status, at, activityId ?? null, code ?? null, this.authorId, id)
  }
}
