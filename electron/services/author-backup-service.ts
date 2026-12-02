import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { AuthorJobRepository } from '../repositories/author-job-repository'
import { AuthorMemoryRepository, type AuthorMemory } from '../repositories/author-memory-repository'
import { AuthorReferenceRepository } from '../repositories/author-reference-repository'
import { AuthorGrowthRepository } from '../repositories/author-growth-repository'
import { AuthorExperienceRepository, experienceTables } from '../repositories/author-experience-repository'
import { pruneExperienceGrowth } from './author-experience-growth'
import { authorOnlineTables } from './author-online-activity'
import { authorConversationTables } from '../repositories/author-conversation-repository'
import { learningTables } from './author-learning-policy'
import { ownerDirectiveTables } from '../repositories/author-owner-directive-repository'
import { AuthorConversationRepository } from '../repositories/author-conversation-repository'
import { AuthorOwnerDirectiveRepository } from '../repositories/author-owner-directive-repository'
import { AuthorLifeRepository, authorLifeTables } from '../repositories/author-life-repository'
import { authorRoomTables } from '../repositories/author-room-repository'
import { legacyImportTables } from './author-legacy-import'
import { authorShelfTables } from '../repositories/author-shelf-repository'
import { AuthorWritingReceiptRepository, authorWritingTables } from '../repositories/author-writing-receipt-repository'

const readingTables = Object.keys(experienceTables) as (keyof typeof experienceTables)[]
const lifeTables = Object.keys(authorLifeTables) as (keyof typeof authorLifeTables)[]
const diaryTables = lifeTables.filter(name => name.startsWith('author_diary_'))
const wakeTables = lifeTables.filter(name => !diaryTables.includes(name))
const roomTables = Object.keys(authorRoomTables) as (keyof typeof authorRoomTables)[]
const connectorColumns = {
  author_media_settings: 'singleton revision discoverBilibili readVideoFrames audioModel allowBilibiliPublish visionModelId audioProfileId',
  author_connector_config: 'id name endpoint audience roomId enabled revision secret receiveCursor',
  author_connector_deliveries: 'id kind target status at finishedAt externalId code signature',
} as const
const connectorTables = Object.keys(connectorColumns) as (keyof typeof connectorColumns)[]
const cycleMigrationTables = [
  'author_cycle_learning_migration_batches', 'author_cycle_learning_migration_entities',
  'author_cycle_learning_migration_repairs', 'author_cycle_learning_migration_repair_entities',
] as const
const originalReadingTables = readingTables.filter(name => name !== 'author_reading_schedule_runs' &&
  name !== 'author_reading_batches' && name !== 'author_reading_gaps' && name !== 'author_reading_plans')

const authorTables = [
  'author_cycle_identity', 'author_jobs', 'author_job_events', 'author_memories', 'author_memory_revisions', 'author_memory_fts',
  'author_references', 'author_snapshots', 'author_runtime_activity', 'author_research_schedules',
  'author_research_runs', 'author_style_imports',
  'author_memory_fingerprint_tombstones', 'author_style_trial_reviews', 'author_memory_batch_reviews', 'author_lesson_feedback',
  'author_growth_profiles', 'author_growth_observations', 'author_reference_intake',
  ...Object.keys(authorOnlineTables), ...Object.keys(authorConversationTables),
  ...Object.keys(learningTables), ...Object.keys(ownerDirectiveTables), ...lifeTables, ...roomTables,
  ...Object.keys(authorShelfTables), ...Object.keys(authorWritingTables),
  ...readingTables, ...connectorTables, ...Object.keys(legacyImportTables), ...cycleMigrationTables,
] as const
type AuthorTable = typeof authorTables[number]
const allowedTables = new Set<string>([...authorTables, ...['data', 'idx', 'content', 'docsize', 'config']
  .map(suffix => `author_memory_fts_${suffix}`)])
