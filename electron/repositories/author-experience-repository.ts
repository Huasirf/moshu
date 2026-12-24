import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { ExperienceFeedback, ExperienceNote, ReadingBatchStep, ReadingBook, ReadingEnroll, ReadingMutation, ReadingPlan, ReadingPlanCreate, ReadingPlanMutation, ReadingPlanStatus, ReadingScheduleRun, ReadingStep, SourceUse } from '../../src/shared/author-experience'
import type { AuthorReadingIndex, AuthorReadingUnit } from '../services/author-reading-source'

export const experienceTables = {
  author_reading_sources: 'id sha256 title usage revision startOrdinal nextOrdinal endOrdinal state scheduled',
  author_reading_units: 'sourceId ordinal content',
  author_reading_runs: 'requestId sourceId revision status',
  author_reading_batches: 'requestId sourceId inputDigest startOrdinal count completedCount attempt status reason',
  author_reading_gaps: 'sourceId ordinal repairedAt',
  author_reading_schedule_runs: 'day sourceId ordinal startedAt finishedAt status reason',
  author_experience_versions: 'id revision sourceId content',
  author_experience_feedback: 'requestId digest id revision',
  author_reading_restrictions: 'sha256 deleted usage',
  author_snapshot_experiences: 'snapshotId id revision',
  author_reading_plans: 'id sourceId kind startOrdinal targetOrdinal progressOrdinal status revision createdAt updatedAt error',
} as const

const schema = `
  CREATE TABLE IF NOT EXISTS author_reading_sources (
    id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, title TEXT NOT NULL, usage TEXT NOT NULL,
    revision INTEGER NOT NULL, startOrdinal INTEGER NOT NULL, nextOrdinal INTEGER NOT NULL,
    endOrdinal INTEGER NOT NULL, state TEXT NOT NULL, scheduled INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS author_reading_units (
    sourceId TEXT NOT NULL REFERENCES author_reading_sources(id) ON DELETE CASCADE, ordinal INTEGER NOT NULL,
    content TEXT NOT NULL, PRIMARY KEY(sourceId, ordinal)
  );
  CREATE TABLE IF NOT EXISTS author_reading_runs (
    requestId TEXT PRIMARY KEY, sourceId TEXT NOT NULL REFERENCES author_reading_sources(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, status TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS author_reading_batches (
    requestId TEXT PRIMARY KEY, sourceId TEXT NOT NULL REFERENCES author_reading_sources(id) ON DELETE CASCADE,
    inputDigest TEXT NOT NULL, startOrdinal INTEGER NOT NULL, count INTEGER NOT NULL, completedCount INTEGER NOT NULL,
    attempt INTEGER NOT NULL, status TEXT NOT NULL, reason TEXT
  );
  CREATE TABLE IF NOT EXISTS author_reading_gaps (
    sourceId TEXT NOT NULL, ordinal INTEGER NOT NULL, repairedAt INTEGER,
    PRIMARY KEY (sourceId, ordinal),
    FOREIGN KEY (sourceId, ordinal) REFERENCES author_reading_units(sourceId, ordinal) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS author_reading_schedule_runs (
    day TEXT PRIMARY KEY, sourceId TEXT REFERENCES author_reading_sources(id) ON DELETE SET NULL,
    ordinal INTEGER, startedAt INTEGER, finishedAt INTEGER, status TEXT NOT NULL, reason TEXT
  );
  CREATE INDEX IF NOT EXISTS author_reading_schedule_source_idx ON author_reading_schedule_runs(sourceId);
  CREATE TABLE IF NOT EXISTS author_experience_versions (
    id TEXT NOT NULL, revision INTEGER NOT NULL, sourceId TEXT NOT NULL REFERENCES author_reading_sources(id) ON DELETE CASCADE,
    content TEXT NOT NULL, PRIMARY KEY(id, revision)
  );
  CREATE INDEX IF NOT EXISTS author_experience_source_idx ON author_experience_versions(sourceId, id, revision);
  CREATE TABLE IF NOT EXISTS author_experience_feedback (
    requestId TEXT PRIMARY KEY, digest TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS author_reading_restrictions (
    sha256 TEXT PRIMARY KEY, deleted INTEGER NOT NULL, usage TEXT, reenrolledSourceId TEXT
  );
  CREATE TABLE IF NOT EXISTS author_snapshot_experiences (
    snapshotId TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(snapshotId, id)
  );
  CREATE TABLE IF NOT EXISTS author_reading_plans (
    id TEXT PRIMARY KEY, sourceId TEXT NOT NULL REFERENCES author_reading_sources(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('trial12', 'full')),
    startOrdinal INTEGER NOT NULL, targetOrdinal INTEGER NOT NULL, progressOrdinal INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('ready', 'running', 'paused', 'completed', 'failed', 'cancelled')),
    revision INTEGER NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, error TEXT
  );
  CREATE INDEX IF NOT EXISTS author_reading_plans_source_idx ON author_reading_plans(sourceId, updatedAt DESC);
`

type Source = Omit<ReadingBook, 'scheduled' | 'lastScheduledRun'> & { sha256: string; scheduled: number }
type ScheduleRow = {
  day: string
  ordinal: number | null
  startedAt: number | null
  finishedAt: number | null
  status: ReadingScheduleRun['status']
  reason: string | null
}
const useLevel: Record<SourceUse, number> = { private: 0, trial: 1, writing: 2 }
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const validReadingId = (value: unknown): value is string => typeof value === 'string' && /^[\w.-]{1,96}$/.test(value)
export const validSourceUse = (value: unknown): value is SourceUse => value === 'private' || value === 'trial' || value === 'writing'
export const scheduledRequestId = (day: string) => 'local-' + day
const scheduledIdPattern = /^local-\d{4}-\d{2}-\d{2}$/

