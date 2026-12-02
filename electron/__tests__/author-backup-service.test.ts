import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AuthorJobRepository } from '../repositories/author-job-repository'
import { AuthorMemoryRepository } from '../repositories/author-memory-repository'
import { AuthorSnapshotRepository } from '../repositories/author-snapshot-repository'
import { AuthorGrowthRepository } from '../repositories/author-growth-repository'
import { AuthorReferenceRepository } from '../repositories/author-reference-repository'
import { createAuthorBackup, prepareAuthorRestore } from '../services/author-backup-service'
import { AuthorLifeRepository } from '../repositories/author-life-repository'
import { AuthorOnlineActivity, defaultAuthorAutonomy } from '../services/author-online-activity'

const scope = { authorId: 'fixture-author', bookId: null }
const privateText = 'restoreFixtureWillNeverAppearAfterDeletion'
const retainedText = 'restoreFixtureKeptMemory'
const staging = (folder: string) => join(folder, 'staging')

function fixtureMemory(repo: AuthorMemoryRepository, text: string, bookId: string | null = null) {
  const entry = repo.propose({ ...scope, bookId, kind: 'technique', title: text, text, sourceLabel: text, sourceFingerprint: text })
  return repo.mutate({ ...scope, bookId }, { id: entry.id, expectedRevision: entry.revision, action: 'approve', reason: text })!
}

