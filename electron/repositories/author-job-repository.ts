import type Database from 'better-sqlite3'
import type { AuthorLessonStage } from '../../src/shared/author-studio'

export type AuthorJobIntent = 'chat' | 'reference' | 'lesson' | 'sample'
export type AuthorJobStatus =
  | 'queued'
  | 'running'
  | 'waiting_input'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
export type AuthorJobEventType = 'user' | 'assistant' | 'tool' | 'status' | 'error'

export interface StartAuthorJob {
  id: string
  requestId: string
  authorId: string
  conversationId: string
  intent: AuthorJobIntent
  input: string
  modelId: string | null
  attachmentIds?: string[]
  retryOf?: string | null
  lessonId?: string | null
  lessonStage?: AuthorLessonStage | null
  modelVersion?: string | null
}

export interface AuthorJob extends StartAuthorJob {
  attachmentIds: string[]
  retryOf: string | null
  status: AuthorJobStatus
  createdAt: number
  updatedAt: number
}

export interface AuthorJobEvent {
  jobId: string
  sequence: number
  type: AuthorJobEventType
  data: string
  createdAt: number
}

type EventInput = Pick<AuthorJobEvent, 'type' | 'data'>
type JobRow = Omit<AuthorJob, 'attachmentIds'> & { attachmentIds: string }

const EVENT_PAGE_SIZE = 200
const ACTIVE_STATUSES = "'queued', 'running', 'waiting_input', 'cancelling'"

function toJob(row: JobRow): AuthorJob {
  return { ...row, attachmentIds: JSON.parse(row.attachmentIds) as string[] }
}

function sameRequest(before: AuthorJob, next: StartAuthorJob) {
  return before.conversationId === next.conversationId
    && before.intent === next.intent
    && before.input === next.input
    && before.modelId === next.modelId
    && before.retryOf === (next.retryOf ?? null)
    && before.lessonId === (next.lessonId ?? null)
    && before.lessonStage === (next.lessonStage ?? null)
    && before.modelVersion === (next.modelVersion ?? null)
    && JSON.stringify(before.attachmentIds) === JSON.stringify(next.attachmentIds ?? [])
}