const requiredColumns: Record<AuthorTable, string> = {
  author_cycle_identity: 'singleton id',
  author_cycle_learning_migration_batches: 'batchId sourceCycle targetCycle sourceDigest countsJson status createdAt rolledBackAt',
  author_cycle_learning_migration_entities: 'batchId entityType entityId revision digest',
  author_cycle_learning_migration_repairs: 'repairId batchId sourceDigest repairedAt memoryCount',
  author_cycle_learning_migration_repair_entities: 'repairId memoryId revision digest',
  author_jobs: 'id requestId authorId conversationId intent input modelId attachmentIds retryOf status createdAt updatedAt',
  author_job_events: 'jobId sequence type data createdAt',
  author_memories: 'id authorId bookId status revision createdAt updatedAt fingerprint title text kind sourceLabel sourceRef useWhen counterexample',
  author_memory_revisions: 'memoryId revision action reason at',
  author_memory_fts: 'memoryId tokens',
  author_references: 'id authorId bookId kind title abstract source coverage locator certainty status createdAt',
  author_snapshots: 'id content publishedAt',
  author_runtime_activity: 'id pluginId action status at durationMs host code readCount unreadCount quotaDay',
  author_research_schedules: 'id topic dailyTime enabled revision',
  author_research_runs: 'id scheduleId slot topic status at readCount unreadCount refs code',
  author_style_imports: 'id',
  author_memory_fingerprint_tombstones: 'authorId bookId fingerprint memoryId deletedAt',
  author_style_trial_reviews: 'trialId authorId bookId trialRevision fingerprint decision formalMemoryId decidedAt',
  author_memory_batch_reviews: 'requestId requestDigest result',
  author_lesson_feedback: 'id authorId attemptId digest content',
  author_growth_profiles: 'authorId content',
  author_growth_observations: 'id authorId day at diary notified readAt content',
  author_reference_intake: 'id authorId day profileRevision kind deletedAt',
  ...authorOnlineTables, ...authorConversationTables, ...learningTables, ...ownerDirectiveTables, ...authorLifeTables,
  ...authorShelfTables, ...authorWritingTables, ...authorRoomTables,
  ...experienceTables, ...connectorColumns, ...legacyImportTables,
}

export interface AuthorBackupManifest {
  format: 'moshu-author-sqlite/1'
  schemaVersion: number
  createdAt: string
  sizeBytes: number
  sha256: string
  tables: AuthorTable[]
}

export interface AuthorRestorePreview {
  stagePath: string
  stagingDirectory: string
  sourceSha256: string
  schemaVersion: number
  libraryIdentity: 'unverified'
  tableCounts: Partial<Record<AuthorTable, number>>
  replayedDeletions: number
  invalidatedSnapshots: number
  pausedSchedules: number
  interruptedJobs: number
}

async function digest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

