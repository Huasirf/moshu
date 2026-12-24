import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AuthorExperienceRepository } from '../repositories/author-experience-repository'
import { AuthorMemoryRepository } from '../repositories/author-memory-repository'
import { AuthorLearningPolicy } from '../services/author-learning-policy'
import { AuthorCycleLearningMigration } from '../services/author-cycle-learning-migration'

const sha = (input: string | Buffer) => createHash('sha256').update(input).digest('hex')
const sourceCycle = 'source-cycle'
const targetCycle = 'target-cycle'
const sourceId = 'source-book'
const memoryId = 'memory-one'
const noteId = 'experience-one'
const bookSha = 'a'.repeat(64)
const memoryFingerprint = 'b'.repeat(64)

function initialize(db: Database.Database, cycle: string, learning = true) {
  db.pragma('foreign_keys = ON')
  db.exec(`CREATE TABLE author_cycle_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL);
    INSERT INTO author_cycle_identity VALUES (1, '${cycle}');`)
  if (!learning) return
  new AuthorExperienceRepository(db)
  new AuthorMemoryRepository(db)
  new AuthorLearningPolicy(db, 'local-author')
  db.prepare(`INSERT INTO author_reading_sources
    (id,sha256,title,usage,revision,startOrdinal,nextOrdinal,endOrdinal,state,scheduled)
    VALUES (?,?,'fixture.txt','writing',3,1,3,2,'completed',0)`).run(sourceId, bookSha)
  const insertUnit = db.prepare('INSERT INTO author_reading_units VALUES (?,?,?)')
  for (const ordinal of [1, 2]) insertUnit.run(sourceId, ordinal, JSON.stringify({ ordinal, chapterOrdinal: ordinal,
    title: `第${ordinal}章`, start: ordinal * 10, end: ordinal * 10 + 5, startLine: ordinal, endLine: ordinal,
    hash: String(ordinal).repeat(64) }))
  const note = { id: noteId, revision: 1, sourceId, ordinal: 1, notice: '喜欢这个动作。', start: 10, end: 15,
    startLine: 1, endLine: 1, evidence: { ordinal: 1, chapterTitle: '第一章', start: 10, end: 15,
      startLine: 1, endLine: 1, quote: '动作落在纸上。' },
    craft: { favorite: '动作落在纸上。', why: '能看见人物选择。', technique: '用动作呈现选择。',
      boundary: '有时间且行动重要时。', imitation: '她把名单转过去。', outcome: '读者看到变化。', tags: ['动作'] } }
  db.prepare('INSERT INTO author_experience_versions VALUES (?,?,?,?)').run(noteId, 1, sourceId, JSON.stringify(note))
  const style = { experienceEvidence: [{ sourceId, noteId, revision: 1, locator: 'fixture.txt · 第1段' }],
    evidence: [], examplePairs: [], verification: 'single', sceneTags: ['动作'], expectedEffect: '呈现选择' }
  db.prepare(`INSERT INTO author_memories
    (id,authorId,bookId,status,revision,createdAt,updatedAt,fingerprint,title,text,kind,sourceLabel,sourceRef,useWhen,counterexample,styleJson)
    VALUES (?, 'local-author', NULL, 'effective', 1, 1, 1, ?, '动作技法', '用动作呈现选择。', 'technique',
      '阅读学习', 'fixture.txt', '动作影响人物选择时', '紧急时直接行动。', ?)`)
    .run(memoryId, memoryFingerprint, JSON.stringify(style))
  db.prepare(`INSERT INTO author_memory_revisions
    (memoryId,revision,action,reason,at,snapshotJson,restoredFromRevision) VALUES (?,1,'propose',NULL,1,?,NULL)`)
    .run(memoryId, JSON.stringify({ status: 'effective', title: '动作技法', text: '用动作呈现选择。', kind: 'technique',
      sourceLabel: '阅读学习', sourceRef: 'fixture.txt', useWhen: '动作影响人物选择时', counterexample: '紧急时直接行动。',
      styleJson: JSON.stringify(style) }))
  db.prepare(`INSERT INTO author_learning_decisions
    (authorId,operationKey,inputDigest,sourceId,origin,locator,usage,kind,outcome,code,reason,targetId,targetRevision,createdAt,version)
    VALUES ('local-author','decision-1',? ,?,'txt','第1段','writing','technique','admit','verified','有可核验依据',?,1,1,1)`)
    .run('c'.repeat(64), sourceId, memoryId)
  db.prepare(`INSERT INTO author_reading_plans
    (id,sourceId,kind,startOrdinal,targetOrdinal,progressOrdinal,status,revision,createdAt,updatedAt,error)
    VALUES ('plan-trial',?,'trial12',1,2,2,'completed',2,1,2,NULL)`)
    .run(sourceId)
}