/** Persists the independent author workspace in the SQLite connection supplied by its owner. */
export class AuthorJobRepository {
  constructor(private readonly db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS author_jobs (
        id TEXT NOT NULL PRIMARY KEY,
        requestId TEXT NOT NULL,
        authorId TEXT NOT NULL,
        conversationId TEXT NOT NULL,
        intent TEXT NOT NULL CHECK(intent IN ('chat', 'reference', 'lesson', 'sample')),
        input TEXT NOT NULL,
        modelId TEXT,
        attachmentIds TEXT NOT NULL,
        retryOf TEXT REFERENCES author_jobs(id),
        lessonId TEXT,
        lessonStage TEXT,
        modelVersion TEXT,
        status TEXT NOT NULL CHECK(status IN (
          ${ACTIVE_STATUSES}, 'completed', 'failed', 'cancelled', 'interrupted'
        )),
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL,
        UNIQUE(authorId, requestId)
      );
      CREATE INDEX IF NOT EXISTS author_jobs_by_author ON author_jobs(authorId, createdAt DESC);
      CREATE TABLE IF NOT EXISTS author_job_events (
        jobId TEXT NOT NULL REFERENCES author_jobs(id),
        sequence INTEGER NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('user', 'assistant', 'tool', 'status', 'error')),
        data TEXT NOT NULL,
        createdAt INTEGER NOT NULL,
        PRIMARY KEY(jobId, sequence)
      );
    `)
    const columns = db.pragma('table_info(author_jobs)') as Array<{ name: string }>
    for (const name of ['lessonId', 'lessonStage', 'modelVersion']) {
      if (!columns.some(column => column.name === name)) db.exec(`ALTER TABLE author_jobs ADD COLUMN ${name} TEXT`)
    }
  }

  start(input: StartAuthorJob): AuthorJob {
    const start = this.db.transaction(() => {
      const previous = this.db.prepare(
        'SELECT * FROM author_jobs WHERE authorId = ? AND requestId = ?',
      ).get(input.authorId, input.requestId) as JobRow | undefined
      if (previous) {
        const job = toJob(previous)
        if (!sameRequest(job, input)) throw new Error('AUTHOR_JOB_REQUEST_CONFLICT')
        return job
      }
      if (input.retryOf != null) {
        const retryOf = this.get(input.retryOf)
        if (!retryOf) throw new Error('AUTHOR_JOB_RETRY_NOT_FOUND')
        if (retryOf.authorId !== input.authorId) throw new Error('AUTHOR_JOB_RETRY_AUTHOR_MISMATCH')
      }
      const now = Date.now()
      const row = this.db.prepare(`
        INSERT INTO author_jobs (
          id, requestId, authorId, conversationId, intent, input, modelId,
          attachmentIds, retryOf, lessonId, lessonStage, modelVersion, status, createdAt, updatedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?) RETURNING *
      `).get(
        input.id, input.requestId, input.authorId, input.conversationId, input.intent, input.input,
        input.modelId, JSON.stringify(input.attachmentIds ?? []), input.retryOf ?? null,
        input.lessonId ?? null, input.lessonStage ?? null, input.modelVersion ?? null, now, now,
      ) as JobRow
      return toJob(row)
    })
    return start.immediate()
  }

  list(authorId: string): AuthorJob[] {
    const rows = this.db.prepare(
      'SELECT * FROM author_jobs WHERE authorId = ? ORDER BY createdAt DESC, rowid DESC',
    ).all(authorId) as JobRow[]
    return rows.map(toJob)
  }

  getByRequest(authorId: string, requestId: string): AuthorJob | null {
    const row = this.db.prepare('SELECT * FROM author_jobs WHERE authorId = ? AND requestId = ?').get(authorId, requestId) as JobRow | undefined
    return row ? toJob(row) : null
  }

  get(jobId: string): AuthorJob | null {
    const row = this.db.prepare('SELECT * FROM author_jobs WHERE id = ?').get(jobId) as JobRow | undefined
    return row ? toJob(row) : null
  }

  events(jobId: string, afterSequence = 0): AuthorJobEvent[] {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) throw new Error('AUTHOR_JOB_INVALID_SEQUENCE')
    return this.db.prepare(`
      SELECT * FROM author_job_events WHERE jobId = ? AND sequence > ?
      ORDER BY sequence LIMIT ?
    `).all(jobId, afterSequence, EVENT_PAGE_SIZE) as AuthorJobEvent[]
  }

  append(jobId: string, type: AuthorJobEventType, data: string): AuthorJobEvent {
    return this.db.transaction(() => {
      if (!this.db.prepare('SELECT 1 FROM author_jobs WHERE id = ?').get(jobId)) throw new Error('AUTHOR_JOB_NOT_FOUND')
      return this.insertEvent(jobId, { type, data }, Date.now())
    }).immediate()
  }

  transition(
    jobId: string,
    expectedStatus: AuthorJobStatus,
    nextStatus: AuthorJobStatus,
    optionalEvent?: EventInput,
  ): AuthorJob | null {
    return this.db.transaction(() => {
      const now = Date.now()
      const row = this.db.prepare(`
        UPDATE author_jobs SET status = ?, updatedAt = ?
        WHERE id = ? AND status = ? AND status IN (${ACTIVE_STATUSES})
        RETURNING *
      `).get(nextStatus, now, jobId, expectedStatus) as JobRow | undefined
      if (!row) return null
      if (optionalEvent) this.insertEvent(jobId, optionalEvent, now)
      return toJob(row)
    }).immediate()
  }

  interruptRunning(): number {
    return this.db.transaction(() => {
      const now = Date.now()
      const rows = this.db.prepare(`
        UPDATE author_jobs SET status = 'interrupted', updatedAt = ?
        WHERE status IN (${ACTIVE_STATUSES}) RETURNING id
      `).all(now) as Array<{ id: string }>
      for (const { id } of rows) this.insertEvent(id, { type: 'status', data: 'interrupted' }, now)
      return rows.length
    }).immediate()
  }

  private insertEvent(jobId: string, event: EventInput, createdAt: number): AuthorJobEvent {
    if (typeof event.data !== 'string') throw new Error('AUTHOR_JOB_INVALID_EVENT')
    return this.db.prepare(`
      INSERT INTO author_job_events (jobId, sequence, type, data, createdAt)
      SELECT ?, COALESCE(MAX(sequence), 0) + 1, ?, ?, ?
      FROM author_job_events WHERE jobId = ?
      RETURNING *
    `).get(jobId, event.type, event.data, createdAt, jobId) as AuthorJobEvent
  }
}