export class AuthorExperienceRepository {
  constructor(private readonly db: Database.Database) {
    db.transaction(() => {
      const hadScheduleRuns = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'author_reading_schedule_runs'").get()
      db.exec(schema)
      if (!this.hasReenrollmentColumn(db)) db.exec('ALTER TABLE author_reading_restrictions ADD COLUMN reenrolledSourceId TEXT')
      this.discoverSkippedUnits()
      if (!hadScheduleRuns) {
        db.exec(`INSERT OR IGNORE INTO author_reading_schedule_runs (day, sourceId, status)
          SELECT substr(requestId, 7), sourceId, status FROM author_reading_runs
          WHERE requestId GLOB 'local-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' ORDER BY rowid`)
      }
    }).immediate()
  }

  private discoverSkippedUnits() {
    const decisions = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'author_learning_decisions'").get()
    if (!decisions) return
    this.db.exec(`
      INSERT OR IGNORE INTO author_reading_gaps (sourceId, ordinal)
      SELECT units.sourceId, units.ordinal FROM author_learning_decisions d
      JOIN author_reading_units units ON units.sourceId = d.sourceId AND d.locator = '第' || units.ordinal || '段'
      JOIN author_reading_sources b ON b.id = units.sourceId AND units.ordinal < b.nextOrdinal
      WHERE d.code = 'reading_model_unavailable' AND d.origin = 'txt' AND d.operationKey GLOB 'read-skip:*';
      UPDATE author_reading_sources SET state = 'ready', revision = revision + 1
      WHERE state = 'completed' AND EXISTS (
        SELECT 1 FROM author_reading_gaps g WHERE g.sourceId = author_reading_sources.id AND g.repairedAt IS NULL
      );
    `)
  }

  interrupt() {
    this.db.transaction(() => {
      this.db.exec(`UPDATE author_reading_sources SET state = CASE WHEN EXISTS (
        SELECT 1 FROM author_reading_schedule_runs s WHERE s.sourceId = author_reading_sources.id AND s.status = 'running'
      ) OR EXISTS (
        SELECT 1 FROM author_reading_batches b WHERE b.sourceId = author_reading_sources.id AND b.status = 'running'
      ) OR EXISTS (
        SELECT 1 FROM author_reading_runs r WHERE r.sourceId = author_reading_sources.id
          AND r.status = 'running' AND r.requestId GLOB 'full-window-*'
      ) THEN 'ready' ELSE 'paused' END, revision = revision + 1 WHERE state = 'reading'`)
      this.db.exec("UPDATE author_reading_runs SET status = 'interrupted' WHERE status = 'running'")
      this.db.exec("UPDATE author_reading_batches SET status = 'interrupted', reason = 'interrupted' WHERE status = 'running'")
      this.db.prepare(`UPDATE author_reading_schedule_runs SET status = 'interrupted', reason = 'interrupted', finishedAt = ?
        WHERE status = 'running'`).run(Date.now())
      for (const plan of this.plans().filter(item => item.status === 'running')) {
        this.savePlanProgress(plan, this.source(plan.sourceId), 'paused', 'AUTHOR_READING_INTERRUPTED')
      }
    }).immediate()
  }

  source(id: string) {
    if (!validReadingId(id)) throw new Error('AUTHOR_READING_INVALID_ID')
    const row = this.db.prepare('SELECT * FROM author_reading_sources WHERE id = ?').get(id) as Source | undefined
    if (!row) throw new Error('AUTHOR_READING_SOURCE_NOT_FOUND')
    return row
  }

  current(input: ReadingMutation) {
    const row = this.source(input?.sourceId)
    if (row.revision !== input.expectedRevision) throw new Error('AUTHOR_READING_REVISION_CONFLICT')
    return row
  }

  list(): ReadingBook[] {
    const latest = this.db.prepare(`SELECT day, ordinal, startedAt, finishedAt, status, reason FROM author_reading_schedule_runs
      WHERE sourceId = ? ORDER BY rowid DESC LIMIT 1`)
    return (this.db.prepare('SELECT * FROM author_reading_sources ORDER BY rowid DESC').all() as Source[])
      .map(({ sha256: _sha256, scheduled, ...row }) => {
        const run = latest.get(row.id) as ScheduleRow | undefined
        const pendingRepairs = this.gapCount(row.id)
        return {
          ...row, scheduled: scheduled === 1, ...(pendingRepairs ? { pendingRepairs } : {}),
          chapterTitle: this.unit(row.id, this.firstGap(row.id) ?? row.nextOrdinal)?.title,
          ...(run ? { lastScheduledRun: {
            day: run.day, ordinal: run.ordinal ?? undefined, startedAt: run.startedAt ?? undefined,
            finishedAt: run.finishedAt ?? undefined, status: run.status, reason: run.reason ?? undefined,
          } } : {}),
        }
      })
  }

  /** Lists durable learning goals. The source itself remains the canonical
   * bookmark and is shared by the 12-chapter trial and the full-book goal. */
  plans(sourceId?: string): ReadingPlan[] {
    if (sourceId !== undefined) this.source(sourceId)
    const rows = (this.db.prepare(`SELECT * FROM author_reading_plans
      ${sourceId === undefined ? '' : 'WHERE sourceId = ?'} ORDER BY updatedAt DESC, rowid DESC`)
      .all(...(sourceId === undefined ? [] : [sourceId])) as Array<ReadingPlan & { error: string | null }>)
    return rows.map(({ error, ...row }) => ({ ...row, ...(error ? { error } : {}) }))
  }

  plan(id: string): ReadingPlan | undefined {
    if (!validReadingId(id)) throw new Error('AUTHOR_READING_INVALID_ID')
    const row = this.db.prepare('SELECT * FROM author_reading_plans WHERE id = ?').get(id) as (ReadingPlan & { error: string | null }) | undefined
    if (!row) return undefined
    const { error, ...rest } = row
    return { ...rest, ...(error ? { error } : {}) }
  }

