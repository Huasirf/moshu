import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import Database from 'better-sqlite3'
import { AuthorMemoryRepository } from '../repositories/author-memory-repository'
import { AuthorExperienceRepository } from '../repositories/author-experience-repository'
import { AuthorLearningPolicy } from './author-learning-policy'

type MigrationScope = { expectedSourceCycle: string; targetCycle: string }
type MigrationCounts = {
  units: number
  experienceVersions: number
  experiences: number
  learningDecisions: number
  memories: number
  memoryRevisions: number
  plans: number
}
type Classification = { kind: string; count: number; status: 'import' | 'identical' | 'conflict' | 'rejected'; reason?: string }
type Preview = {
  token: string
  sourceCycle: string
  targetCycle: string
  source: { id: string; title: string; sha256: string; startOrdinal: number; nextOrdinal: number; endOrdinal: number; state: string }
  sourceDigest: string
  targetDigest: string
  counts: MigrationCounts
  classifications: Classification[]
  blocked: boolean
  problems: string[]
  priorBatchId?: string
  expiresAt: number
}
type Batch = {
  batchId: string
  sourceCycle: string
  targetCycle: string
  sourceDigest: string
  countsJson: string
  counts: MigrationCounts
  status: 'committed' | 'rolled_back'
  createdAt: number
  rolledBackAt: number | null
}
type Entity = { entityType: string; entityId: string; revision?: number; digest: string }
type CandidateRepair = { repairId: string; batchId: string; sourceDigest: string; repairedAt: number; memoryCount: number }

const previewLifetime = 15 * 60_000
const migrationNote = '来自隔离学习周期。培养后写作盲评未达到预设门槛，等待人工复核后再用于正式创作。'
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const canonical = (value: unknown) => JSON.stringify(value)
const rowDigest = (value: unknown) => sha256(canonical(value))
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))

function table(db: Database.Database, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name))
}

function requireTable(db: Database.Database, name: string) {
  if (!table(db, name)) throw new Error('AUTHOR_CYCLE_MIGRATION_SCHEMA_INVALID')
}

function cycleId(db: Database.Database) {
  if (!table(db, 'author_cycle_identity')) throw new Error('AUTHOR_CYCLE_MIGRATION_CYCLE_MISSING')
  const value = db.prepare('SELECT id FROM author_cycle_identity WHERE singleton=1').pluck().get()
  if (typeof value !== 'string' || !value) throw new Error('AUTHOR_CYCLE_MIGRATION_CYCLE_MISSING')
  return value
}

function readJson(value: unknown) {
  if (typeof value !== 'string') throw new Error('AUTHOR_CYCLE_MIGRATION_SOURCE_INVALID')
  try { return JSON.parse(value) as unknown } catch { throw new Error('AUTHOR_CYCLE_MIGRATION_SOURCE_INVALID') }
}

function checkIntegrity(db: Database.Database) {
  if ((db.pragma('quick_check') as Array<{ quick_check: string }>).some(row => row.quick_check !== 'ok')) {
    throw new Error('AUTHOR_CYCLE_MIGRATION_SOURCE_INVALID')
  }
  if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error('AUTHOR_CYCLE_MIGRATION_SOURCE_INVALID')
}

function hashRows(rows: unknown[]) {
  return sha256(canonical(rows))
}