function inspectSchema(db: Database.Database) {
  const schemaVersion = db.pragma('user_version', { simple: true }) as number
  // Current author repositories migrate lazily and have never assigned user_version.
  if (schemaVersion !== 0) throw new Error('AUTHOR_BACKUP_UNSUPPORTED_SCHEMA')
  const objects = db.prepare("SELECT name, type, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'")
    .all() as Array<{ name: string; type: string; sql: string | null }>
  const tableObjects = objects.filter(item => item.type === 'table')
  const tables = new Set(tableObjects.map(item => item.name))
  const supportsTable = ({ name, sql }: typeof tableObjects[number]) => {
    if (name === 'author_memory_fts') return /\bUSING\s+fts5\s*\(memoryId\s+UNINDEXED,\s*tokens,\s*tokenize='unicode61'\)$/i.test(sql ?? '')
    return allowedTables.has(name) && !/^CREATE\s+VIRTUAL\s+TABLE\b/i.test(sql ?? '')
  }
  if (!tables.has('author_jobs') || !tables.has('author_job_events') ||
    objects.some(item => item.type !== 'table' && item.type !== 'index') || !tableObjects.every(supportsTable) ||
    tables.has('author_memories') !== tables.has('author_memory_revisions')) {
    throw new Error('AUTHOR_BACKUP_INVALID_SCHEMA')
  }
  const knownTables = authorTables.filter(name => tables.has(name))
  const presentReading = originalReadingTables.filter(name => tables.has(name)).length
  if (readingTables.some(name => tables.has(name)) && presentReading !== originalReadingTables.length) {
    throw new Error('AUTHOR_BACKUP_INVALID_SCHEMA')
  }
  // Diary-only backups predate appointments. Each independently introduced table family must be complete.
  if ([diaryTables, wakeTables, roomTables, connectorTables, cycleMigrationTables]
    .some(group => group.some(name => tables.has(name)) && !group.every(name => tables.has(name)))) {
    throw new Error('AUTHOR_BACKUP_INVALID_SCHEMA')
  }
  for (const table of knownTables) {
    const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>
    const names = new Set(columns.map(column => column.name))
    const missing = requiredColumns[table].split(' ').filter(name => !names.has(name))
    if (missing.some(name => table !== 'author_inbox_reminders' || name !== 'reminderCount')) {
      throw new Error('AUTHOR_BACKUP_INVALID_SCHEMA')
    }
  }
  return { schemaVersion, tables: knownTables }
}

function verifyIntegrity(db: Database.Database) {
  const check = db.pragma('integrity_check(1)', { simple: true })
  if (check !== 'ok' || (db.pragma('foreign_key_check') as unknown[]).length) {
    throw new Error('AUTHOR_BACKUP_INTEGRITY_FAILED')
  }
}

function hasTable(db: Database.Database, table: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table))
}