  currentPlan(input: ReadingPlanMutation): ReadingPlan {
    if (!validReadingId(input?.id) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new Error('AUTHOR_READING_INVALID_PLAN')
    }
    const plan = this.plan(input.id)
    if (!plan) throw new Error('AUTHOR_READING_PLAN_NOT_FOUND')
    if (plan.revision !== input.expectedRevision) throw new Error('AUTHOR_READING_PLAN_REVISION_CONFLICT')
    return plan
  }

  createPlan(input: ReadingPlanCreate): ReadingPlan {
    if (!input || !validReadingId(input.sourceId) || !['trial12', 'full'].includes(input.kind)) {
      throw new Error('AUTHOR_READING_INVALID_PLAN')
    }
    return this.db.transaction(() => {
      const source = this.source(input.sourceId)
      const target = input.kind === 'full' ? source.endOrdinal : (() => {
        // `chapterOrdinal` starts at 1 for a preface. Count from the first
        // titled chapter so a preface does not turn a 12-chapter trial into
        // an 11-chapter trial.
        const firstHeading = this.db.prepare(`SELECT min(CAST(json_extract(content, '$.chapterOrdinal') AS INTEGER))
          FROM author_reading_units WHERE sourceId = ? AND coalesce(json_extract(content, '$.title'), '') <> '正文'`)
          .pluck().get(source.id) as number | null
        if (firstHeading === null) return source.endOrdinal
        return this.db.prepare(`SELECT max(CAST(json_extract(content, '$.ordinal') AS INTEGER))
          FROM author_reading_units WHERE sourceId = ? AND CAST(json_extract(content, '$.chapterOrdinal') AS INTEGER) <= ?`)
          .pluck().get(source.id, firstHeading + 11) as number | null
      })()
      const targetOrdinal = Math.max(source.startOrdinal, Math.min(source.endOrdinal, target ?? source.endOrdinal))
      const existing = this.plans(source.id).find(plan => plan.kind === input.kind &&
        plan.startOrdinal === source.startOrdinal && plan.targetOrdinal === targetOrdinal)
      if (existing) return existing
      const progressOrdinal = this.planProgress({ startOrdinal: source.startOrdinal, targetOrdinal }, source)
      const now = Date.now()
      const id = randomUUID()
      this.db.prepare(`INSERT INTO author_reading_plans
        (id, sourceId, kind, startOrdinal, targetOrdinal, progressOrdinal, status, revision, createdAt, updatedAt, error)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)`).run(id, source.id, input.kind, source.startOrdinal, targetOrdinal,
        progressOrdinal, progressOrdinal === targetOrdinal ? 'completed' : 'ready', now, now)
      return this.plan(id)!
    }).immediate()
  }

  startPlan(input: ReadingPlanMutation): ReadingPlan {
    return this.updatePlan(input, 'running')
  }

  pausePlan(input: ReadingPlanMutation): ReadingPlan {
    return this.updatePlan(input, 'paused')
  }

  updatePlan(input: ReadingPlanMutation, status: 'running' | 'paused'): ReadingPlan {
    return this.db.transaction(() => {
      const current = this.currentPlan(input)
      if (current.status === 'completed') return current
      if (status === 'running' && current.status === 'running') throw new Error('AUTHOR_READING_BUSY')
      return this.savePlanProgress(current, this.source(current.sourceId), status)
    }).immediate()
  }

  finishPlanRun(id: string, status: 'completed' | 'paused' | 'failed', error?: string): ReadingPlan | undefined {
    return this.db.transaction(() => {
      const current = this.plan(id)
      if (current?.status !== 'running') return current
      return this.savePlanProgress(current, this.source(current.sourceId), status, error)
    }).immediate()
  }

  markPlanProgress(id: string, progressOrdinal: number, status?: ReadingPlanStatus, error?: string) {
    if (!validReadingId(id) || !Number.isSafeInteger(progressOrdinal)) throw new Error('AUTHOR_READING_INVALID_PLAN')
    return this.db.transaction(() => {
      const current = this.plan(id)
      if (!current) return undefined
      const source = this.source(current.sourceId)
      const requested = Math.min(current.targetOrdinal, Math.max(current.startOrdinal - 1, progressOrdinal))
      const effective = this.planProgress(current, source)
      const progress = Math.max(current.progressOrdinal, Math.min(effective, requested))
      const nextStatus = effective >= current.targetOrdinal ? 'completed' : status ?? current.status
      if (nextStatus === 'completed') error = undefined
      if (nextStatus === 'completed' && progress < current.targetOrdinal) return current
      if (current.progressOrdinal === progress && current.status === nextStatus && current.error === error) return current
      this.db.prepare(`UPDATE author_reading_plans SET status = ?, progressOrdinal = ?, revision = revision + 1,
        updatedAt = ?, error = ? WHERE id = ?`).run(nextStatus, progress, Date.now(), error?.slice(0, 300) ?? null, id)
      return this.plan(id)
    }).immediate()
  }

  private planProgress(plan: Pick<ReadingPlan, 'startOrdinal' | 'targetOrdinal'>, source: Source) {
    const next = this.firstGap(source.id) ?? source.nextOrdinal
    return Math.min(plan.targetOrdinal, Math.max(plan.startOrdinal - 1, next - 1))
  }

  private savePlanProgress(plan: ReadingPlan, source: Source, status: ReadingPlanStatus, error?: string): ReadingPlan {
    const progress = this.planProgress(plan, source)
    if (progress === plan.targetOrdinal) {
      status = 'completed'
      error = undefined
    } else if (status === 'completed') {
      throw new Error('AUTHOR_READING_PLAN_INCOMPLETE')
    }
    if (plan.progressOrdinal === progress && plan.status === status && plan.error === error) return plan
    this.db.prepare(`UPDATE author_reading_plans SET status = ?, progressOrdinal = ?, revision = revision + 1,
      updatedAt = ?, error = ? WHERE id = ?`).run(status, progress, Date.now(), error?.slice(0, 300) ?? null, plan.id)
    return this.plan(plan.id)!
  }