function sourceData(db: Database.Database, expectedCycle: string) {
  checkIntegrity(db)
  if (cycleId(db) !== expectedCycle) throw new Error('AUTHOR_CYCLE_MIGRATION_SOURCE_CYCLE_CHANGED')
  for (const name of ['author_reading_sources', 'author_reading_units', 'author_experience_versions',
    'author_learning_decisions', 'author_memories', 'author_memory_revisions', 'author_reading_plans']) requireTable(db, name)

  const sources = db.prepare('SELECT * FROM author_reading_sources ORDER BY id').all() as Array<Record<string, unknown>>
  if (sources.length !== 1) throw new Error('AUTHOR_CYCLE_MIGRATION_SOURCE_COUNT')
  const source = sources[0]
  if (typeof source.id !== 'string' || typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(source.sha256 as string) ||
    typeof source.title !== 'string' || !Number.isSafeInteger(source.startOrdinal) || !Number.isSafeInteger(source.nextOrdinal) ||
    !Number.isSafeInteger(source.endOrdinal) || source.state !== 'completed' ||
    (source.nextOrdinal as number) !== (source.endOrdinal as number) + 1 ||
    (source.startOrdinal as number) < 1 || (source.endOrdinal as number) < (source.startOrdinal as number)) {
    throw new Error('AUTHOR_CYCLE_MIGRATION_SOURCE_INCOMPLETE')
  }
  const units = db.prepare('SELECT sourceId, ordinal, content FROM author_reading_units WHERE sourceId=? ORDER BY ordinal')
    .all(source.id) as Array<{ sourceId: string; ordinal: number; content: string }>
  const expectedUnitCount = (source.endOrdinal as number) - (source.startOrdinal as number) + 1
  if (units.length !== expectedUnitCount || units.some((unit, index) => {
    const content = readJson(unit.content)
    const ordinal = (source.startOrdinal as number) + index
    return unit.sourceId !== source.id || unit.ordinal !== ordinal || !record(content) || content.ordinal !== ordinal ||
      !Number.isSafeInteger(content.start) || !Number.isSafeInteger(content.end) ||
      (content.end as number) <= (content.start as number) || typeof content.hash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(content.hash)
  })) throw new Error('AUTHOR_CYCLE_MIGRATION_UNITS_INVALID')
  if (table(db, 'author_reading_gaps')) {
    const gap = db.prepare('SELECT 1 FROM author_reading_gaps WHERE sourceId=? AND repairedAt IS NULL LIMIT 1').get(source.id)
    if (gap) throw new Error('AUTHOR_CYCLE_MIGRATION_SOURCE_INCOMPLETE')
  }

  const versions = db.prepare('SELECT id, revision, sourceId, content FROM author_experience_versions WHERE sourceId=? ORDER BY id, revision')
    .all(source.id) as Array<{ id: string; revision: number; sourceId: string; content: string }>
  const latest = new Map<string, number>()
  const revisions = new Map<string, Set<number>>()
  for (const version of versions) {
    const content = readJson(version.content)
    if (!record(content) || content.id !== version.id || content.revision !== version.revision || content.sourceId !== source.id ||
      !Number.isSafeInteger(content.ordinal) || (content.ordinal as number) < (source.startOrdinal as number) ||
      (content.ordinal as number) > (source.endOrdinal as number)) throw new Error('AUTHOR_CYCLE_MIGRATION_EXPERIENCE_INVALID')
    latest.set(version.id, version.revision)
    const noteRevisions = revisions.get(version.id) ?? new Set<number>()
    noteRevisions.add(version.revision)
    revisions.set(version.id, noteRevisions)
  }
  const decisions = db.prepare('SELECT * FROM author_learning_decisions WHERE sourceId=? ORDER BY id').all(source.id) as Array<Record<string, unknown>>
  if (decisions.some(item => item.sourceId !== source.id || item.authorId !== 'local-author' || typeof item.operationKey !== 'string')) {
    throw new Error('AUTHOR_CYCLE_MIGRATION_DECISIONS_INVALID')
  }
  const memories = (db.prepare("SELECT * FROM author_memories WHERE authorId='local-author' AND bookId IS NULL AND status <> 'deleted' ORDER BY id")
    .all() as Array<Record<string, unknown>>).filter(memory => {
      if (memory.styleJson == null) return false
      const style = readJson(memory.styleJson)
      return record(style) && Array.isArray(style.experienceEvidence) &&
        style.experienceEvidence.some(item => record(item) && item.sourceId === source.id)
    })
  for (const memory of memories) {
    if (typeof memory.id !== 'string' || typeof memory.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(memory.fingerprint) ||
      typeof memory.revision !== 'number' || typeof memory.status !== 'string') throw new Error('AUTHOR_CYCLE_MIGRATION_MEMORY_INVALID')
    if (memory.styleJson != null) {
      const style = readJson(memory.styleJson)
      if (!record(style)) throw new Error('AUTHOR_CYCLE_MIGRATION_MEMORY_INVALID')
      const evidence = style.experienceEvidence
      if (evidence !== undefined && (!Array.isArray(evidence) || evidence.some(item => !record(item) ||
        item.sourceId !== source.id || typeof item.noteId !== 'string' || !revisions.has(item.noteId) ||
        !Number.isSafeInteger(item.revision) || !revisions.get(item.noteId)?.has(Number(item.revision)) || typeof item.locator !== 'string'))) {
        throw new Error('AUTHOR_CYCLE_MIGRATION_MEMORY_EVIDENCE_INVALID')
      }
    }
  }
  const memoryRevisions = memories.flatMap(memory => db.prepare(`SELECT memoryId, revision, action, reason, at, snapshotJson, restoredFromRevision
    FROM author_memory_revisions WHERE memoryId=? ORDER BY revision`).all(String(memory.id)) as Array<Record<string, unknown>>)
  if (memoryRevisions.some(item => typeof item.snapshotJson === 'string' && !record(readJson(item.snapshotJson)))) {
    throw new Error('AUTHOR_CYCLE_MIGRATION_MEMORY_INVALID')
  }
  const plans = db.prepare('SELECT * FROM author_reading_plans WHERE sourceId=? ORDER BY id').all(source.id) as Array<Record<string, unknown>>
  if (plans.some(plan => plan.status !== 'completed' || plan.progressOrdinal !== plan.targetOrdinal ||
    (plan.targetOrdinal as number) > (source.endOrdinal as number))) throw new Error('AUTHOR_CYCLE_MIGRATION_PLAN_INCOMPLETE')

  const components = [sources, units, versions, decisions, memories, memoryRevisions, plans]
  return {
    source: source as Preview['source'], units, versions, decisions, memories, memoryRevisions, plans, latest,
    digest: hashRows(components),
    counts: {
      units: units.length,
      experienceVersions: versions.length,
      experiences: latest.size,
      learningDecisions: decisions.length,
      memories: memories.length,
      memoryRevisions: memoryRevisions.length,
      plans: plans.length,
    } satisfies MigrationCounts,
  }
}

