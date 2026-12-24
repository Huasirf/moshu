import Database from 'better-sqlite3'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AuthorJobRepository } from '../repositories/author-job-repository'
import { AuthorExperienceRepository } from '../repositories/author-experience-repository'
import { AuthorMemoryRepository } from '../repositories/author-memory-repository'
import { applyScheduledCycle, previousCycleInventory } from '../services/author-cycle'

describe('author cycle archive inventory', () => {
  let root = ''

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true })
    root = ''
  })

  it('returns a read-only metadata view without archived message or memory bodies', async () => {
    root = await mkdtemp(join(tmpdir(), 'moshu-cycle-inventory-'))
    const id = '9bb9de25-28ca-4f4e-8e0a-3b9141f2205d'
    const archive = join(root, 'author-cycles', id, 'archive')
    await mkdir(archive, { recursive: true })
    const active = new Database(join(root, 'author-cycles', id, 'author-core.sqlite'))
    active.close()
    await writeFile(join(root, 'author-cycle.json'), JSON.stringify({ id }))
    await writeFile(join(archive, '旧资料清单.json'), JSON.stringify({
      cycle: 'previous-cycle', archivedAt: '2026-11-26T12:00:00.000Z', sourceDirectory: 'private-path',
      inventory: { books: ['试读书'], memories: 1, experiences: 2, conversations: 1, messages: 1, requests: 0, snapshots: 0 },
      books: [{ title: '试读书', usage: 'private', startOrdinal: 1, nextOrdinal: 3, endOrdinal: 10 }],
      memories: [{ id: 'memory-1', title: '技法摘要', kind: 'technique', status: 'effective', revision: 2,
        bookId: null, text: 'memory body must remain private' }],
      messages: [{ day: '2026-11-26', kind: 'question', readAt: null, text: 'message body must remain private' }],
    }))

    const result = previousCycleInventory(root)
    expect(result).toMatchObject({ cycle: 'previous-cycle', inventory: { books: ['试读书'] },
      books: [{ title: '试读书', startOrdinal: 1, nextOrdinal: 3, endOrdinal: 10 }],
      memories: [{ id: 'memory-1', title: '技法摘要', revision: 2 }],
      messages: [{ day: '2026-11-26', kind: 'question', readAt: null }] })
    expect(result?.inventory).toMatchObject({ diaries: 0, works: 0, notes: 0, appointments: 0, onlineActivity: 0, archivedImports: 0 })
    expect(JSON.stringify(result)).not.toContain('private-path')
    expect(JSON.stringify(result)).not.toContain('memory body')
    expect(JSON.stringify(result)).not.toContain('message body')
  })

  it('returns null before a previous cycle archive exists', async () => {
    root = await mkdtemp(join(tmpdir(), 'moshu-cycle-empty-'))
    expect(previousCycleInventory(root)).toBeNull()
  })

  it('counts legacy material from its tables and writes message metadata only to inventory JSON', async () => {
    root = await mkdtemp(join(tmpdir(), 'moshu-cycle-counts-'))
    const currentId = '9bb9de25-28ca-4f4e-8e0a-3b9141f2205d'
    const nextId = 'a1a7b70e-1692-4b65-8d98-4f387805644a'
    const archive = join(root, 'author-cycles', nextId, 'archive')
    await mkdir(archive, { recursive: true })
    await mkdir(join(root, 'author-cycles', currentId), { recursive: true })
    await writeFile(join(root, 'author-cycle.json'), JSON.stringify({ id: currentId }))
    await writeFile(join(root, 'author-cycle-pending.json'), JSON.stringify({ from: currentId, id: nextId }))
    const currentDb = new Database(join(root, 'author-cycles', currentId, 'author-core.sqlite'))
    new AuthorJobRepository(currentDb)
    currentDb.close()
    const archiveDbPath = join(archive, 'author-core.sqlite')
    const db = new Database(archiveDbPath)
    db.exec(`
      CREATE TABLE author_reading_sources (id TEXT, title TEXT, usage TEXT, startOrdinal INTEGER, nextOrdinal INTEGER, endOrdinal INTEGER);
      INSERT INTO author_reading_sources VALUES ('book-1', '阅读书目', 'learning', 1, 4, 10);
      CREATE TABLE author_memories (id TEXT, title TEXT, kind TEXT, status TEXT, revision INTEGER, bookId TEXT);
      INSERT INTO author_memories VALUES ('memory-1', '记忆标题', 'technique', 'effective', 2, NULL);
      CREATE TABLE author_jobs (conversationId TEXT);
      CREATE TABLE author_conversation_events (sequence INTEGER, day TEXT, kind TEXT, readAt INTEGER, removed INTEGER, text TEXT);
      INSERT INTO author_conversation_events VALUES (1, '2026-11-26', 'question', NULL, 0, 'message plaintext stays in SQLite');
      CREATE TABLE author_diary_entries (day TEXT, status TEXT, revision INTEGER, writtenAt INTEGER);
      INSERT INTO author_diary_entries VALUES ('2026-11-25', 'written', 1, 100);
      CREATE TABLE author_growth_observations (id TEXT, diary INTEGER);
      INSERT INTO author_growth_observations VALUES ('growth-diary-1', 1), ('growth-mail-1', 0);
      CREATE TABLE author_shelf_items (authorId TEXT, id TEXT, kind TEXT, revision INTEGER, updatedAt INTEGER);
      CREATE TABLE author_shelf_revisions (authorId TEXT, id TEXT, revision INTEGER, title TEXT, status TEXT, at INTEGER);
      INSERT INTO author_shelf_items VALUES ('author', 'work-1', 'work', 1, 200), ('author', 'note-1', 'note', 1, 201);
      INSERT INTO author_shelf_revisions VALUES ('author', 'work-1', 1, '作品', 'open', 200), ('author', 'note-1', 1, '便条', 'open', 201);
      CREATE TABLE author_appointments (id TEXT, title TEXT, at INTEGER, revision INTEGER, cancelled INTEGER);
      INSERT INTO author_appointments VALUES ('appointment-1', '约定', 300, 1, 0);
      CREATE TABLE author_activity_runs (id TEXT, at INTEGER, kind TEXT, title TEXT, status TEXT, finishedAt INTEGER);
      INSERT INTO author_activity_runs VALUES ('activity-1', 400, 'web', '公开网页', 'completed', 500);
      CREATE TABLE author_research_runs (id TEXT);
      INSERT INTO author_research_runs VALUES ('research-1');
      CREATE TABLE author_runtime_activity (id TEXT);
      INSERT INTO author_runtime_activity VALUES ('runtime-1');
      CREATE TABLE author_legacy_archive (id TEXT, sourceKey TEXT, kind TEXT, title TEXT, bytes INTEGER, importedAt INTEGER);
      INSERT INTO author_legacy_archive VALUES ('import-1', 'legacy/file.md', 'work', '旧作品', 120, 600);
    `)
    db.close()

    await applyScheduledCycle(root)

    const inventoryJson = await readFile(join(archive, '旧资料清单.json'), 'utf8')
    const inventory = JSON.parse(inventoryJson)
    expect(inventory.inventory).toMatchObject({ diaries: 2, works: 1, notes: 1, appointments: 1,
      onlineActivity: 1, archivedImports: 1 })
    expect(inventory.messages).toEqual([{ day: '2026-11-26', kind: 'question', readAt: null }])
    expect(inventoryJson).not.toContain('message plaintext stays in SQLite')
    const archivedDb = new Database(archiveDbPath, { readonly: true, fileMustExist: true })
    expect(archivedDb.prepare('SELECT text FROM author_conversation_events').pluck().get()).toBe('message plaintext stays in SQLite')
    archivedDb.close()
    expect(JSON.stringify(previousCycleInventory(root))).not.toContain('message plaintext stays in SQLite')
  })

  it('carries source restrictions and memory deletion fingerprints into the blank cycle', async () => {
    root = await mkdtemp(join(tmpdir(), 'moshu-cycle-restrictions-'))
    const currentId = '9bb9de25-28ca-4f4e-8e0a-3b9141f2205d'
    const nextId = 'a1a7b70e-1692-4b65-8d98-4f387805644a'
    const currentHome = join(root, 'author-cycles', currentId)
    const nextHome = join(root, 'author-cycles', nextId)
    await mkdir(currentHome, { recursive: true })
    await writeFile(join(root, 'author-cycle.json'), JSON.stringify({ id: currentId }))
    await writeFile(join(root, 'author-cycle-pending.json'), JSON.stringify({ from: currentId, id: nextId }))
    const current = new Database(join(currentHome, 'author-core.sqlite'))
    new AuthorJobRepository(current)
    new AuthorExperienceRepository(current)
    new AuthorMemoryRepository(current)
    current.prepare('INSERT INTO author_reading_restrictions(sha256, deleted, usage) VALUES (?, 1, NULL)').run('a'.repeat(64))
    current.prepare(`INSERT INTO author_memory_fingerprint_tombstones
      (authorId,bookId,fingerprint,memoryId,deletedAt) VALUES ('local-author',NULL,?,?,?)`)
      .run('b'.repeat(64), 'deleted-memory', Date.now())
    current.close()

    await applyScheduledCycle(root)

    const fresh = new Database(join(nextHome, 'author-core.sqlite'), { readonly: true, fileMustExist: true })
    expect(fresh.prepare('SELECT deleted FROM author_reading_restrictions WHERE sha256=?').pluck().get('a'.repeat(64))).toBe(1)
    expect(fresh.prepare('SELECT memoryId FROM author_memory_fingerprint_tombstones WHERE fingerprint=?').pluck().get('b'.repeat(64)))
      .toBe('deleted-memory')
    expect(fresh.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='author_memories'").get()).toBeUndefined()
    fresh.close()
  })

  it('fills newly added counts when reading an older cycle inventory', async () => {
    root = await mkdtemp(join(tmpdir(), 'moshu-cycle-legacy-json-'))
    const id = '9bb9de25-28ca-4f4e-8e0a-3b9141f2205d'
    const archive = join(root, 'author-cycles', id, 'archive')
    await mkdir(archive, { recursive: true })
    const active = new Database(join(root, 'author-cycles', id, 'author-core.sqlite'))
    active.close()
    await writeFile(join(root, 'author-cycle.json'), JSON.stringify({ id }))
    await writeFile(join(archive, '旧资料清单.json'), JSON.stringify({
      cycle: 'old-format', archivedAt: '2026-11-26T12:00:00.000Z',
      inventory: { books: ['旧书'], memories: 1, experiences: 2, conversations: 1, messages: 0, requests: 0, snapshots: 0 },
    }))

    expect(previousCycleInventory(root)).toMatchObject({
      inventory: { books: ['旧书'], diaries: 0, works: 0, notes: 0, appointments: 0, onlineActivity: 0, archivedImports: 0 },
      books: [], memories: [], messages: [],
    })
  })
})