  firstGap(sourceId: string): number | undefined {
    return this.db.prepare(`SELECT ordinal FROM author_reading_gaps WHERE sourceId = ?
      AND repairedAt IS NULL ORDER BY ordinal LIMIT 1`).pluck().get(sourceId) as number | undefined
  }

  private gapCount(sourceId: string) {
    return this.db.prepare(`SELECT count(*) FROM author_reading_gaps WHERE sourceId = ?
      AND repairedAt IS NULL`).pluck().get(sourceId) as number
  }

  hasGap(sourceId: string, ordinal: number) {
    return Boolean(this.db.prepare(`SELECT 1 FROM author_reading_gaps WHERE sourceId = ?
      AND ordinal = ? AND repairedAt IS NULL`).pluck().get(sourceId, ordinal))
  }

  unit(id: string, ordinal: number): AuthorReadingUnit | undefined {
    const row = this.db.prepare('SELECT content FROM author_reading_units WHERE sourceId = ? AND ordinal = ?')
      .get(id, ordinal) as { content: string } | undefined
    return row && JSON.parse(row.content)
  }

  private sourceByDigest(sha256: string) {
    return this.db.prepare('SELECT * FROM author_reading_sources WHERE sha256 = ?').get(sha256) as Source | undefined
  }

  enrollmentStatus(index: AuthorReadingIndex) {
    const existing = this.sourceByDigest(index.sha256)
    if (!existing) {
      const removed = this.db.prepare('SELECT 1 FROM author_reading_restrictions WHERE sha256 = ? AND deleted = 1')
        .get(index.sha256)
      return { previouslyRemoved: Boolean(removed), preserveChapterBreaks: false }
    }
    return { previouslyRemoved: false, preserveChapterBreaks: !this.matchesSourceIndex(existing, index) }
  }

  private matchesSourceIndex(source: Source, index: AuthorReadingIndex) {
    return [source.startOrdinal, source.endOrdinal].every(ordinal => {
      const stored = this.unit(source.id, ordinal)
      const incoming = index.units[ordinal - 1]
      return stored && incoming && stored.start === incoming.start && stored.hash === incoming.hash &&
        stored.chapterOrdinal === incoming.chapterOrdinal && stored.title === incoming.title
    })
  }

  enroll(index: AuthorReadingIndex, input: ReadingEnroll, onEnroll?: (sourceId: string) => void) {
    const { startOrdinal, endOrdinal, usage } = input
    if (!Number.isSafeInteger(startOrdinal) || !Number.isSafeInteger(endOrdinal) || startOrdinal < 1 ||
      endOrdinal < startOrdinal || endOrdinal > index.units.length || !validSourceUse(usage) ||
      input.extend !== undefined && typeof input.extend !== 'boolean' ||
      input.scheduled !== undefined && typeof input.scheduled !== 'boolean' ||
      input.reenrollRemoved !== undefined && typeof input.reenrollRemoved !== 'boolean') {
      throw new Error('AUTHOR_READING_INVALID_RANGE')
    }
    return this.db.transaction(() => {
      const existing = this.sourceByDigest(index.sha256)
      const restriction = this.db.prepare('SELECT reenrolledSourceId FROM author_reading_restrictions WHERE sha256 = ? AND deleted = 1')
        .get(index.sha256) as { reenrolledSourceId: string | null } | undefined
      if (restriction && (existing ? existing.id !== restriction.reenrolledSourceId : !input.reenrollRemoved)) {
        throw new Error('AUTHOR_READING_SOURCE_REMOVED')
      }
      if (existing) {
        if (input.extend) this.extend(existing, index, input)
        onEnroll?.(existing.id)
        return existing.id
      }
      const id = randomUUID()
      this.db.prepare(`INSERT INTO author_reading_sources (id,sha256,title,usage,revision,startOrdinal,nextOrdinal,endOrdinal,state,scheduled)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?, 'ready', ?)`)
        .run(id, index.sha256, index.title, usage, startOrdinal, startOrdinal, endOrdinal, Number(input.scheduled === true))
      const insert = this.db.prepare('INSERT INTO author_reading_units VALUES (?, ?, ?)')
      for (const unit of index.units.slice(startOrdinal - 1, endOrdinal)) insert.run(id, unit.ordinal, JSON.stringify(unit))
      // Keep the deletion as a restriction on every earlier source ID.
      if (restriction) this.db.prepare('UPDATE author_reading_restrictions SET reenrolledSourceId = ?, usage = NULL WHERE sha256 = ?')
        .run(id, index.sha256)
      onEnroll?.(id)
      return id
    }).immediate()
  }

  private extend(source: Source, index: AuthorReadingIndex, input: ReadingEnroll) {
    if (source.state === 'reading') throw new Error('AUTHOR_READING_BUSY')
    if (source.startOrdinal !== input.startOrdinal || source.endOrdinal > input.endOrdinal || source.usage !== input.usage) {
      throw new Error('AUTHOR_READING_EXTENSION_CONFLICT')
    }
    if (source.endOrdinal === input.endOrdinal) return
    if (!this.matchesSourceIndex(source, index)) throw new Error('AUTHOR_READING_SOURCE_CHANGED')
    const insert = this.db.prepare('INSERT INTO author_reading_units VALUES (?, ?, ?)')
    for (const unit of index.units.slice(source.endOrdinal, input.endOrdinal)) {
      insert.run(source.id, unit.ordinal, JSON.stringify(unit))
    }
    this.db.prepare(`UPDATE author_reading_sources SET endOrdinal = ?, revision = revision + 1,
      state = CASE WHEN state = 'completed' THEN 'ready' ELSE state END WHERE id = ?`).run(input.endOrdinal, source.id)
  }