function targetDigest(db: Database.Database, source: ReturnType<typeof sourceData>) {
  const rows = (name: string, sql: string, ...params: unknown[]) => table(db, name) ? db.prepare(sql).all(...params) : []
  const get = (name: string, sql: string, ...params: unknown[]) => table(db, name) ? db.prepare(sql).get(...params) : undefined
  const sourceIds = [source.source.id]
  const experienceIds = [...new Set(source.versions.map(item => item.id))]
  const decisionKeys = source.decisions.map(item => item.operationKey)
  const memoryFingerprints = source.memories.map(item => item.fingerprint)
  const sources = rows('author_reading_sources', 'SELECT * FROM author_reading_sources WHERE id=? OR sha256=? ORDER BY id',
    source.source.id, source.source.sha256)
  const experiences = experienceIds.length && table(db, 'author_experience_versions')
    ? db.prepare(`SELECT * FROM author_experience_versions WHERE id IN (${experienceIds.map(() => '?').join(',')}) ORDER BY id,revision`)
      .all(...experienceIds) : []
  const decisions = decisionKeys.length && table(db, 'author_learning_decisions')
    ? db.prepare(`SELECT * FROM author_learning_decisions WHERE authorId='local-author' AND operationKey IN (${decisionKeys.map(() => '?').join(',')}) ORDER BY id`)
      .all(...decisionKeys) : []
  const memories = memoryFingerprints.length && table(db, 'author_memories')
    ? db.prepare(`SELECT * FROM author_memories WHERE id IN (${source.memories.map(() => '?').join(',')}) OR
      (authorId='local-author' AND bookId IS NULL AND fingerprint IN (${memoryFingerprints.map(() => '?').join(',')})) ORDER BY id`)
      .all(...source.memories.map(item => item.id), ...memoryFingerprints) : []
  const tombstones = memoryFingerprints.length && table(db, 'author_memory_fingerprint_tombstones')
    ? db.prepare(`SELECT authorId, bookId, fingerprint FROM author_memory_fingerprint_tombstones
      WHERE authorId='local-author' AND bookId IS NULL AND fingerprint IN (${memoryFingerprints.map(() => '?').join(',')})
      ORDER BY fingerprint`).all(...memoryFingerprints)
    : []
  const restrictions = rows('author_reading_restrictions', 'SELECT sha256, deleted, usage FROM author_reading_restrictions WHERE sha256=?', source.source.sha256)
  const restriction = get('author_reading_restrictions', 'SELECT sha256, deleted, usage FROM author_reading_restrictions WHERE sha256=?', source.source.sha256)
  const plans = rows('author_reading_plans', 'SELECT * FROM author_reading_plans WHERE sourceId=? ORDER BY id', source.source.id)
  const exactIds = {
    sourceId: get('author_reading_sources', 'SELECT id FROM author_reading_sources WHERE id=?', source.source.id),
    sha: get('author_reading_sources', 'SELECT id FROM author_reading_sources WHERE sha256=?', source.source.sha256),
    experiences: source.versions.filter(item => get('author_experience_versions', 'SELECT 1 FROM author_experience_versions WHERE id=? AND revision=?', item.id, item.revision)).map(item => item.id + ':' + item.revision),
    decisions: source.decisions.filter(item => get('author_learning_decisions', 'SELECT 1 FROM author_learning_decisions WHERE authorId=? AND operationKey=?', item.authorId, item.operationKey)).map(item => item.operationKey),
    memories: source.memories.filter(item => get('author_memories', 'SELECT 1 FROM author_memories WHERE id=? OR (authorId=? AND bookId IS NULL AND fingerprint=?)', item.id, item.authorId, item.fingerprint)).map(item => item.id),
    plans: source.plans.filter(item => get('author_reading_plans', 'SELECT 1 FROM author_reading_plans WHERE id=?', item.id)).map(item => item.id),
  }
  const units = sourceIds.length ? rows('author_reading_units', 'SELECT * FROM author_reading_units WHERE sourceId=? ORDER BY ordinal', source.source.id) : []
  const memoryRevisions = source.memories.length && table(db, 'author_memory_revisions')
    ? db.prepare(`SELECT * FROM author_memory_revisions WHERE memoryId IN (${source.memories.map(() => '?').join(',')}) ORDER BY memoryId,revision`)
      .all(...source.memories.map(item => item.id)) : []
  return { digest: hashRows([sources, units, experiences, decisions, memories, memoryRevisions, tombstones, restrictions, plans, exactIds]),
    tombstones, restriction, exactIds }
}

function makeClassifications(counts: MigrationCounts, target: ReturnType<typeof targetDigest>): Classification[] {
  const conflicts = new Set<string>()
  const { exactIds, restriction, tombstones } = target
  if (exactIds.sourceId || exactIds.sha) conflicts.add('source')
  if (exactIds.experiences.length) conflicts.add('experience')
  if (exactIds.decisions.length) conflicts.add('decision')
  if (exactIds.memories.length || tombstones.length) conflicts.add('memory')
  if (exactIds.plans.length) conflicts.add('plan')
  if (record(restriction) && (restriction.deleted === 1 || restriction.usage === 'private')) conflicts.add('source')
  const items: Classification[] = [
    { kind: 'source', count: 1, status: conflicts.has('source') ? 'conflict' : 'import',
      ...(record(restriction) && restriction.deleted === 1 ? { reason: 'source-deleted' } :
        record(restriction) && restriction.usage === 'private' ? { reason: 'source-private' } : {}) },
    { kind: 'units', count: counts.units, status: conflicts.has('source') ? 'conflict' : 'import' },
    { kind: 'experiences', count: counts.experienceVersions, status: conflicts.has('experience') || conflicts.has('source') ? 'conflict' : 'import' },
    { kind: 'learningDecisions', count: counts.learningDecisions, status: conflicts.has('decision') || conflicts.has('source') ? 'conflict' : 'import' },
    { kind: 'memories', count: counts.memories, status: conflicts.has('memory') || conflicts.has('source') ? 'conflict' : 'import',
      ...(tombstones.length ? { reason: 'memory-revoked' } : {}) },
    { kind: 'memoryRevisions', count: counts.memoryRevisions, status: conflicts.has('memory') || conflicts.has('source') ? 'conflict' : 'import' },
    { kind: 'plans', count: counts.plans, status: conflicts.has('plan') || conflicts.has('source') ? 'conflict' : 'import' },
  ]
  return items
}