function replayDeliveryState(live: Database.Database, stage: Database.Database) {
  if (hasTable(live, 'author_autonomy_usage') && hasTable(stage, 'author_autonomy_usage')) {
    const use = stage.prepare('INSERT OR IGNORE INTO author_autonomy_usage(operationId,day,resource,at) VALUES (@operationId,@day,@resource,@at)')
    for (const row of live.prepare('SELECT operationId,day,resource,at FROM author_autonomy_usage').iterate()) use.run(row)
  }
  if (hasTable(live, 'author_connector_deliveries') && hasTable(stage, 'author_connector_deliveries')) {
    const send = stage.prepare(`INSERT INTO author_connector_deliveries(id,kind,target,status,at,finishedAt,externalId,code,signature)
      VALUES (@id,@kind,@target,@status,@at,@finishedAt,@externalId,@code,@signature)
      ON CONFLICT(id) DO UPDATE SET status=excluded.status,finishedAt=excluded.finishedAt,externalId=excluded.externalId,code=excluded.code
      WHERE author_connector_deliveries.signature=excluded.signature AND author_connector_deliveries.status IN ('sending','unknown')`)
    for (const row of live.prepare('SELECT id,kind,target,status,at,finishedAt,externalId,code,signature FROM author_connector_deliveries').iterate()) send.run(row)
  }
  if (hasTable(live, 'author_conversation_events') && hasTable(stage, 'author_conversation_events')) {
    new AuthorConversationRepository(stage, 'local-author')
    const mark = stage.prepare(`UPDATE author_conversation_events SET readAt=coalesce(readAt,@readAt)
      WHERE authorId=@authorId AND id=@id`)
    const redact = stage.prepare(`UPDATE author_conversation_events SET removed=1,text='',topic=NULL,evidence='[]',activityId=NULL
      WHERE authorId=@authorId AND id=@id`)
    for (const row of live.prepare('SELECT id,authorId,readAt,removed FROM author_conversation_events WHERE removed=1 OR readAt IS NOT NULL').iterate() as
      Iterable<{ id: string; authorId: string; readAt: number | null; removed: number }>) {
      mark.run(row)
      if (row.removed) redact.run(row)
    }
    if (hasTable(live, 'author_inbox_reminders') && hasTable(stage, 'author_inbox_reminders')) {
      const liveColumns = new Set((live.pragma('table_info(author_inbox_reminders)') as Array<{ name: string }>).map(column => column.name))
      const hasReminderCount = liveColumns.has('reminderCount')
      const copy = stage.prepare(`INSERT INTO author_inbox_reminders(authorId,eventId,remindAt,lastRemindedAt,dismissed,reminderCount)
        SELECT authorId,eventId,remindAt,lastRemindedAt,dismissed,${hasReminderCount ? 'reminderCount' : '0'} FROM author_inbox_reminders
        WHERE authorId = @authorId AND eventId = @eventId
        ON CONFLICT(authorId,eventId) DO UPDATE SET remindAt=excluded.remindAt,
          lastRemindedAt=excluded.lastRemindedAt,dismissed=excluded.dismissed,
          reminderCount=excluded.reminderCount`)
      for (const row of live.prepare('SELECT authorId,eventId FROM author_inbox_reminders').iterate() as
        Iterable<{ authorId: string; eventId: string }>) copy.run(row)
    }
  }
  if (hasTable(live, 'author_diary_policy')) {
    for (const { authorId } of live.prepare('SELECT authorId FROM author_diary_policy WHERE visible=0').all() as Array<{authorId: string}>) {
      const life = new AuthorLifeRepository(stage, authorId)
      const settings = life.settings()
      if (settings.visible) life.update({ ...settings, visible: false })
    }
  }
  if (hasTable(stage, 'author_growth_profiles')) {
    const saved = stage.prepare('SELECT authorId FROM author_growth_profiles').all() as Array<{authorId: string}>
    for (const { authorId } of saved) {
      const repo = new AuthorGrowthRepository(stage, authorId)
      const earlier = repo.profile()
      const latest = hasTable(live, 'author_growth_profiles')
        ? live.prepare('SELECT content FROM author_growth_profiles WHERE authorId=?').pluck().get(authorId) as string | undefined : undefined
      const current = latest ? JSON.parse(latest) as Partial<typeof earlier> : {}
      repo.settings({ ...earlier, mailEnabled: earlier.mailEnabled && current.mailEnabled === true,
        desktopMailEnabled: earlier.desktopMailEnabled === true && current.desktopMailEnabled === true,
        diaryEnabled: earlier.diaryEnabled && current.diaryEnabled !== false,
        proactiveDailyLimit: Math.min(earlier.proactiveDailyLimit ?? 2, current.proactiveDailyLimit ?? 2),
        proactiveQuietHours: Math.max(earlier.proactiveQuietHours ?? 6, current.proactiveQuietHours ?? 6) })
    }
  }
}