  reserve(input: ReadingStep, scheduledDay?: string, repairOrdinal?: number) {
    if (!validReadingId(input?.requestId) || (scheduledDay
      ? !scheduledIdPattern.test(input.requestId) || input.requestId !== scheduledRequestId(scheduledDay)
      : scheduledIdPattern.test(input.requestId))) {
      throw new Error('AUTHOR_READING_INVALID_REQUEST')
    }
    return this.db.transaction(() => {
      if (scheduledDay && this.usedScheduleDay(scheduledDay)) return null
      const old = this.db.prepare('SELECT sourceId, revision, status FROM author_reading_runs WHERE requestId = ?').get(input.requestId) as
        { sourceId: string; revision: number; status: string } | undefined
      if (old) {
        if (old.sourceId !== input.sourceId || old.revision !== input.expectedRevision) throw new Error('AUTHOR_READING_REPLAY_CONFLICT')
        if (old.status !== 'completed') throw new Error('AUTHOR_READING_REQUEST_FINISHED')
        return null
      }
      const row = this.current(input)
      if (row.state === 'reading') throw new Error('AUTHOR_READING_BUSY')
      const firstGap = this.firstGap(row.id)
      if (firstGap !== repairOrdinal) throw new Error('AUTHOR_READING_REPAIR_REQUIRED')
      if (firstGap === undefined && row.nextOrdinal > row.endOrdinal) return null
      if (scheduledDay) {
        if (row.scheduled !== 1 || row.state !== 'ready' || !this.planAllowsSchedule(row)) return null
        this.db.prepare(`INSERT INTO author_reading_schedule_runs (day, sourceId, ordinal, startedAt, status)
          VALUES (?, ?, ?, ?, 'running')`).run(scheduledDay, row.id, firstGap ?? row.nextOrdinal, Date.now())
      }
      this.db.prepare("INSERT INTO author_reading_runs VALUES (?, ?, ?, 'running')")
        .run(input.requestId, row.id, row.revision)
      this.db.prepare("UPDATE author_reading_sources SET state = 'reading' WHERE id = ?").run(row.id)
      return row
    }).immediate()
  }

  complete(input: ReadingStep, ordinal: number, notes: ExperienceNote[], scheduledDay?: string,
    onCommit?: () => string | undefined, lastOrdinal = ordinal, batch?: { requestId: string; attempt: number },
    repairCount = 0) {
    return this.db.transaction(() => {
      const source = this.current(input)
      const firstGap = this.firstGap(source.id)
      const repair = repairCount > 0
      if (source.state !== 'reading' || (repair ? firstGap : source.nextOrdinal) !== ordinal ||
        (repair ? lastOrdinal >= source.nextOrdinal : firstGap !== undefined) || !Number.isSafeInteger(lastOrdinal) ||
        lastOrdinal < ordinal || lastOrdinal > source.endOrdinal || (scheduledDay && lastOrdinal !== ordinal)) {
        throw new Error('AUTHOR_READING_REVISION_CONFLICT')
      }
      const insert = this.db.prepare('INSERT INTO author_experience_versions VALUES (?, ?, ?, ?)')
      for (const note of notes) {
        if (note.revision !== 1 && this.note(note.id)?.revision !== note.revision - 1) throw new Error('AUTHOR_READING_NOTE_CONFLICT')
        insert.run(note.id, note.revision, source.id, JSON.stringify(note))
      }
      if (repair) {
        const gaps = this.db.prepare(`UPDATE author_reading_gaps SET repairedAt = ?
          WHERE sourceId = ? AND ordinal BETWEEN ? AND ? AND repairedAt IS NULL`)
          .run(Date.now(), source.id, ordinal, lastOrdinal)
        if (gaps.changes !== repairCount) throw new Error('AUTHOR_READING_REPAIR_CHANGED')
      }
      const nextOrdinal = repair ? source.nextOrdinal : lastOrdinal + 1
      const complete = nextOrdinal > source.endOrdinal && this.firstGap(source.id) === undefined
      this.db.prepare('UPDATE author_reading_sources SET state = ?, nextOrdinal = ?, revision = revision + 1 WHERE id = ?')
        .run(complete ? 'completed' : 'ready', nextOrdinal, source.id)
      for (const plan of this.plans(source.id)) {
        if (plan.status === 'ready' || plan.status === 'running') {
          this.savePlanProgress(plan, { ...source, nextOrdinal }, plan.status)
        }
      }
      this.db.prepare("UPDATE author_reading_runs SET status = 'completed' WHERE requestId = ?").run(input.requestId)
      if (scheduledDay) this.finishScheduled(scheduledDay, 'completed')
      if (batch) {
        const result = this.db.prepare(`UPDATE author_reading_batches SET completedCount = completedCount + 1,
          status = CASE WHEN completedCount + 1 = count THEN 'completed' ELSE 'running' END, reason = NULL
          WHERE requestId = ? AND attempt = ? AND status = 'running' AND completedCount < count`)
          .run(batch.requestId, batch.attempt)
        if (!result.changes) throw new Error('AUTHOR_READING_BATCH_CHANGED')
      }
      return onCommit?.()
    }).immediate()
  }