function currentEntityDigest(db: Database.Database, item: Omit<Entity, 'digest'>) {
  let row: unknown
  switch (item.entityType) {
    case 'source': row = db.prepare('SELECT * FROM author_reading_sources WHERE id=?').get(item.entityId); break
    case 'unit': row = db.prepare('SELECT * FROM author_reading_units WHERE sourceId=? AND ordinal=?').get(...item.entityId.split(':')); break
    case 'experience': row = db.prepare('SELECT * FROM author_experience_versions WHERE id=? AND revision=?').get(item.entityId, item.revision); break
    case 'decision': row = db.prepare('SELECT * FROM author_learning_decisions WHERE id=?').get(Number(item.entityId)); break
    case 'memory': row = db.prepare('SELECT * FROM author_memories WHERE id=?').get(item.entityId); break
    case 'memoryRevision': row = db.prepare('SELECT * FROM author_memory_revisions WHERE memoryId=? AND revision=?').get(item.entityId, Number(item.revision)); break
    case 'plan': row = db.prepare('SELECT * FROM author_reading_plans WHERE id=?').get(item.entityId); break
    default: throw new Error('AUTHOR_CYCLE_MIGRATION_ENTITY_INVALID')
  }
  return row ? rowDigest(row) : null
}

function createJournal(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS author_cycle_learning_migration_batches (
    batchId TEXT PRIMARY KEY, sourceCycle TEXT NOT NULL, targetCycle TEXT NOT NULL, sourceDigest TEXT NOT NULL,
    countsJson TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('committed','rolled_back')),
    createdAt INTEGER NOT NULL, rolledBackAt INTEGER,
    UNIQUE(sourceCycle,targetCycle,sourceDigest)
  );
  CREATE TABLE IF NOT EXISTS author_cycle_learning_migration_entities (
    batchId TEXT NOT NULL REFERENCES author_cycle_learning_migration_batches(batchId) ON DELETE CASCADE,
    entityType TEXT NOT NULL, entityId TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, digest TEXT NOT NULL,
    PRIMARY KEY(batchId,entityType,entityId,revision)
  );
  CREATE INDEX IF NOT EXISTS author_cycle_learning_migration_entity_idx
    ON author_cycle_learning_migration_entities(entityType,entityId);`)
}

function createRepairJournal(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS author_cycle_learning_migration_repairs (
    repairId TEXT PRIMARY KEY, batchId TEXT NOT NULL UNIQUE REFERENCES author_cycle_learning_migration_batches(batchId),
    sourceDigest TEXT NOT NULL, repairedAt INTEGER NOT NULL, memoryCount INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS author_cycle_learning_migration_repair_entities (
    repairId TEXT NOT NULL REFERENCES author_cycle_learning_migration_repairs(repairId) ON DELETE CASCADE,
    memoryId TEXT NOT NULL, revision INTEGER NOT NULL, digest TEXT NOT NULL,
    PRIMARY KEY(repairId,memoryId)
  );`)
}

export class AuthorCycleLearningMigration {
  private readonly previews = new Map<string, { sourcePath: string; preview: Preview }>()
  private readonly committedTokens = new Map<string, Omit<Batch, 'rolledBackAt'> & { alreadyCommitted: boolean }>()

  constructor(private readonly target: Database.Database) {
    new AuthorExperienceRepository(target)
    new AuthorMemoryRepository(target)
    new AuthorLearningPolicy(target, 'local-author')
    createJournal(target)
    createRepairJournal(target)
  }

  preview(sourcePath: string, scope: MigrationScope): Omit<Preview, 'expiresAt'> {
    if (!existsSync(sourcePath) || typeof scope?.expectedSourceCycle !== 'string' || !scope.expectedSourceCycle ||
      typeof scope.targetCycle !== 'string' || !scope.targetCycle || scope.expectedSourceCycle === scope.targetCycle) {
      throw new Error('AUTHOR_CYCLE_MIGRATION_INVALID_SCOPE')
    }
    if (cycleId(this.target) !== scope.targetCycle) throw new Error('AUTHOR_CYCLE_MIGRATION_TARGET_CYCLE_CHANGED')
    const sourceDb = new Database(sourcePath, { readonly: true, fileMustExist: true })
    let data: ReturnType<typeof sourceData>
    try { data = sourceData(sourceDb, scope.expectedSourceCycle) } finally { sourceDb.close() }
    const target = targetDigest(this.target, data)
    const classifications = makeClassifications(data.counts, target)
    const prior = table(this.target, 'author_cycle_learning_migration_batches')
      ? this.target.prepare(`SELECT batchId,status FROM author_cycle_learning_migration_batches
        WHERE sourceCycle=? AND targetCycle=? AND sourceDigest=?`).get(scope.expectedSourceCycle, scope.targetCycle, data.digest) as
        { batchId: string; status: Batch['status'] } | undefined : undefined
    if (prior?.status === 'committed') {
      for (const item of classifications) if (item.status === 'conflict') item.status = 'identical'
    }
    const problems = classifications.filter(item => item.status === 'conflict').map(item => item.kind + ':' + (item.reason ?? 'target-conflict'))
    if (prior?.status === 'rolled_back') problems.push('batch-already-rolled-back')
    const token = randomUUID()
    const preview: Preview = {
      token, sourceCycle: scope.expectedSourceCycle, targetCycle: scope.targetCycle, source: data.source,
      sourceDigest: data.digest, targetDigest: target.digest, counts: data.counts, classifications,
      ...(prior?.status === 'committed' ? { priorBatchId: prior.batchId } : {}),
      blocked: problems.length > 0, problems, expiresAt: Date.now() + previewLifetime,
    }
    this.previews.set(token, { sourcePath, preview })
    this.expirePreviews()
    const { expiresAt: _expiresAt, ...result } = preview
    return result
  }