describe('author backup and isolated restore', () => {
  let folder: string
  let db: Database.Database
  let jobs: AuthorJobRepository
  let memory: AuthorMemoryRepository

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'moshu-author-backup-test-'))
    db = new Database(join(folder, 'live.sqlite'))
    db.pragma('journal_mode = WAL')
    db.pragma('wal_autocheckpoint = 0')
    db.pragma('foreign_keys = ON')
    jobs = new AuthorJobRepository(db)
    memory = new AuthorMemoryRepository(db)
  })

  afterEach(async () => {
    if (db.open) db.close()
    await rm(folder, { recursive: true, force: true })
  })

  it('restores a diary from before wake settings existed and cancels any queued wake on newer backups', async () => {
    const life = new AuthorLifeRepository(db, 'local-author')
    const day = '2026-11-26'
    life.finish(day, life.claim(day, 1000, false)!, { text: '旧版日记', model: 'fixture', at: 1001 })
    life.queueWake('queued-before-backup', Date.now(), 60)
    const current = join(folder, 'with-wake.sqlite')
    await createAuthorBackup(db, current)
    const preview = await prepareAuthorRestore(db, { sourcePath: current, stagingDirectory: staging(folder) })
    const restored = new Database(preview.stagePath)
    try {
      expect(new AuthorLifeRepository(restored, 'local-author').wakeRun('queued-before-backup')).toMatchObject({ status: 'cancelled' })
    } finally { restored.close() }
    db.exec('DROP TABLE author_wake_runs; DROP TABLE author_appointments; DROP TABLE author_wake_policy')
    const old = join(folder, 'diary-only.sqlite')
    await createAuthorBackup(db, old)
    const previous = await prepareAuthorRestore(db, { sourcePath: old, stagingDirectory: staging(folder) })
    const migrated = new Database(previous.stagePath)
    try {
      expect(new AuthorLifeRepository(migrated, 'local-author').row(day)?.text).toBe('旧版日记')
    } finally { migrated.close() }
  })

  it('replays a removed autonomous reference and does not allow it back after restore', async () => {
    const growth = new AuthorGrowthRepository(db, scope.authorId)
    const refs = new AuthorReferenceRepository(db)
    growth.settings({ ...growth.profile(), autoCollectHosts: ['example.com'], autoCollectDailyLimit: 1 })
    const id = 'study-removed'
    const url = 'https://example.com/material'
    expect(growth.intake('unread', url, 'partial', 'Asia/Shanghai')).toBe('candidate')
    expect(growth.intake(id, url, 'ok', 'Asia/Shanghai')).toBe('active')
    expect(growth.intake('budget', url, 'ok', 'Asia/Shanghai')).toBe('candidate')
    refs.create({ ...scope, id, kind: 'reality', title: 'Autonomous', abstract: 'Evidence', source: url,
      coverage: 'Read', locator: 'section 1', certainty: 'reported', status: 'active' })
    const sourcePath = join(folder, 'auto-old.sqlite')
    await createAuthorBackup(db, sourcePath)
    refs.remove(scope, id)
    growth.deleteIntake(id)
    const preview = await prepareAuthorRestore(db, { sourcePath, stagingDirectory: staging(folder) })
    const copy = new Database(preview.stagePath)
    try {
      expect(preview.replayedDeletions).toBe(1)
      expect(new AuthorReferenceRepository(copy).get(scope, id)).toBeNull()
      expect(new AuthorGrowthRepository(copy, scope.authorId).intake(id, url, 'ok', 'Asia/Shanghai')).toBe('removed')
    } finally { copy.close() }
  })

  it('captures committed WAL data in a verified standalone backup and preserves an existing target', async () => {
    const kept = fixtureMemory(memory, retainedText)
    const destination = join(folder, 'saved.sqlite')
    const manifest = await createAuthorBackup(db, destination)
    expect(manifest).toMatchObject({ format: 'moshu-author-sqlite/1', schemaVersion: 0 })
    expect(manifest.tables).toContain('author_memories')
    const bytes = await readFile(destination)
    expect(manifest.sizeBytes).toBe(bytes.length)
    expect(manifest.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
    await expect(createAuthorBackup(db, destination)).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(destination)).toEqual(bytes)
    const copy = new Database(destination, { readonly: true, fileMustExist: true })
    try {
      expect(copy.prepare('SELECT id FROM author_memories').pluck().all()).toEqual([kept.id])
    } finally { copy.close() }
  })

  it('keeps saved diaries and pauses activity scheduling after restore', async () => {
    const at = Date.parse('2026-11-26T14:00:00Z')
    const diary = new AuthorLifeRepository(db, 'local-author')
    const activity = new AuthorOnlineActivity(db)
    diary.finish('2026-11-25', diary.claim('2026-11-25', at, false)!, { text: '今天我想慢些说话。', model: 'fixture', at })
    diary.claim('2026-11-26', at, false)
    const { revision: _revision, ...policy } = defaultAuthorAutonomy
    activity.update({ expectedRevision: 0, policy: { ...policy, enabled: true } }, at)
    activity.begin({ id: 'running-visit', at, kind: 'web', title: '研究', trigger: 'free' })
    const destination = join(folder, 'life.sqlite')
    const manifest = await createAuthorBackup(db, destination)
    expect(manifest.tables).toContain('author_diary_revisions')
    const preview = await prepareAuthorRestore(db, { sourcePath: destination, stagingDirectory: staging(folder) })
    expect(preview.pausedSchedules).toBe(1)
    const stage = new Database(preview.stagePath)
    try {
      const copy = new AuthorLifeRepository(stage, 'local-author')
      expect(copy.row('2026-11-25')).toMatchObject({ text: '今天我想慢些说话。', status: 'written' })
      expect(copy.row('2026-11-26')).toMatchObject({ text: null, status: 'pending', code: 'interrupted' })
      const online = new AuthorOnlineActivity(stage)
      expect(online.settings()).toMatchObject({ policy: { enabled: false, revision: 2 }, nextAt: null })
      expect(online.detail('running-visit')?.status).toBe('interrupted')
    } finally { stage.close() }
  })

  it('replays old and newly added deletion records in staging, keeping the original backup and live state intact', async () => {
    const forgotten = fixtureMemory(memory, privateText)
    const kept = fixtureMemory(memory, retainedText)
    const snapshots = new AuthorSnapshotRepository(db)
    for (const [id, entry] of [['old-snapshot', forgotten], ['working-snapshot', kept]] as const) {
      snapshots.publish({ snapshot: { protocolVersion: 1, snapshotId: id, model: 'fixture', authorName: 'fixture', capabilities: ['write.prose'] },
        modelId: 'fixture', modelVersion: 'fixture', memoryVersions: [{ id: entry.id, revision: entry.revision }] })
    }
    jobs.start({ id: 'job-1', authorId: scope.authorId, requestId: 'fixture', conversationId: 'fixture', intent: 'chat', input: 'fixture', modelId: 'fixture' })
    db.exec(`CREATE TABLE author_research_schedules (id TEXT PRIMARY KEY, topic TEXT, dailyTime TEXT, enabled INTEGER, revision INTEGER);
      INSERT INTO author_research_schedules VALUES ('first-schedule', 'fixture', '10:00', 1, 2)`)
    const destination = join(folder, 'old.sqlite')
    const manifest = await createAuthorBackup(db, destination)
    const another = fixtureMemory(memory, 'fixtureRemovedAfterBackup', 'book-a')
    for (const { id, authorId, bookId, revision } of [forgotten, another]) {
      memory.mutate({ authorId, bookId }, { id, expectedRevision: revision, action: 'delete' })
    }

    const input = { sourcePath: destination, stagingDirectory: staging(folder), expectedSha256: manifest.sha256 }
    const preview = await prepareAuthorRestore(db, input)
    expect(preview).toMatchObject({ sourceSha256: manifest.sha256, libraryIdentity: 'unverified',
      replayedDeletions: 2, invalidatedSnapshots: 1, pausedSchedules: 1, interruptedJobs: 1,
      tableCounts: { author_memories: 3, author_snapshots: 1, author_memory_fts: 1 } })
    const stage = new Database(preview.stagePath, { fileMustExist: true })
    try {
      const restored = new AuthorMemoryRepository(stage)
      expect(restored.search(scope, privateText)).toEqual([])
      expect(restored.search(scope, retainedText).map(entry => entry.id)).toEqual([kept.id])
      expect(restored.historyPage(scope, { id: forgotten.id }).items.every(item => !item.reason && !item.snapshot)).toBe(true)
      expect(restored.list({ ...scope, bookId: 'book-a' })).toEqual([expect.objectContaining({ id: another.id, status: 'deleted', text: '' })])
      expect(new AuthorSnapshotRepository(stage).get('old-snapshot')).toBeNull()
      expect(new AuthorJobRepository(stage).get('job-1')?.status).toBe('interrupted')
      expect(stage.prepare('SELECT enabled, revision FROM author_research_schedules').get()).toEqual({ enabled: 0, revision: 3 })
    } finally { stage.close() }
    expect((await readFile(preview.stagePath)).includes(Buffer.from(privateText))).toBe(false)
    expect((await readFile(destination)).includes(Buffer.from(privateText))).toBe(true)
    expect(jobs.get('job-1')?.status).toBe('queued')
    expect(db.prepare('SELECT enabled FROM author_research_schedules').pluck().get()).toBe(1)

    const stagedAgain = await prepareAuthorRestore(db, { ...input, sourcePath: preview.stagePath, expectedSha256: undefined })
    expect(stagedAgain).toMatchObject({ replayedDeletions: 2, invalidatedSnapshots: 0, pausedSchedules: 0, interruptedJobs: 0 })
    expect(stagedAgain.tableCounts.author_memory_revisions).toBe(preview.tableCounts.author_memory_revisions)
  })

  it('rejects a foreign database, a mismatched manifest, and a live WAL file without leaving staged copies', async () => {
    const unrelatedPath = join(folder, 'unrelated.sqlite')
    const unrelated = new Database(unrelatedPath)
    unrelated.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)')
    unrelated.close()
    await expect(prepareAuthorRestore(db, { sourcePath: unrelatedPath, stagingDirectory: staging(folder) }))
      .rejects.toThrow('AUTHOR_BACKUP_INVALID_SCHEMA')
    await expect(prepareAuthorRestore(db, { sourcePath: unrelatedPath, stagingDirectory: staging(folder), expectedSha256: '0'.repeat(64) }))
      .rejects.toThrow('AUTHOR_BACKUP_HASH_MISMATCH')
    await expect(prepareAuthorRestore(db, { sourcePath: db.name, stagingDirectory: staging(folder) }))
      .rejects.toThrow('AUTHOR_BACKUP_REQUIRES_STANDALONE_FILE')
    expect(await readdir(staging(folder))).toEqual([])
  })

  it('rejects deletion replay when a restored memory ID identifies a different scope', async () => {
    const first = fixtureMemory(memory, retainedText)
    const destination = join(folder, 'old.sqlite')
    await createAuthorBackup(db, destination)
    memory.mutate(scope, { id: first.id, expectedRevision: first.revision, action: 'delete' })
    const conflicting = new Database(destination)
    conflicting.prepare("UPDATE author_memories SET bookId = 'another-book' WHERE id = ?").run(first.id)
    conflicting.close()
    await expect(prepareAuthorRestore(db, { sourcePath: destination, stagingDirectory: staging(folder) }))
      .rejects.toThrow('AUTHOR_BACKUP_SCOPE_CONFLICT')
    expect(await readdir(staging(folder))).toEqual([])
  })

  it('migrates the older memory journal before replay without changing its legacy backup', async () => {
    const kept = fixtureMemory(memory, retainedText)
    const destination = join(folder, 'legacy.sqlite')
    await createAuthorBackup(db, destination)
    const legacy = new Database(destination)
    legacy.exec(`ALTER TABLE author_memory_revisions DROP COLUMN snapshotJson;
      ALTER TABLE author_memory_revisions DROP COLUMN restoredFromRevision`)
    legacy.close()
    const original = await readFile(destination)

    const preview = await prepareAuthorRestore(db, { sourcePath: destination, stagingDirectory: staging(folder) })
    const stage = new Database(preview.stagePath, { readonly: true })
    try {
      expect(stage.prepare('SELECT snapshotJson, restoredFromRevision FROM author_memory_revisions WHERE memoryId = ?').all(kept.id))
        .toEqual([{ snapshotJson: null, restoredFromRevision: null }, { snapshotJson: null, restoredFromRevision: null }])
    } finally { stage.close() }
    expect(await readFile(destination)).toEqual(original)
  })

  it('switches to a restored legacy author library and rolls back with new deletions replayed', async () => {
    const livePath = db.name
    const legacyPath = join(folder, 'legacy.sqlite')
    const rollbackPath = join(folder, 'rollback-baseline.sqlite')
    const retiredRestorePath = join(folder, 'retired-restore.sqlite')
    const deletedBeforeSwitch = fixtureMemory(memory, privateText)
    const deletedAfterSwitch = fixtureMemory(memory, 'restoreFixtureDeletedDuringRehearsal')
    const shared = fixtureMemory(memory, retainedText)
    new AuthorSnapshotRepository(db).publish({
      snapshot: { protocolVersion: 1, snapshotId: 'rehearsal-snapshot', model: 'fixture', authorName: 'fixture', capabilities: ['write.prose'] },
      modelId: 'fixture', modelVersion: 'fixture', memoryVersions: [{ id: deletedAfterSwitch.id, revision: deletedAfterSwitch.revision }],
    })
    jobs.start({ id: 'rehearsal-job', authorId: scope.authorId, requestId: 'rehearsal', conversationId: 'fixture', intent: 'chat', input: 'fixture', modelId: 'fixture' })
    db.exec(`CREATE TABLE author_research_schedules (id TEXT PRIMARY KEY, topic TEXT, dailyTime TEXT, enabled INTEGER, revision INTEGER);
      INSERT INTO author_research_schedules VALUES ('rehearsal-schedule', 'fixture', '10:00', 1, 1)`)
    await createAuthorBackup(db, legacyPath)
    const legacy = new Database(legacyPath, { fileMustExist: true })
    try {
      legacy.exec(`ALTER TABLE author_memory_revisions DROP COLUMN snapshotJson;
        ALTER TABLE author_memory_revisions DROP COLUMN restoredFromRevision`)
    } finally { legacy.close() }
    const legacyBytes = await readFile(legacyPath)
    const legacyHash = createHash('sha256').update(legacyBytes).digest('hex')

    const baselineOnly = fixtureMemory(memory, 'restoreFixtureRetainedOnRollback')
    const firstDeletion = memory.mutate(scope, {
      id: deletedBeforeSwitch.id, expectedRevision: deletedBeforeSwitch.revision, action: 'delete',
    })!
    const restored = await prepareAuthorRestore(db, {
      sourcePath: legacyPath, stagingDirectory: staging(folder), expectedSha256: legacyHash,
    })
    expect(restored).toMatchObject({ replayedDeletions: 1, interruptedJobs: 1, pausedSchedules: 1 })

    const closeLive = async () => {
      expect(db.pragma('wal_checkpoint(TRUNCATE)')).toEqual([expect.objectContaining({ busy: 0 })])
      db.close()
      const files = await readdir(folder)
      expect(files).not.toContain('live.sqlite-wal')
      expect(files).not.toContain('live.sqlite-shm')
    }
    const reopenLive = () => {
      db = new Database(livePath, { fileMustExist: true })
      db.pragma('journal_mode = WAL')
      db.pragma('foreign_keys = ON')
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(db.pragma('foreign_key_check')).toEqual([])
      return new AuthorMemoryRepository(db)
    }

    await closeLive()
    await rename(livePath, rollbackPath)
    await rename(restored.stagePath, livePath)
    const restoredMemory = reopenLive()
    expect(restoredMemory.search(scope, retainedText).map(entry => entry.id)).toEqual([shared.id])
    expect(restoredMemory.list(scope).some(entry => entry.id === baselineOnly.id)).toBe(false)
    expect(restoredMemory.search(scope, privateText)).toEqual([])
    expect(restoredMemory.historyPage(scope, { id: shared.id }).items).toMatchObject([
      { revision: shared.revision, snapshot: { text: retainedText } },
      { revision: 1, snapshot: null },
    ])
    expect(new AuthorJobRepository(db).get('rehearsal-job')?.status).toBe('interrupted')
    expect(db.prepare('SELECT enabled FROM author_research_schedules').pluck().get()).toBe(0)
    expect(new AuthorSnapshotRepository(db).get('rehearsal-snapshot')).not.toBeNull()

    const secondDeletion = restoredMemory.mutate(scope, {
      id: deletedAfterSwitch.id, expectedRevision: deletedAfterSwitch.revision, action: 'delete',
    })!
    const rollbackBytes = await readFile(rollbackPath)
    const rollback = await prepareAuthorRestore(db, {
      sourcePath: rollbackPath, stagingDirectory: staging(folder),
      expectedSha256: createHash('sha256').update(rollbackBytes).digest('hex'),
    })
    expect(rollback).toMatchObject({ replayedDeletions: 2, invalidatedSnapshots: 1 })

    await closeLive()
    await rename(livePath, retiredRestorePath)
    await rename(rollback.stagePath, livePath)
    const rolledBackMemory = reopenLive()
    expect(rolledBackMemory.search(scope, baselineOnly.title).map(entry => entry.id)).toEqual([baselineOnly.id])
    expect(rolledBackMemory.search(scope, retainedText).map(entry => entry.id)).toEqual([shared.id])
    for (const [deletion, text] of [[firstDeletion, privateText], [secondDeletion, deletedAfterSwitch.text]] as const) {
      expect(rolledBackMemory.list(scope).find(entry => entry.id === deletion.id))
        .toMatchObject({ status: 'deleted', text: '', revision: deletion.revision })
      expect(rolledBackMemory.search(scope, text)).toEqual([])
      const history = rolledBackMemory.historyPage(scope, { id: deletion.id }).items
      expect(history[0]).toMatchObject({ action: 'delete', revision: deletion.revision })
      expect(history.every(item => item.snapshot === null && item.reason === null)).toBe(true)
    }
    expect(new AuthorSnapshotRepository(db).get('rehearsal-snapshot')).toBeNull()
    expect(await readFile(rollbackPath)).toEqual(rollbackBytes)
    expect(await readFile(legacyPath)).toEqual(legacyBytes)
  })

  it('rejects an author backup with dangling foreign keys', async () => {
    const destination = join(folder, 'bad.sqlite')
    db.pragma('foreign_keys = OFF')
    db.prepare('INSERT INTO author_job_events VALUES (?, 1, ?, ?, 1)').run('absent-job', 'status', 'interrupted')
    await expect(createAuthorBackup(db, destination)).rejects.toThrow('AUTHOR_BACKUP_INTEGRITY_FAILED')
    expect(await readdir(folder)).not.toContain('bad.sqlite')
  })

  it('replays trial approval and its deletion tombstone without restoring the deleted technique', async () => {
    const fingerprint = 'c'.repeat(64)
    const trial = memory.proposeTrial({ ...scope, title: '已批准技法', text: privateText, kind: 'technique',
      sourceLabel: 'TXT fixture', sourceRef: 'sha256:fixture · L1-2', sourceFingerprint: 'fixture' }, fingerprint)
    const approved = memory.mutate(scope, { id: trial.id, expectedRevision: trial.revision, action: 'approve' })!
    memory.reviewTrial({ trialId: 'trial-fixture', ...scope, trialRevision: trial.revision, fingerprint,
      decision: 'approve', formalMemoryId: approved.id })
    const backupPath = join(folder, 'trial.sqlite')
    await createAuthorBackup(db, backupPath)
    memory.mutate(scope, { id: approved.id, expectedRevision: approved.revision, action: 'delete' })

    const preview = await prepareAuthorRestore(db, { sourcePath: backupPath, stagingDirectory: staging(folder) })
    const staged = new Database(preview.stagePath, { fileMustExist: true })
    try {
      const restored = new AuthorMemoryRepository(staged)
      expect(staged.prepare('SELECT decision FROM author_style_trial_reviews WHERE trialId = ?').get('trial-fixture'))
        .toEqual({ decision: 'approve' })
      expect(restored.list(scope).find(item => item.id === approved.id)).toMatchObject({ status: 'deleted', text: '' })
      expect(() => restored.proposeTrial({ ...scope, title: '已批准技法', text: privateText, kind: 'technique',
        sourceLabel: 'TXT fixture', sourceFingerprint: 'fixture' }, fingerprint)).toThrow('AUTHOR_MEMORY_FINGERPRINT_DELETED')
    } finally { staged.close() }
  })
})