  beginBatch(input: ReadingBatchStep) {
    if (typeof input.requestId !== 'string' || input.requestId.length > 72) throw new Error('AUTHOR_READING_INVALID_BATCH')
    // The source revision advances after each committed unit. The stable batch key
    // therefore excludes the caller's initial revision and validates progress separately.
    const batchInput = digest({ sourceId: input.sourceId, units: input.units ?? 6 })
    return this.db.transaction(() => {
      const prior = this.db.prepare('SELECT * FROM author_reading_batches WHERE requestId = ?')
        .get(input.requestId) as { inputDigest: string; sourceId: string; startOrdinal: number; count: number;
          completedCount: number; attempt: number; status: 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled'; reason: string | null } | undefined
      if (prior) {
        if (prior.inputDigest !== batchInput || prior.sourceId !== input.sourceId) throw new Error('AUTHOR_READING_BATCH_REPLAY_CONFLICT')
        if (prior.status === 'running') throw new Error('AUTHOR_READING_BUSY')
        if (prior.status === 'completed' || prior.status === 'cancelled') return prior
        const source = this.source(input.sourceId)
        if (source.nextOrdinal !== prior.startOrdinal + prior.completedCount) throw new Error('AUTHOR_READING_BATCH_CHANGED')
        this.db.prepare("UPDATE author_reading_batches SET attempt = attempt + 1, status = 'running', reason = NULL WHERE requestId = ?")
          .run(input.requestId)
        return { ...prior, attempt: prior.attempt + 1, status: 'running' as const, reason: null }
      }
      const source = this.current(input)
      if (this.firstGap(source.id) !== undefined) throw new Error('AUTHOR_READING_REPAIR_REQUIRED')
      if (source.state === 'reading' || source.state === 'completed' || source.nextOrdinal > source.endOrdinal) {
        throw new Error(source.state === 'reading' ? 'AUTHOR_READING_BUSY' : 'AUTHOR_READING_COMPLETE')
      }
      let count = 0
      const first = this.unit(source.id, source.nextOrdinal)
      if (!first) throw new Error('AUTHOR_READING_SOURCE_CHANGED')
      while (count < Math.min(input.units ?? 6, source.endOrdinal - source.nextOrdinal + 1)) {
        const unit = this.unit(source.id, source.nextOrdinal + count)
        if (!unit || unit.end - first.start > 20_000) break
        count++
      }
      if (!count) throw new Error('AUTHOR_READING_INVALID_BATCH')
      this.db.prepare(`INSERT INTO author_reading_batches
        (requestId, sourceId, inputDigest, startOrdinal, count, completedCount, attempt, status, reason)
        VALUES (?, ?, ?, ?, ?, 0, 1, 'running', NULL)`)
        .run(input.requestId, source.id, batchInput, source.nextOrdinal, count)
      return { inputDigest: batchInput, startOrdinal: source.nextOrdinal, count, completedCount: 0, attempt: 1,
        status: 'running' as const, reason: null }
    }).immediate()
  }

  batch(input: string) {
    return this.db.prepare('SELECT * FROM author_reading_batches WHERE requestId = ?').get(input) as {
      requestId: string; sourceId: string; inputDigest: string; startOrdinal: number; count: number;
      completedCount: number; attempt: number; status: 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled'; reason: string | null
    } | undefined
  }

  finishBatch(requestId: string, attempt: number, status: 'failed' | 'interrupted' | 'cancelled', reason: string) {
    this.db.prepare(`UPDATE author_reading_batches SET status = ?, reason = ?
      WHERE requestId = ? AND attempt = ? AND status = 'running'`).run(status, reason.slice(0, 100), requestId, attempt)
  }

  fail(input: ReadingStep, reason: string, status: 'failed' | 'cancelled', scheduledDay?: string,
    retryReady = false, onFail?: () => void) {
    this.db.transaction(() => {
      if (!this.db.prepare("UPDATE author_reading_runs SET status = ? WHERE requestId = ? AND status = 'running'")
        .run(status, input.requestId).changes) return
      const missing = reason.startsWith('AUTHOR_READING_SOURCE_')
      this.db.prepare("UPDATE author_reading_sources SET state = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND state = 'reading'")
        .run(missing ? 'needs_source' : scheduledDay || retryReady ? 'ready' : 'paused', input.sourceId, input.expectedRevision)
      if (scheduledDay) this.finishScheduled(scheduledDay, status, reason)
      onFail?.()
    }).immediate()
  }

  private finishScheduled(day: string, status: ReadingScheduleRun['status'], reason: string | null = null) {
    this.db.prepare(`UPDATE author_reading_schedule_runs SET status = ?, finishedAt = ?, reason = ?
      WHERE day = ? AND status = 'running'`).run(status, Date.now(), reason, day)
  }

  pause(input: ReadingMutation) {
    this.db.transaction(() => {
      const row = this.current(input)
      if (row.state === 'completed') return
      this.db.prepare("UPDATE author_reading_sources SET state = 'paused', revision = revision + 1 WHERE id = ?").run(row.id)
      this.db.prepare("UPDATE author_reading_runs SET status = 'cancelled' WHERE sourceId = ? AND status = 'running'").run(row.id)
      this.db.prepare("UPDATE author_reading_batches SET status = 'cancelled', reason = 'paused' WHERE sourceId = ? AND status = 'running'")
        .run(row.id)
      this.db.prepare(`UPDATE author_reading_schedule_runs SET status = 'cancelled', finishedAt = ?, reason = 'paused'
        WHERE sourceId = ? AND status = 'running'`).run(Date.now(), row.id)
    }).immediate()
  }

  setSchedule(input: ReadingMutation & { scheduled: boolean }) {
    if (typeof input?.scheduled !== 'boolean') throw new Error('AUTHOR_READING_INVALID_SCHEDULE')
    this.db.transaction(() => {
      const row = this.current(input)
      if (row.state === 'reading') throw new Error('AUTHOR_READING_BUSY')
      this.db.prepare(`UPDATE author_reading_sources SET scheduled = ?, revision = revision + 1,
        state = CASE WHEN state = 'paused' AND ? = 1 THEN 'ready' ELSE state END WHERE id = ?`)
        .run(Number(input.scheduled), Number(input.scheduled), row.id)
    }).immediate()
  }

  rebind(input: ReadingMutation) {
    const row = this.current(input)
    if (row.state === 'needs_source') this.db.prepare("UPDATE author_reading_sources SET state = 'ready', revision = revision + 1 WHERE id = ?").run(row.id)
  }

  pauseSchedules() {
    return this.db.prepare("UPDATE author_reading_sources SET scheduled = 0, revision = revision + 1 WHERE scheduled = 1").run().changes
  }

  usedScheduleDay(day: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM author_reading_schedule_runs WHERE day = ?').get(day))
  }

  scheduledSources(includeFreeActivity = false): Pick<Source, 'id' | 'revision'>[] {
    const runs = includeFreeActivity ? 'author_reading_runs' : 'author_reading_schedule_runs'
    const sources = this.db.prepare(`SELECT b.* FROM author_reading_sources b
      WHERE b.scheduled = 1 AND b.state = 'ready' AND (b.nextOrdinal <= b.endOrdinal OR
        EXISTS (SELECT 1 FROM author_reading_gaps g WHERE g.sourceId = b.id AND g.repairedAt IS NULL))
      ORDER BY COALESCE((SELECT max(r.rowid) FROM ${runs} r WHERE r.sourceId = b.id), 0), b.rowid`).all() as Source[]
    return sources.filter(source => this.planAllowsSchedule(source)).map(({ id, revision }) => ({ id, revision }))
  }

  private planAllowsSchedule(source: Source) {
    const plans = this.plans(source.id)
    const full = plans.find(plan => plan.kind === 'full')
    if (full && full.status !== 'ready' && full.status !== 'completed') return false
    const trial = plans.find(plan => plan.kind === 'trial12')
    if (!trial) return true
    return trial.status === 'ready' && (this.firstGap(source.id) ?? source.nextOrdinal) <= trial.targetOrdinal
  }

  pastNotes(sourceId: string, before: number, limit: number): ExperienceNote[] {
    return (this.db.prepare(`WITH historical AS (
      SELECT id, max(revision) AS revision
      FROM author_experience_versions WHERE sourceId = ? AND json_extract(content, '$.ordinal') < ?
      AND coalesce(json_extract(content, '$.resolvedAt.ordinal'), 0) < ? GROUP BY id
    ) SELECT v.content FROM historical h JOIN author_experience_versions v ON v.id = h.id AND v.revision = h.revision
    ORDER BY json_extract(v.content, '$.ordinal') DESC, v.rowid DESC LIMIT ?`)
      .all(sourceId, before, before, limit) as { content: string }[])
      .map(row => JSON.parse(row.content) as ExperienceNote)
  }

  recallReadingNotes(sourceId: string, before: number, body: string, limit: number): ExperienceNote[] {
    const recent = this.pastNotes(sourceId, before, limit)
    const matching = (this.db.prepare(`SELECT DISTINCT current.content FROM author_experience_versions current
      JOIN json_each(current.content, '$.clueTerms') clue
      WHERE instr(?, clue.value) > 0 AND current.sourceId = ? AND json_extract(current.content, '$.ordinal') < ?
        AND coalesce(json_extract(current.content, '$.resolvedAt.ordinal'), 0) < ?
        AND current.revision = (SELECT max(version.revision) FROM author_experience_versions version WHERE version.id = current.id)
      ORDER BY current.rowid DESC LIMIT ?`).all(body, sourceId, before, before, Math.floor(limit / 2)) as { content: string }[])
      .map(({ content }) => JSON.parse(content) as ExperienceNote)
    return [...new Map([...matching, ...recent].map(note => [note.id, note])).values()].slice(0, limit)
  }

  notes(sourceId: string, before?: number, limit = 150): ExperienceNote[] {
    this.source(sourceId)
    return (this.db.prepare(`SELECT n.content FROM author_experience_versions n
      WHERE n.sourceId = ? AND n.revision = (SELECT max(v.revision) FROM author_experience_versions v WHERE v.id = n.id)
      AND (? IS NULL OR json_extract(n.content, '$.ordinal') < ?)
      ORDER BY n.rowid DESC LIMIT ?`).all(sourceId, before ?? null, before ?? null, limit) as { content: string }[])
      .map(row => JSON.parse(row.content))
  }

  note(id: string, revision?: number): ExperienceNote | undefined {
    const row = this.db.prepare(`SELECT content FROM author_experience_versions WHERE id = ? AND (? IS NULL OR revision = ?)
      ORDER BY revision DESC LIMIT 1`).get(id, revision ?? null, revision ?? null) as { content: string } | undefined
    return row && JSON.parse(row.content)
  }

  history(sourceId: string, id: string): ExperienceNote[] {
    if (!validReadingId(sourceId) || !validReadingId(id)) throw new Error('AUTHOR_READING_INVALID_ID')
    return (this.db.prepare(`SELECT content FROM author_experience_versions WHERE sourceId = ? AND id = ?
      ORDER BY revision DESC LIMIT 100`).all(sourceId, id) as { content: string }[]).map(row => JSON.parse(row.content))
  }

  feedback(input: ExperienceFeedback, onCommit?: () => void) {
    if (!validReadingId(input?.id) || !validReadingId(input.requestId) ||
      typeof input.text !== 'string' || !input.text.trim() || input.text.length > 1200 ||
      (input.proposePreference !== undefined && typeof input.proposePreference !== 'boolean')) throw new Error('AUTHOR_READING_INVALID_FEEDBACK')
    const checksum = digest([input.id, input.expectedRevision, input.text, ...(input.proposePreference ? [true] : [])])
    return this.db.transaction(() => {
      const prior = this.db.prepare('SELECT digest FROM author_experience_feedback WHERE requestId = ?').pluck().get(input.requestId)
      if (prior) {
        if (prior !== checksum) throw new Error('AUTHOR_READING_REPLAY_CONFLICT')
        return
      }
      const note = this.note(input.id)
      if (!note || note.revision !== input.expectedRevision) throw new Error('AUTHOR_READING_NOTE_CONFLICT')
      const revision = note.revision + 1
      this.db.prepare('INSERT INTO author_experience_versions VALUES (?, ?, ?, ?)').run(note.id, revision, note.sourceId,
        JSON.stringify({ ...note, revision, feedback: input.text.trim() }))
      this.db.prepare('INSERT INTO author_experience_feedback VALUES (?, ?, ?, ?)').run(input.requestId, checksum, note.id, revision)
      return onCommit?.()
    }).immediate()
  }

  setUsage(input: ReadingMutation & { usage: SourceUse }, onCommit?: () => void) {
    if (!validSourceUse(input?.usage)) throw new Error('AUTHOR_READING_INVALID_USAGE')
    this.db.transaction(() => {
      const row = this.current(input)
      this.pause(input)
      this.db.prepare('UPDATE author_reading_sources SET usage = ?, revision = ? WHERE id = ?').run(input.usage, row.revision + 1, row.id)
      if (useLevel[input.usage] < useLevel[row.usage]) {
        this.db.prepare(`INSERT INTO author_reading_restrictions(sha256, deleted, usage) VALUES (?, 0, ?)
          ON CONFLICT(sha256) DO UPDATE SET usage = excluded.usage WHERE deleted = 0 OR reenrolledSourceId = ?`)
          .run(row.sha256, input.usage, row.id)
        this.db.prepare('DELETE FROM author_snapshot_experiences WHERE id IN (SELECT id FROM author_experience_versions WHERE sourceId = ?)').run(row.id)
      }
      onCommit?.()
    }).immediate()
  }

  remove(input: ReadingMutation, onCommit?: () => void) {
    this.db.transaction(() => {
      const row = this.current(input)
      this.db.prepare(`INSERT INTO author_reading_restrictions(sha256, deleted, usage) VALUES (?, 1, NULL)
        ON CONFLICT(sha256) DO UPDATE SET deleted = 1, usage = NULL, reenrolledSourceId = NULL`).run(row.sha256)
      this.erase(row.id)
      onCommit?.()
    }).immediate()
  }

  private erase(id: string) {
    const noteIds = 'SELECT id FROM author_experience_versions WHERE sourceId = ?'
    this.db.prepare(`DELETE FROM author_snapshot_experiences WHERE id IN (${noteIds})`).run(id)
    this.db.prepare(`DELETE FROM author_experience_feedback WHERE id IN (${noteIds})`).run(id)
    this.db.prepare(`UPDATE author_reading_schedule_runs SET sourceId = NULL, ordinal = NULL,
      finishedAt = CASE WHEN status = 'running' THEN ? ELSE finishedAt END,
      status = CASE WHEN status = 'running' THEN 'cancelled' ELSE status END, reason = NULL WHERE sourceId = ?`).run(Date.now(), id)
    this.db.prepare('DELETE FROM author_reading_sources WHERE id = ?').run(id)
  }

  private hasReenrollmentColumn(db: Database.Database) {
    return (db.pragma('table_info(author_reading_restrictions)') as { name: string }[])
      .some(column => column.name === 'reenrolledSourceId')
  }

  replayRestrictions(live: Database.Database) {
    const sourceIdColumn = this.hasReenrollmentColumn(live) ? 'reenrolledSourceId' : 'NULL AS reenrolledSourceId'
    const rows = live.prepare(`SELECT sha256, deleted, usage, ${sourceIdColumn} FROM author_reading_restrictions`).all() as
      { sha256: string; deleted: number; usage: SourceUse | null; reenrolledSourceId: string | null }[]
    for (const row of rows) {
      const source = this.sourceByDigest(row.sha256)
      const permitted = !row.deleted || Boolean(source && source.id === row.reenrolledSourceId)
      if (source) {
        if (!permitted) this.erase(source.id)
        else if (row.usage && useLevel[row.usage] < useLevel[source.usage]) {
          this.db.prepare('UPDATE author_reading_sources SET usage = ?, revision = revision + 1 WHERE id = ?').run(row.usage, source.id)
          this.db.prepare('DELETE FROM author_snapshot_experiences WHERE id IN (SELECT id FROM author_experience_versions WHERE sourceId = ?)').run(source.id)
        }
      }
      this.db.prepare(`INSERT INTO author_reading_restrictions(sha256, deleted, usage, reenrolledSourceId) VALUES (?, ?, ?, ?)
        ON CONFLICT(sha256) DO UPDATE SET deleted = max(deleted, excluded.deleted),
        reenrolledSourceId = CASE WHEN excluded.deleted = 1 THEN excluded.reenrolledSourceId ELSE reenrolledSourceId END,
        usage = CASE WHEN excluded.deleted = 1 THEN excluded.usage
          WHEN deleted = 1 OR usage = 'private' THEN usage ELSE excluded.usage END`)
        .run(row.sha256, row.deleted, permitted ? row.usage : null, permitted ? row.reenrolledSourceId : null)
    }
    return rows.length
  }

  publish(snapshotId: string, versions: { id: string; revision: number }[]) {
    const add = this.db.prepare('INSERT OR IGNORE INTO author_snapshot_experiences VALUES (?, ?, ?)')
    for (const version of versions) add.run(snapshotId, version.id, version.revision)
  }

  eligible(snapshotId?: string): ExperienceNote[] {
    const select = snapshotId
      ? 'JOIN author_snapshot_experiences s ON s.id = v.id AND s.revision = v.revision AND s.snapshotId = ?'
      : 'WHERE v.revision = (SELECT max(r.revision) FROM author_experience_versions r WHERE r.id = v.id)'
    return (this.db.prepare(`SELECT v.content FROM author_experience_versions v
      JOIN author_reading_sources b ON b.id = v.sourceId AND b.usage = 'writing'
      ${select} ${snapshotId ? 'WHERE' : 'AND'} (
        (json_type(v.content, '$.experience') = 'object'
          AND coalesce(json_extract(v.content, '$.learning.kind'), 'experience') IN ('experience', 'counterexample'))
        OR (json_type(v.content, '$.craft') = 'object'
          AND coalesce(json_extract(v.content, '$.learning.kind'), 'observation') <> 'impression'))
      ORDER BY v.id LIMIT 1500`).all(...(snapshotId ? [snapshotId] : [])) as { content: string }[])
      .map(row => JSON.parse(row.content))
  }
}