  commit(token: string): Omit<Batch, 'rolledBackAt'> & { alreadyCommitted: boolean } {
    const committed = this.committedTokens.get(token)
    if (committed) return { ...committed, alreadyCommitted: true }
    const pending = this.previews.get(token)
    if (!pending || pending.preview.expiresAt < Date.now()) throw new Error('AUTHOR_CYCLE_MIGRATION_PREVIEW_EXPIRED')
    const { preview } = pending
    if (preview.blocked) throw new Error('AUTHOR_CYCLE_MIGRATION_BLOCKED')
    if (cycleId(this.target) !== preview.targetCycle) throw new Error('AUTHOR_CYCLE_MIGRATION_TARGET_CYCLE_CHANGED')
    const sourceDb = new Database(pending.sourcePath, { readonly: true, fileMustExist: true })
    let data: ReturnType<typeof sourceData>
    try { data = sourceData(sourceDb, preview.sourceCycle) } finally { sourceDb.close() }
    const existing = table(this.target, 'author_cycle_learning_migration_batches')
      ? this.target.prepare(`SELECT batchId,sourceCycle,targetCycle,sourceDigest,countsJson,status,createdAt,rolledBackAt
        FROM author_cycle_learning_migration_batches WHERE sourceCycle=? AND targetCycle=? AND sourceDigest=?`)
        .get(preview.sourceCycle, preview.targetCycle, preview.sourceDigest) as Batch | undefined : undefined
    if (existing?.status === 'committed') {
      if (data.digest !== preview.sourceDigest) throw new Error('AUTHOR_CYCLE_MIGRATION_PREVIEW_STALE')
      this.previews.delete(token)
      const result = { batchId: existing.batchId, sourceCycle: existing.sourceCycle, targetCycle: existing.targetCycle,
        sourceDigest: existing.sourceDigest, countsJson: existing.countsJson, counts: JSON.parse(existing.countsJson) as MigrationCounts,
        status: existing.status, createdAt: existing.createdAt, rolledBackAt: null, alreadyCommitted: true }
      this.committedTokens.set(token, result)
      return result
    }
    if (data.digest !== preview.sourceDigest || targetDigest(this.target, data).digest !== preview.targetDigest) {
      throw new Error('AUTHOR_CYCLE_MIGRATION_PREVIEW_STALE')
    }
    if (preview.priorBatchId) throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_ROLLED_BACK')
    const batchId = randomUUID()
    const now = Date.now()
    const insertEntity = this.target.prepare(`INSERT INTO author_cycle_learning_migration_entities
      (batchId,entityType,entityId,revision,digest) VALUES (?,?,?,?,?)`)
    const journal = (entityType: string, entityId: string, revision = 0) => {
      const digest = currentEntityDigest(this.target, { entityType, entityId, revision })
      if (!digest) throw new Error('AUTHOR_CYCLE_MIGRATION_COMMIT_INCOMPLETE')
      insertEntity.run(batchId, entityType, entityId, revision, digest)
    }
    const insertSource = this.target.prepare(`INSERT INTO author_reading_sources
      (id,sha256,title,usage,revision,startOrdinal,nextOrdinal,endOrdinal,state,scheduled)
      VALUES (?,?,?,'trial',?,?,?,?, 'completed',0)`)
    const insertUnit = this.target.prepare('INSERT INTO author_reading_units (sourceId,ordinal,content) VALUES (?,?,?)')
    const insertVersion = this.target.prepare('INSERT INTO author_experience_versions (id,revision,sourceId,content) VALUES (?,?,?,?)')
    const insertDecision = this.target.prepare(`INSERT INTO author_learning_decisions
      (authorId,operationKey,inputDigest,sourceId,origin,locator,usage,kind,outcome,code,reason,targetId,targetRevision,createdAt,version)
      VALUES (?,?,?,?,?,?,?, ?,?,?,?,?,?,?,?)`)
    const insertMemory = this.target.prepare(`INSERT INTO author_memories
      (id,authorId,bookId,status,revision,createdAt,updatedAt,fingerprint,title,text,kind,sourceLabel,sourceRef,useWhen,counterexample,styleJson)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    const insertRevision = this.target.prepare(`INSERT INTO author_memory_revisions
      (memoryId,revision,action,reason,at,snapshotJson,restoredFromRevision) VALUES (?,?,?,?,?,?,?)`)
    const insertPlan = this.target.prepare(`INSERT INTO author_reading_plans
      (id,sourceId,kind,startOrdinal,targetOrdinal,progressOrdinal,status,revision,createdAt,updatedAt,error)
      VALUES (?,?,?,?,?,?,'completed',?,?,?,NULL)`)

    this.target.transaction(() => {
      if (cycleId(this.target) !== preview.targetCycle) throw new Error('AUTHOR_CYCLE_MIGRATION_TARGET_CYCLE_CHANGED')
      const targetNow = targetDigest(this.target, data)
      if (targetNow.digest !== preview.targetDigest) throw new Error('AUTHOR_CYCLE_MIGRATION_PREVIEW_STALE')
      this.target.prepare(`INSERT INTO author_cycle_learning_migration_batches
        (batchId,sourceCycle,targetCycle,sourceDigest,countsJson,status,createdAt,rolledBackAt)
        VALUES (?,?,?,?,?,'committed',?,NULL)`)
        .run(batchId, preview.sourceCycle, preview.targetCycle, preview.sourceDigest, JSON.stringify(data.counts), now)

      const source = data.source
      const sourceRow = data.source as Record<string, unknown>
      insertSource.run(source.id, source.sha256, source.title, Number(sourceRow.revision) + 1,
        source.startOrdinal, source.nextOrdinal, source.endOrdinal)
      journal('source', source.id)
      for (const unit of data.units) {
        insertUnit.run(unit.sourceId, unit.ordinal, unit.content)
        journal('unit', unit.sourceId + ':' + unit.ordinal)
      }
      for (const version of data.versions) {
        insertVersion.run(version.id, version.revision, version.sourceId, version.content)
        journal('experience', version.id, version.revision)
      }
      for (const decision of data.decisions) {
        insertDecision.run(decision.authorId, 'cycle-migration:' + batchId + ':' + decision.operationKey, decision.inputDigest,
          decision.sourceId, decision.origin, decision.locator, decision.usage, decision.kind, decision.outcome,
          decision.code, decision.reason, decision.targetId, decision.targetRevision, decision.createdAt, decision.version)
        const id = Number(this.target.prepare('SELECT last_insert_rowid()').pluck().get())
        journal('decision', String(id))
      }
      for (const memory of data.memories) {
        const downgraded = memory.status === 'effective'
        const revision = Number(memory.revision) + Number(downgraded)
        const status = downgraded ? 'candidate' : memory.status
        insertMemory.run(memory.id, memory.authorId, memory.bookId, status, revision, memory.createdAt, now, memory.fingerprint,
          memory.title, memory.text, memory.kind, memory.sourceLabel, memory.sourceRef, memory.useWhen, memory.counterexample, memory.styleJson)
        journal('memory', String(memory.id))
      }
      for (const revision of data.memoryRevisions) {
        insertRevision.run(revision.memoryId, revision.revision, revision.action, revision.reason, revision.at,
          revision.snapshotJson, revision.restoredFromRevision)
        journal('memoryRevision', revision.memoryId as string, Number(revision.revision))
      }
      for (const memory of data.memories) {
        if (memory.status !== 'effective') continue
        const candidate = { status: 'candidate', title: memory.title, text: memory.text, kind: memory.kind,
          sourceLabel: memory.sourceLabel, sourceRef: memory.sourceRef, useWhen: memory.useWhen,
          counterexample: memory.counterexample, styleJson: memory.styleJson }
        insertRevision.run(memory.id, Number(memory.revision) + 1, 'propose', migrationNote, now,
          JSON.stringify(candidate), null)
        journal('memoryRevision', String(memory.id), Number(memory.revision) + 1)
      }
      for (const plan of data.plans) {
        insertPlan.run(plan.id, plan.sourceId, plan.kind, plan.startOrdinal, plan.targetOrdinal,
          plan.progressOrdinal, plan.revision, plan.createdAt, now)
        journal('plan', String(plan.id))
      }
    }).immediate()
    new AuthorMemoryRepository(this.target).rebuild()
    this.previews.delete(token)
    const result = { batchId, sourceCycle: preview.sourceCycle, targetCycle: preview.targetCycle,
      sourceDigest: preview.sourceDigest, countsJson: JSON.stringify(data.counts), counts: data.counts,
      status: 'committed' as const, createdAt: now, rolledBackAt: null, alreadyCommitted: false }
    this.committedTokens.set(token, result)
    return result
  }

  rollback(batchId: string) {
    const batch = this.target.prepare(`SELECT batchId,sourceCycle,targetCycle,sourceDigest,countsJson,status,createdAt,rolledBackAt
      FROM author_cycle_learning_migration_batches WHERE batchId=?`).get(batchId) as Batch | undefined
    if (!batch) throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_NOT_FOUND')
    if (batch.status === 'rolled_back') return { batchId, rolledBack: true, alreadyRolledBack: true }
    if (cycleId(this.target) !== batch.targetCycle) throw new Error('AUTHOR_CYCLE_MIGRATION_TARGET_CYCLE_CHANGED')
    const entities = this.target.prepare(`SELECT entityType,entityId,revision,digest FROM author_cycle_learning_migration_entities
      WHERE batchId=? ORDER BY CASE entityType WHEN 'decision' THEN 0 WHEN 'memoryRevision' THEN 1 WHEN 'memory' THEN 2
      WHEN 'plan' THEN 3 WHEN 'experience' THEN 4 WHEN 'unit' THEN 5 ELSE 6 END`)
      .all(batchId) as Entity[]
    for (const entity of entities) {
      const actual = currentEntityDigest(this.target, entity)
      if (!actual || actual !== entity.digest) throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_IN_USE')
    }
    const sourceId = entities.find(entity => entity.entityType === 'source')?.entityId
    if (!sourceId) throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_INVALID')
    const coveredExperienceVersions = new Set(entities.filter(entity => entity.entityType === 'experience')
      .map(entity => entity.entityId + ':' + entity.revision))
    const extraExperiences = this.target.prepare('SELECT id,revision FROM author_experience_versions WHERE sourceId=?')
      .all(sourceId) as Array<{ id: string; revision: number }>
    if (extraExperiences.some(item => !coveredExperienceVersions.has(item.id + ':' + item.revision))) {
      throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_IN_USE')
    }
    const coveredPlans = new Set(entities.filter(entity => entity.entityType === 'plan').map(entity => entity.entityId))
    const extraPlans = this.target.prepare('SELECT id FROM author_reading_plans WHERE sourceId=?').pluck().all(sourceId) as string[]
    if (extraPlans.some(id => !coveredPlans.has(id))) throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_IN_USE')
    const coveredDecisions = new Set(entities.filter(entity => entity.entityType === 'decision')
      .map(entity => Number(entity.entityId)))
    const extraDecisions = this.target.prepare('SELECT id FROM author_learning_decisions WHERE sourceId=?').pluck().all(sourceId) as number[]
    if (extraDecisions.some(id => !coveredDecisions.has(id))) throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_IN_USE')
    const noteIds = entities.filter(entity => entity.entityType === 'experience').map(entity => entity.entityId)
    const memoryIds = entities.filter(entity => entity.entityType === 'memory').map(entity => entity.entityId)
    if (noteIds.length && this.target.prepare(`SELECT 1 FROM author_snapshot_experiences WHERE id IN (${noteIds.map(() => '?').join(',')}) LIMIT 1`).get(...noteIds)) {
      throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_IN_USE')
    }
    if (memoryIds.length && table(this.target, 'author_snapshots')) {
      const snapshots = this.target.prepare('SELECT content FROM author_snapshots').pluck().all() as string[]
      if (snapshots.some(value => {
        try {
          const snapshot = JSON.parse(value) as { memoryVersions?: Array<{ id?: string }> }
          return snapshot.memoryVersions?.some(item => memoryIds.includes(item.id ?? ''))
        } catch { return true }
      })) throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_IN_USE')
    }

    const decisionIds = entities.filter(entity => entity.entityType === 'decision').map(entity => Number(entity.entityId))
    const revisionRows = entities.filter(entity => entity.entityType === 'memoryRevision')
    const planIds = entities.filter(entity => entity.entityType === 'plan').map(entity => entity.entityId)
    const units = entities.filter(entity => entity.entityType === 'unit').map(entity => Number(entity.entityId.split(':').at(-1)))
    const experienceRows = entities.filter(entity => entity.entityType === 'experience')
    this.target.transaction(() => {
      if (decisionIds.length) this.target.prepare(`DELETE FROM author_learning_decisions WHERE id IN (${decisionIds.map(() => '?').join(',')})`).run(...decisionIds)
      for (const revision of revisionRows) this.target.prepare('DELETE FROM author_memory_revisions WHERE memoryId=? AND revision=?')
        .run(revision.entityId, revision.revision)
      if (memoryIds.length) {
        this.target.prepare(`DELETE FROM author_memory_fts WHERE memoryId IN (${memoryIds.map(() => '?').join(',')})`).run(...memoryIds)
        this.target.prepare(`DELETE FROM author_memories WHERE id IN (${memoryIds.map(() => '?').join(',')})`).run(...memoryIds)
      }
      if (planIds.length) this.target.prepare(`DELETE FROM author_reading_plans WHERE id IN (${planIds.map(() => '?').join(',')})`).run(...planIds)
      for (const experience of experienceRows) this.target.prepare('DELETE FROM author_experience_versions WHERE id=? AND revision=?')
        .run(experience.entityId, experience.revision)
      for (const ordinal of units) this.target.prepare('DELETE FROM author_reading_units WHERE sourceId=? AND ordinal=?').run(sourceId, ordinal)
      this.target.prepare('DELETE FROM author_reading_sources WHERE id=?').run(sourceId)
      this.target.prepare(`UPDATE author_cycle_learning_migration_batches SET status='rolled_back',rolledBackAt=? WHERE batchId=?`)
        .run(Date.now(), batchId)
    }).immediate()
    new AuthorMemoryRepository(this.target).rebuild()
    return { batchId, rolledBack: true, alreadyRolledBack: false }
  }

  repairTrialCandidates(sourcePath: string, batchId: string) {
    const batch = this.target.prepare(`SELECT batchId,sourceCycle,targetCycle,sourceDigest,countsJson,status,createdAt,rolledBackAt
      FROM author_cycle_learning_migration_batches WHERE batchId=?`).get(batchId) as Batch | undefined
    if (!batch) throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_NOT_FOUND')
    if (batch.status !== 'committed') throw new Error('AUTHOR_CYCLE_MIGRATION_BATCH_NOT_COMMITTED')
    if (cycleId(this.target) !== batch.targetCycle) throw new Error('AUTHOR_CYCLE_MIGRATION_TARGET_CYCLE_CHANGED')
    const prior = this.target.prepare('SELECT repairId,sourceDigest,repairedAt,memoryCount FROM author_cycle_learning_migration_repairs WHERE batchId=?')
      .get(batchId) as Omit<CandidateRepair, 'batchId'> | undefined
    if (prior) return { ...prior, batchId, alreadyRepaired: true }

    const sourceDb = new Database(sourcePath, { readonly: true, fileMustExist: true })
    let data: ReturnType<typeof sourceData>
    try { data = sourceData(sourceDb, batch.sourceCycle) } finally { sourceDb.close() }
    if (data.digest !== batch.sourceDigest) throw new Error('AUTHOR_CYCLE_MIGRATION_PREVIEW_STALE')
    const importedSource = this.target.prepare('SELECT sha256,usage FROM author_reading_sources WHERE id=?')
      .get(data.source.id) as { sha256: string; usage: string } | undefined
    if (importedSource?.sha256 !== data.source.sha256 || importedSource.usage !== 'trial') {
      throw new Error('AUTHOR_CYCLE_MIGRATION_REPAIR_SOURCE_CHANGED')
    }
    const journaledMemories = this.target.prepare(`SELECT entityId FROM author_cycle_learning_migration_entities
      WHERE batchId=? AND entityType='memory' ORDER BY entityId`).pluck().all(batchId) as string[]
    const sourceMemories = [...data.memories].sort((left, right) => String(left.id).localeCompare(String(right.id)))
    if (journaledMemories.length !== sourceMemories.length ||
      journaledMemories.some((id, index) => id !== sourceMemories[index].id)) {
      throw new Error('AUTHOR_CYCLE_MIGRATION_REPAIR_MEMORY_SET_CHANGED')
    }

    const journaledFingerprints = new Map<string, string>()
    for (const memory of sourceMemories) {
      const target = this.target.prepare('SELECT status,revision,fingerprint FROM author_memories WHERE id=?')
        .get(memory.id) as { status: string; revision: number; fingerprint: string | null } | undefined
      const tombstone = this.target.prepare(`SELECT memoryId FROM author_memory_fingerprint_tombstones
        WHERE authorId=? AND bookId IS NULL AND fingerprint=?`).pluck().get(memory.authorId, memory.fingerprint)
      if (!target || target.status !== 'deleted' || target.fingerprint !== null || tombstone !== memory.id) {
        throw new Error('AUTHOR_CYCLE_MIGRATION_REPAIR_MEMORY_CHANGED')
      }
      journaledFingerprints.set(String(memory.id), String(memory.fingerprint))
    }

    const repairId = randomUUID()
    const repairedAt = Date.now()
    const reason = '试学权限降级逻辑误删，已恢复为候选，需人工复核'
    const repairEntity = this.target.prepare(`INSERT INTO author_cycle_learning_migration_repair_entities
      (repairId,memoryId,revision,digest) VALUES (?,?,?,?)`)
    this.target.transaction(() => {
      if (cycleId(this.target) !== batch.targetCycle) throw new Error('AUTHOR_CYCLE_MIGRATION_TARGET_CYCLE_CHANGED')
      const insertRepair = this.target.prepare(`INSERT INTO author_cycle_learning_migration_repairs
        (repairId,batchId,sourceDigest,repairedAt,memoryCount) VALUES (?,?,?,?,?)`)
      insertRepair.run(repairId, batchId, batch.sourceDigest, repairedAt, sourceMemories.length)
      const update = this.target.prepare(`UPDATE author_memories SET status='candidate',revision=?,updatedAt=?,
        fingerprint=?,title=?,text=?,kind=?,sourceLabel=?,sourceRef=?,useWhen=?,counterexample=?,styleJson=?
        WHERE id=? AND status='deleted' AND fingerprint IS NULL`)
      const insertRevision = this.target.prepare(`INSERT INTO author_memory_revisions
        (memoryId,revision,action,reason,at,snapshotJson,restoredFromRevision) VALUES (?,?,'restore',?,?,?,NULL)`)
      for (const memory of sourceMemories) {
        const priorRevision = this.target.prepare('SELECT revision FROM author_memories WHERE id=?').pluck().get(memory.id) as number
        const revision = priorRevision + 1
        const restored = update.run(revision, repairedAt, journaledFingerprints.get(String(memory.id)),
          memory.title, memory.text, memory.kind, memory.sourceLabel, memory.sourceRef, memory.useWhen,
          memory.counterexample, memory.styleJson, memory.id)
        if (restored.changes !== 1) throw new Error('AUTHOR_CYCLE_MIGRATION_REPAIR_MEMORY_CHANGED')
        const snapshot = { status: 'candidate', title: memory.title, text: memory.text, kind: memory.kind,
          sourceLabel: memory.sourceLabel, sourceRef: memory.sourceRef, useWhen: memory.useWhen,
          counterexample: memory.counterexample, styleJson: memory.styleJson }
        insertRevision.run(memory.id, revision, reason, repairedAt, JSON.stringify(snapshot))
        const row = this.target.prepare('SELECT * FROM author_memories WHERE id=?').get(memory.id)
        repairEntity.run(repairId, memory.id, revision, rowDigest(row))
        const removed = this.target.prepare(`DELETE FROM author_memory_fingerprint_tombstones
          WHERE authorId=? AND bookId IS NULL AND fingerprint=? AND memoryId=?`)
          .run(memory.authorId, journaledFingerprints.get(String(memory.id)), memory.id)
        if (removed.changes !== 1) throw new Error('AUTHOR_CYCLE_MIGRATION_REPAIR_TOMBSTONE_CHANGED')
      }
    }).immediate()
    new AuthorMemoryRepository(this.target).rebuild()
    return { repairId, batchId, sourceDigest: batch.sourceDigest, repairedAt,
      memoryCount: sourceMemories.length, alreadyRepaired: false }
  }

  batches(): Batch[] {
    return (this.target.prepare(`SELECT batchId,sourceCycle,targetCycle,sourceDigest,countsJson,status,createdAt,rolledBackAt
      FROM author_cycle_learning_migration_batches ORDER BY createdAt DESC`).all() as Batch[]).map(batch => ({
        ...batch, counts: JSON.parse(batch.countsJson) as MigrationCounts,
      }))
  }

  private expirePreviews() {
    const now = Date.now()
    for (const [token, pending] of this.previews) if (pending.preview.expiresAt <= now) this.previews.delete(token)
  }
}