describe('isolated author cycle learning migration', () => {
  let directory = ''
  const databases: Database.Database[] = []
  afterEach(async () => {
    for (const db of databases.splice(0)) if (db.open) db.close()
    if (directory) await rm(directory, { recursive: true, force: true })
    directory = ''
  })

  async function fixture(targetWithSchema = true) {
    directory = await mkdtemp(join(tmpdir(), 'moshu-cycle-learning-migration-'))
    const sourcePath = join(directory, 'source.sqlite')
    const source = new Database(sourcePath)
    databases.push(source)
    initialize(source, sourceCycle)
    source.close()
    databases.splice(databases.indexOf(source), 1)
    const targetPath = join(directory, 'target.sqlite')
    const target = new Database(targetPath)
    databases.push(target)
    target.pragma('foreign_keys = ON')
    target.exec(`CREATE TABLE author_cycle_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL);
      INSERT INTO author_cycle_identity VALUES (1, '${targetCycle}');`)
    if (targetWithSchema) {
      new AuthorExperienceRepository(target)
      new AuthorMemoryRepository(target)
      new AuthorLearningPolicy(target, 'local-author')
    }
    return { sourcePath, target }
  }

  it('previews the source read-only and commits only source-linked learning into trial scope', async () => {
    const { sourcePath, target } = await fixture(false)
    const before = sha(await readFile(sourcePath))
    const migration = new AuthorCycleLearningMigration(target)
    const preview = migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })
    expect(preview.blocked).toBe(false)
    expect(preview.counts).toEqual({ units: 2, experienceVersions: 1, experiences: 1,
      learningDecisions: 1, memories: 1, memoryRevisions: 1, plans: 1 })
    expect(tableExists(target, 'author_cycle_learning_migration_batches')).toBe(true)
    expect(sha(await readFile(sourcePath))).toBe(before)

    const result = migration.commit(preview.token)
    expect(result.status).toBe('committed')
    expect(result.alreadyCommitted).toBe(false)
    expect(migration.commit(preview.token).alreadyCommitted).toBe(true)
    expect(target.prepare('SELECT usage,scheduled,state,nextOrdinal FROM author_reading_sources WHERE id=?').get(sourceId))
      .toEqual({ usage: 'trial', scheduled: 0, state: 'completed', nextOrdinal: 3 })
    expect(target.prepare('SELECT count(*) FROM author_experience_versions WHERE sourceId=?').pluck().get(sourceId)).toBe(1)
    expect(target.prepare('SELECT status,revision FROM author_memories WHERE id=?').get(memoryId))
      .toEqual({ status: 'candidate', revision: 2 })
    expect(target.prepare('SELECT count(*) FROM author_reading_plans WHERE sourceId=?').pluck().get(sourceId)).toBe(1)
    expect(target.pragma('foreign_key_check')).toEqual([])
  })

  it('treats a committed source and cycle pair as idempotent across fresh previews', async () => {
    const { sourcePath, target } = await fixture()
    const migration = new AuthorCycleLearningMigration(target)
    const first = migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })
    const committed = migration.commit(first.token)
    const repeated = migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })
    expect(repeated.blocked).toBe(false)
    expect(repeated.classifications.every(item => item.status === 'identical')).toBe(true)
    expect(migration.commit(repeated.token)).toMatchObject({ batchId: committed.batchId, alreadyCommitted: true })
  })

  it('rejects a changed source between preview and commit', async () => {
    const { sourcePath, target } = await fixture()
    const migration = new AuthorCycleLearningMigration(target)
    const preview = migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })
    const source = new Database(sourcePath)
    source.prepare('UPDATE author_reading_sources SET title=? WHERE id=?').run('changed.txt', sourceId)
    source.close()
    expect(() => migration.commit(preview.token)).toThrow('AUTHOR_CYCLE_MIGRATION_PREVIEW_STALE')
    expect(target.prepare('SELECT count(*) FROM author_reading_sources').pluck().get()).toBe(0)
  })

  it('rejects the wrong source cycle and target-cycle changes', async () => {
    const { sourcePath, target } = await fixture()
    const migration = new AuthorCycleLearningMigration(target)
    expect(() => migration.preview(sourcePath, { expectedSourceCycle: 'other-cycle', targetCycle })).toThrow('AUTHOR_CYCLE_MIGRATION_SOURCE_CYCLE_CHANGED')
    target.prepare('UPDATE author_cycle_identity SET id=? WHERE singleton=1').run('changed-target')
    expect(() => migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })).toThrow('AUTHOR_CYCLE_MIGRATION_TARGET_CYCLE_CHANGED')
  })

  it('blocks source conflicts, private restrictions, and revoked memory fingerprints', async () => {
    const { sourcePath, target } = await fixture()
    const migration = new AuthorCycleLearningMigration(target)
    target.prepare(`INSERT INTO author_reading_sources
      (id,sha256,title,usage,revision,startOrdinal,nextOrdinal,endOrdinal,state,scheduled)
      VALUES ('other-book',?,'other.txt','trial',1,1,1,1,'completed',0)`).run(bookSha)
    expect(migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle }).blocked).toBe(true)
    target.prepare('DELETE FROM author_reading_sources').run()
    target.prepare("INSERT INTO author_reading_restrictions(sha256, deleted, usage) VALUES (?,0,'private')").run(bookSha)
    expect(migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle }).problems).toContain('source:source-private')
    target.prepare('DELETE FROM author_reading_restrictions').run()
    target.prepare(`INSERT INTO author_memory_fingerprint_tombstones VALUES ('local-author',NULL,?,'revoked',1)`)
      .run(memoryFingerprint)
    expect(migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle }).problems).toContain('memories:memory-revoked')
  })

  it('rolls back only unchanged batch entities and preserves later unrelated rows', async () => {
    const { sourcePath, target } = await fixture()
    const migration = new AuthorCycleLearningMigration(target)
    const preview = migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })
    const result = migration.commit(preview.token)
    target.prepare(`INSERT INTO author_reading_sources
      (id,sha256,title,usage,revision,startOrdinal,nextOrdinal,endOrdinal,state,scheduled)
      VALUES ('later-book',?,'later.txt','private',1,1,1,1,'completed',0)`).run('d'.repeat(64))
    expect(migration.rollback(result.batchId)).toMatchObject({ rolledBack: true, alreadyRolledBack: false })
    expect(target.prepare('SELECT id FROM author_reading_sources ORDER BY id').pluck().all()).toEqual(['later-book'])
    expect(target.prepare('SELECT status FROM author_cycle_learning_migration_batches WHERE batchId=?').pluck().get(result.batchId))
      .toBe('rolled_back')
    expect(target.pragma('foreign_key_check')).toEqual([])
  })

  it('prevents rollback after a migrated memory is approved', async () => {
    const { sourcePath, target } = await fixture()
    const migration = new AuthorCycleLearningMigration(target)
    const preview = migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })
    const result = migration.commit(preview.token)
    const memory = new AuthorMemoryRepository(target)
    const approved = memory.mutate({ authorId: 'local-author', bookId: null },
      { id: memoryId, expectedRevision: 2, action: 'approve' })
    expect(approved?.status).toBe('effective')
    expect(() => migration.rollback(result.batchId)).toThrow('AUTHOR_CYCLE_MIGRATION_BATCH_IN_USE')
    expect(target.prepare('SELECT id FROM author_reading_sources').pluck().get()).toBe(sourceId)
  })

  it('repairs deleted trial memories from the verified source batch without touching unrelated tombstones', async () => {
    const { sourcePath, target } = await fixture()
    const migration = new AuthorCycleLearningMigration(target)
    const preview = migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })
    const result = migration.commit(preview.token)
    target.prepare(`INSERT INTO author_memory_fingerprint_tombstones
      (authorId,bookId,fingerprint,memoryId,deletedAt) VALUES ('local-author',NULL,?,'unrelated-memory',2)`)
      .run('d'.repeat(64))
    const memories = new AuthorMemoryRepository(target)
    const imported = memories.get({ authorId: 'local-author', bookId: null }, memoryId)!
    memories.mutate({ authorId: 'local-author', bookId: null }, {
      id: imported.id, expectedRevision: imported.revision, action: 'delete',
    })

    const repair = migration.repairTrialCandidates(sourcePath, result.batchId)
    expect(repair).toMatchObject({ batchId: result.batchId, sourceDigest: preview.sourceDigest,
      memoryCount: 1, alreadyRepaired: false })
    expect(memories.get({ authorId: 'local-author', bookId: null }, memoryId))
      .toMatchObject({ status: 'candidate', title: '动作技法', text: '用动作呈现选择。', styleJson: expect.any(String) })
    expect(memories.historyPage({ authorId: 'local-author', bookId: null }, { id: memoryId }).items[0])
      .toMatchObject({ action: 'restore', reason: expect.stringContaining('试学权限降级逻辑误删') })
    expect(target.prepare('SELECT memoryId FROM author_memory_fingerprint_tombstones WHERE fingerprint=?').pluck().get('b'.repeat(64)))
      .toBeUndefined()
    expect(target.prepare('SELECT memoryId FROM author_memory_fingerprint_tombstones WHERE fingerprint=?').pluck().get('d'.repeat(64)))
      .toBe('unrelated-memory')
    expect(migration.repairTrialCandidates(sourcePath, result.batchId)).toMatchObject({
      repairId: repair.repairId, alreadyRepaired: true,
    })
    expect(target.pragma('foreign_key_check')).toEqual([])
  })

  it('rejects candidate repair when the source digest changed', async () => {
    const { sourcePath, target } = await fixture()
    const migration = new AuthorCycleLearningMigration(target)
    const preview = migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })
    const result = migration.commit(preview.token)
    const source = new Database(sourcePath)
    source.prepare('UPDATE author_memories SET title=? WHERE id=?').run('tampered', memoryId)
    source.close()
    const memories = new AuthorMemoryRepository(target)
    const imported = memories.get({ authorId: 'local-author', bookId: null }, memoryId)!
    memories.mutate({ authorId: 'local-author', bookId: null }, {
      id: imported.id, expectedRevision: imported.revision, action: 'delete',
    })
    expect(() => migration.repairTrialCandidates(sourcePath, result.batchId))
      .toThrow('AUTHOR_CYCLE_MIGRATION_PREVIEW_STALE')
    expect(memories.get({ authorId: 'local-author', bookId: null }, memoryId)?.status).toBe('deleted')
  })

  it('preserves a migrated source after later experience is attached to it', async () => {
    const { sourcePath, target } = await fixture()
    const migration = new AuthorCycleLearningMigration(target)
    const preview = migration.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle })
    const result = migration.commit(preview.token)
    target.prepare('INSERT INTO author_experience_versions VALUES (?,?,?,?)')
      .run('later-experience', 1, sourceId, JSON.stringify({ id: 'later-experience', revision: 1, sourceId, ordinal: 2 }))
    expect(() => migration.rollback(result.batchId)).toThrow('AUTHOR_CYCLE_MIGRATION_BATCH_IN_USE')
    expect(target.prepare('SELECT count(*) FROM author_reading_sources WHERE id=?').pluck().get(sourceId)).toBe(1)
    expect(target.prepare('SELECT count(*) FROM author_experience_versions WHERE sourceId=?').pluck().get(sourceId)).toBe(2)
  })
})

function tableExists(db: Database.Database, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name))
}