/** Produces a standalone verified SQLite file without overwriting an existing destination. */
export async function createAuthorBackup(db: Database.Database, destinationPath: string): Promise<AuthorBackupManifest> {
  const destination = resolve(destinationPath)
  await mkdir(dirname(destination), { recursive: true })
  const folder = await mkdtemp(join(dirname(destination), '.author-backup-'))
  try {
    const path = join(folder, 'backup.sqlite')
    await db.backup(path)
    const copy = new Database(path, { fileMustExist: true })
    let schema: ReturnType<typeof inspectSchema>
    try {
      copy.pragma('trusted_schema = OFF')
      schema = inspectSchema(copy)
      verifyIntegrity(copy)
      copy.pragma('journal_mode = DELETE')
      if (schema.tables.includes('author_connector_config')) {
        copy.pragma('secure_delete = ON')
        copy.exec('UPDATE author_connector_config SET secret = NULL, enabled = 0')
        copy.exec('VACUUM')
      }
    } finally { copy.close() }
    const manifest: AuthorBackupManifest = {
      format: 'moshu-author-sqlite/1', ...schema, createdAt: new Date().toISOString(),
      sizeBytes: (await stat(path)).size, sha256: await digest(path),
    }
    await copyFile(path, destination, constants.COPYFILE_EXCL)
    return manifest
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

type Tombstone = Pick<AuthorMemory, 'id' | 'authorId' | 'bookId' | 'revision' | 'createdAt' | 'updatedAt' | 'kind'> & { fingerprint: string | null }

function tombstones(db: Database.Database): Tombstone[] {
  const memoryExists = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'author_memories' AND type = 'table'").get()
  const deleted = memoryExists ? db.prepare(`SELECT id, authorId, bookId, revision, createdAt, updatedAt, kind, fingerprint
    FROM author_memories WHERE status = 'deleted'`).all() as Tombstone[] : []
  const ledgerExists = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'author_memory_fingerprint_tombstones' AND type = 'table'").get()
  const ledger = ledgerExists ? db.prepare(`SELECT t.memoryId AS id, t.authorId, t.bookId, COALESCE(m.revision, 1) AS revision,
    COALESCE(m.createdAt, t.deletedAt) AS createdAt, t.deletedAt AS updatedAt, COALESCE(m.kind, 'technique') AS kind, t.fingerprint
    FROM author_memory_fingerprint_tombstones t LEFT JOIN author_memories m ON m.id = t.memoryId`).all() as Tombstone[] : []
  const byId = new Map(deleted.map(item => [item.id, item]))
  for (const item of ledger) byId.set(item.id, { ...byId.get(item.id), ...item })
  return [...byId.values()]
}

function replayTombstones(db: Database.Database, incoming: Tombstone[]) {
  const memory = db.prepare('SELECT authorId, bookId, revision FROM author_memories WHERE id = ?')
  const deleteRow = db.prepare(`UPDATE author_memories SET status = 'deleted', revision = ?, updatedAt = ?,
    fingerprint = NULL, title = '', text = '', sourceLabel = '', sourceRef = NULL, useWhen = NULL, counterexample = NULL, styleJson = NULL
    WHERE id = ?`)
  const insert = db.prepare(`INSERT INTO author_memories (id, authorId, bookId, status, revision, createdAt, updatedAt,
    title, text, kind, sourceLabel) VALUES (@id, @authorId, @bookId, 'deleted', @revision, @createdAt, @updatedAt, '', '', @kind, '')`)
  const scrub = db.prepare(`UPDATE author_memory_revisions SET reason = NULL, snapshotJson = NULL WHERE memoryId = ?`)
  const history = db.prepare(`INSERT INTO author_memory_revisions (memoryId, revision, action, at)
    VALUES (?, ?, 'delete', ?) ON CONFLICT(memoryId, revision) DO UPDATE SET action = 'delete', at = excluded.at,
    restoredFromRevision = NULL`)

  const byId = new Map(tombstones(db).map(item => [item.id, item]))
  for (const entry of incoming) {
    const existing = byId.get(entry.id)
    if (existing && (existing.authorId !== entry.authorId || existing.bookId !== entry.bookId)) {
      throw new Error('AUTHOR_BACKUP_SCOPE_CONFLICT')
    }
    if (!existing || entry.revision >= existing.revision) byId.set(entry.id, entry)
  }
  for (const entry of byId.values()) {
    const row = memory.get(entry.id) as Pick<Tombstone, 'authorId' | 'bookId' | 'revision'> | undefined
    if (row && (row.authorId !== entry.authorId || row.bookId !== entry.bookId)) throw new Error('AUTHOR_BACKUP_SCOPE_CONFLICT')
    const revision = Math.max(row?.revision ?? 0, entry.revision)
    if (row) deleteRow.run(revision, entry.updatedAt, entry.id)
    else insert.run(entry)
    if (entry.fingerprint) db.prepare(`INSERT OR IGNORE INTO author_memory_fingerprint_tombstones
      (authorId, bookId, fingerprint, memoryId, deletedAt) VALUES (?, ?, ?, ?, ?)`)
      .run(entry.authorId, entry.bookId, entry.fingerprint, entry.id, entry.updatedAt)
    scrub.run(entry.id)
    history.run(entry.id, revision, entry.updatedAt)
  }
}

function replayTrialReviews(source: Database.Database, stage: Database.Database) {
  const sourceExists = source.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'author_style_trial_reviews' AND type = 'table'").get()
  const stageExists = stage.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'author_style_trial_reviews' AND type = 'table'").get()
  if (!sourceExists || !stageExists) return
  const rows = source.prepare('SELECT * FROM author_style_trial_reviews').all() as Array<{
    trialId: string; authorId: string; bookId: string | null; trialRevision: number; fingerprint: string
    decision: 'approve' | 'reject'; formalMemoryId: string | null; decidedAt: number
  }>
  const insert = stage.prepare(`INSERT OR IGNORE INTO author_style_trial_reviews
    (trialId, authorId, bookId, trialRevision, fingerprint, decision, formalMemoryId, decidedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const row of rows) {
    const existing = stage.prepare(`SELECT authorId, bookId, fingerprint, decision FROM author_style_trial_reviews WHERE trialId = ?`)
      .get(row.trialId) as { authorId: string; bookId: string | null; fingerprint: string; decision: string } | undefined
    if (existing && (existing.authorId !== row.authorId || existing.bookId !== row.bookId ||
      existing.fingerprint !== row.fingerprint || existing.decision !== row.decision)) {
      throw new Error('AUTHOR_BACKUP_TRIAL_REVIEW_CONFLICT')
    }
    if (row.decision === 'approve') {
      const earlier = stage.prepare(`SELECT trialId FROM author_style_trial_reviews WHERE authorId = ? AND bookId IS ?
        AND fingerprint = ? AND decision = 'approve'`).get(row.authorId, row.bookId, row.fingerprint) as { trialId: string } | undefined
      if (earlier && earlier.trialId !== row.trialId) continue
    }
    insert.run(row.trialId, row.authorId, row.bookId, row.trialRevision, row.fingerprint,
      row.decision, row.formalMemoryId, row.decidedAt)
  }
}

function invalidateSnapshots(db: Database.Database) {
  const remove = db.prepare('DELETE FROM author_snapshots WHERE id = ?')
  const effective = db.prepare("SELECT id, revision FROM author_memories WHERE status = 'effective' AND bookId IS NULL")
    .all() as Array<{ id: string; revision: number }>
  const versions = new Map(effective.map(item => [item.id, item.revision]))
  const snapshots = db.prepare('SELECT id, content FROM author_snapshots').all() as Array<{ id: string; content: string }>
  let invalidated = 0
  for (const { id, content } of snapshots) {
    const snapshot = JSON.parse(content) as { memoryVersions?: Array<{ id: string; revision: number }> }
    if (!Array.isArray(snapshot?.memoryVersions) || snapshot.memoryVersions.some(item => !item ||
      !Number.isSafeInteger(item.revision) || versions.get(item.id) !== item.revision)) {
      invalidated += remove.run(id).changes
    }
  }
  return invalidated
}

function replayReferenceRemovals(liveDb: Database.Database, stage: Database.Database) {
  if (!liveDb.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'author_reference_intake'").get()) return 0
  const removed = liveDb.prepare('SELECT * FROM author_reference_intake WHERE deletedAt IS NOT NULL').all() as Array<{
    id: string; authorId: string; day: string; profileRevision: number; kind: string; deletedAt: number
  }>
  if (!removed.length) return 0
  new AuthorGrowthRepository(stage, removed[0].authorId)
  const refs = new AuthorReferenceRepository(stage)
  const merge = stage.prepare(`INSERT INTO author_reference_intake (id, authorId, day, profileRevision, kind, deletedAt)
    VALUES (@id, @authorId, @day, @profileRevision, @kind, @deletedAt)
    ON CONFLICT(id) DO UPDATE SET deletedAt = coalesce(author_reference_intake.deletedAt, excluded.deletedAt)
    WHERE author_reference_intake.authorId = excluded.authorId`)
  for (const item of removed) {
    if (!merge.run(item).changes) throw new Error('AUTHOR_BACKUP_REFERENCE_SCOPE_CONFLICT')
    refs.remove({ authorId: item.authorId, bookId: null }, item.id)
    new AuthorGrowthRepository(stage, item.authorId).deleteIntake(item.id)
    if (stage.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'author_conversation_events'").get()) {
      new AuthorConversationRepository(stage, item.authorId).redactEvidence({ referenceId: item.id })
    }
  }
  return removed.length
}

/** Recheck the deletion journal again at any later maintenance cutover. This method only prepares a copy. */
export async function prepareAuthorRestore(liveDb: Database.Database, options: {
  sourcePath: string
  stagingDirectory: string
  expectedSha256?: string
}): Promise<AuthorRestorePreview> {
  const source = resolve(options.sourcePath)
  const sourceWal = await stat(`${source}-wal`).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (sourceWal?.size) throw new Error('AUTHOR_BACKUP_REQUIRES_STANDALONE_FILE')
  const directory = resolve(options.stagingDirectory)
  await mkdir(directory, { recursive: true })
  const stagingDirectory = await mkdtemp(join(directory, 'author-restore-'))
  const stagePath = join(stagingDirectory, 'author-core.sqlite')
  try {
    await copyFile(source, stagePath, constants.COPYFILE_EXCL)
    const sourceSha256 = await digest(stagePath)
    if (options.expectedSha256 !== undefined && sourceSha256 !== options.expectedSha256.toLowerCase()) {
      throw new Error('AUTHOR_BACKUP_HASH_MISMATCH')
    }
    const stage = new Database(stagePath, { fileMustExist: true })
    try {
      stage.pragma('trusted_schema = OFF')
      stage.pragma('foreign_keys = ON')
      const { schemaVersion, tables } = inspectSchema(stage)
      verifyIntegrity(stage)
      const cycleId = (db: Database.Database) => hasTable(db, 'author_cycle_identity')
        ? db.prepare('SELECT id FROM author_cycle_identity WHERE singleton=1').pluck().get() : null
      if (cycleId(liveDb) !== cycleId(stage)) throw new Error('AUTHOR_BACKUP_DIFFERENT_CYCLE')
      stage.pragma('journal_mode = DELETE')
      stage.pragma('secure_delete = ON')
      const removed = tombstones(liveDb)
      const liveReading = liveDb.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'author_reading_restrictions' AND type = 'table'").get()
      const reading = liveReading || tables.includes('author_reading_sources') ? new AuthorExperienceRepository(stage) : null
      const counts = stage.transaction(() => {
        const jobs = new AuthorJobRepository(stage)
        const memory = new AuthorMemoryRepository(stage)
        replayDeliveryState(liveDb, stage)
        if (tables.includes('author_media_settings')) {
          stage.exec(`UPDATE author_media_settings SET allowBilibiliPublish = 0, discoverBilibili = 0, readVideoFrames = 0,
            audioModel = '', revision = revision + 1;
            UPDATE author_connector_config SET enabled = 0, secret = NULL, revision = revision + 1;
            UPDATE author_connector_deliveries SET status = 'unknown', code = 'AUTHOR_CONNECTOR_INTERRUPTED' WHERE status = 'sending'`)
        }
        if (tables.includes('author_conversation_events')) {
          const conversation = new AuthorConversationRepository(stage, 'local-author')
          conversation.interruptGrants()
        }
        if (tables.includes('author_owner_directives')) {
          new AuthorOwnerDirectiveRepository(stage, 'local-author')
          if (hasTable(liveDb, 'author_owner_directives')) {
            const redact = stage.prepare("UPDATE author_owner_directives SET active=0, quote='', guidance='', revision=max(revision,?) WHERE id=?")
            for (const row of liveDb.prepare('SELECT id,revision FROM author_owner_directives WHERE active=0').iterate() as Iterable<{ id: string; revision: number }>) redact.run(row.revision, row.id)
          }
        }
        if (tables.includes('author_diary_entries')) {
          new AuthorLifeRepository(stage, 'local-author').interrupt()
          stage.prepare(`UPDATE author_wake_runs SET status = 'cancelled', code = 'restored', updatedAt = ?
            WHERE status IN ('waiting','running')`).run(Date.now())
          stage.exec('UPDATE author_wake_policy SET appointmentsEnabled = 0, revision = revision + 1 WHERE appointmentsEnabled = 1')
        }
        if (tables.includes('author_writing_receipts')) new AuthorWritingReceiptRepository(stage)
        if (tables.includes('author_references')) new AuthorReferenceRepository(stage)
        replayTombstones(stage, removed)
        replayTrialReviews(liveDb, stage)
        const replayedReferenceDeletions = replayReferenceRemovals(liveDb, stage)
        const replayedReadingRestrictions = reading && liveReading ? reading.replayRestrictions(liveDb) : 0
        if (reading && tables.includes('author_activity_events')) stage.prepare(`UPDATE author_activity_events
          SET content = ? WHERE json_extract(content, '$.type') = 'reading' AND NOT EXISTS (
            SELECT 1 FROM author_reading_sources WHERE id = json_extract(author_activity_events.content, '$.sourceId')
          )`).run(JSON.stringify({ type: 'decision', reason: '原书已移除' }))
        if (reading) pruneExperienceGrowth(stage)
        reading?.interrupt()
        const pausedReading = reading?.pauseSchedules() ?? 0
        memory.rebuild()
        stage.exec("INSERT INTO author_memory_fts(author_memory_fts) VALUES ('optimize')")
        const invalidatedSnapshots = tables.includes('author_snapshots') ? invalidateSnapshots(stage) : 0
        const interruptedJobs = jobs.interruptRunning()
        const pausedSchedules = tables.includes('author_research_schedules') ? stage.prepare(`UPDATE author_research_schedules
          SET enabled = 0, revision = revision + 1 WHERE enabled <> 0`).run().changes : 0
        const pausedAutonomy = tables.includes('author_online_policy') ? stage.prepare(`UPDATE author_online_policy
          SET content = json_set(content, '$.enabled', json('false'), '$.revision', json_extract(content, '$.revision') + 1),
            nextAt = NULL WHERE json_extract(content, '$.enabled') = 1`).run().changes : 0
        if (tables.includes('author_activity_runs')) stage.prepare(`UPDATE author_activity_runs
          SET status = 'interrupted', code = 'interrupted', finishedAt = ? WHERE status = 'running'`).run(Date.now())
        if (tables.includes('author_research_runs')) stage.exec(`UPDATE author_research_runs
          SET status = 'interrupted', code = 'interrupted' WHERE status = 'running'`)
        if (tables.includes('author_runtime_activity')) stage.exec(`UPDATE author_runtime_activity
          SET status = 'failed', code = 'interrupted' WHERE status = 'running'`)
        return { invalidatedSnapshots, interruptedJobs, pausedSchedules: pausedSchedules + pausedReading + pausedAutonomy,
          replayedDeletions: removed.length + replayedReferenceDeletions + replayedReadingRestrictions }
      }).immediate()
      stage.exec('VACUUM')
      verifyIntegrity(stage)
      const restored = inspectSchema(stage)
      const tableCounts = Object.fromEntries(restored.tables.map(table => [table,
        stage.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number]))
      return { stagePath, stagingDirectory, sourceSha256, schemaVersion, libraryIdentity: 'unverified',
        tableCounts, ...counts }
    } finally { stage.close() }
  } catch (error) {
    await rm(stagingDirectory, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
