import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AuthorCycleArchive, AuthorCycleInventory, AuthorCycleState } from '../../src/shared/author-cycle'
import { createAuthorBackup } from './author-backup-service'
import { AuthorExperienceRepository } from '../repositories/author-experience-repository'

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const pendingFile = (root: string) => join(root, 'author-cycle-pending.json')
const activeFile = (root: string) => join(root, 'author-cycle.json')
const directory = (root: string, id: string) => join(root, 'author-cycles', id)

export function activeCycle(root: string) {
  if (!existsSync(activeFile(root))) return { id: 'legacy', home: root, previousInventory: null }
  const { id } = JSON.parse(readFileSync(activeFile(root), 'utf8'))
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('AUTHOR_CYCLE_INVALID')
  const home = directory(root, id)
  if (!existsSync(join(home, 'author-core.sqlite'))) throw new Error('AUTHOR_CYCLE_MISSING')
  return { id, home, previousInventory: join(home, 'archive', '旧资料清单.json') }
}

function archiveContents(db?: Database.Database, includeDetails = false) {
  const query = <T>(table: string, sql: string): T[] => {
    if (!db || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) return []
    return db.prepare(sql).all() as T[]
  }
  const bookTitles = query<{title: string}>('author_reading_sources', 'SELECT title FROM author_reading_sources')
  const books = includeDetails ? query('author_reading_sources', 'SELECT title,usage,startOrdinal,nextOrdinal,endOrdinal FROM author_reading_sources') : []
  const memories = includeDetails ? query('author_memories', "SELECT id,title,kind,status,revision,bookId FROM author_memories WHERE status <> 'deleted'") : []
  // Message bodies live in the archived SQLite backup. Inventory JSON and IPC only carry metadata.
  const messages = includeDetails ? query('author_conversation_events', 'SELECT day,kind,readAt FROM author_conversation_events WHERE removed=0 ORDER BY sequence') : []
  const count = (table: string, sql: string) => query<{count: number}>(table, sql)[0]?.count ?? 0
  const diaryCount = count('author_diary_entries', 'SELECT COUNT(*) AS count FROM author_diary_entries') +
    count('author_growth_observations', 'SELECT COUNT(*) AS count FROM author_growth_observations WHERE diary=1')
  const inventory: AuthorCycleInventory = {
    books: bookTitles.map(book => book.title),
    memories: includeDetails ? memories.length : count('author_memories', "SELECT COUNT(*) AS count FROM author_memories WHERE status <> 'deleted'"),
    experiences: count('author_experience_versions', 'SELECT COUNT(DISTINCT id) AS count FROM author_experience_versions'),
    conversations: count('author_jobs', 'SELECT COUNT(DISTINCT conversationId) AS count FROM author_jobs'),
    messages: includeDetails ? messages.length : count('author_conversation_events', 'SELECT COUNT(*) AS count FROM author_conversation_events WHERE removed=0'),
    requests: count('author_resource_requests', 'SELECT COUNT(*) AS count FROM author_resource_requests'),
    snapshots: count('author_snapshots', 'SELECT COUNT(*) AS count FROM author_snapshots'),
    diaries: diaryCount,
    works: count('author_shelf_items', "SELECT COUNT(*) AS count FROM author_shelf_items WHERE kind='work'"),
    notes: count('author_shelf_items', "SELECT COUNT(*) AS count FROM author_shelf_items WHERE kind='note'"),
    appointments: count('author_appointments', 'SELECT COUNT(*) AS count FROM author_appointments'),
    // Activity runs are the user-visible online history. Research/runtime rows are supporting records
    // for the same run and would double-count a single visit if included here.
    onlineActivity: count('author_activity_runs', "SELECT COUNT(*) AS count FROM author_activity_runs WHERE kind IN ('web','bilibili','reading')"),
    archivedImports: count('author_legacy_archive', 'SELECT COUNT(*) AS count FROM author_legacy_archive'),
  }
  return { inventory, books, memories, messages }
}

function inspectHome(home: string, includeDetails = false) {
  const path = join(home, 'author-core.sqlite')
  if (!existsSync(path)) return archiveContents(undefined, includeDetails)
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try { return db.transaction(() => archiveContents(db, includeDetails))() } finally { db.close() }
}

export function cycleState(root: string): AuthorCycleState {
  const { id, home, previousInventory } = activeCycle(root)
  return { id, previousInventory, pending: existsSync(pendingFile(root)), inventory: inspectHome(home).inventory }
}

/** Return an immutable, content-minimized view of the prior cycle inventory.
 * Old messages and memory bodies remain only in the archived database. */
export function previousCycleInventory(root: string): AuthorCycleArchive | null {
  const file = activeCycle(root).previousInventory
  if (!file || !existsSync(file)) return null
  const value = JSON.parse(readFileSync(file, 'utf8')) as Partial<AuthorCycleArchive>
  if (typeof value.cycle !== 'string' || typeof value.archivedAt !== 'string') {
    throw new Error('AUTHOR_CYCLE_INVENTORY_INVALID')
  }
  const rawInventory = value.inventory && typeof value.inventory === 'object'
    ? value.inventory as Partial<AuthorCycleInventory> : {}
  const isRecord = (input: unknown): input is Record<string, unknown> => Boolean(input && typeof input === 'object' && !Array.isArray(input))
  const numberOrZero = (input: unknown) => typeof input === 'number' && Number.isSafeInteger(input) && input >= 0 ? input : 0
  const stringOrEmpty = (input: unknown) => typeof input === 'string' ? input : ''
  const books = Array.isArray(value.books) ? value.books.filter(isRecord) : []
  const memories = Array.isArray(value.memories) ? value.memories.filter(isRecord) : []
  const messages = Array.isArray(value.messages) ? value.messages.filter(isRecord) : []
  const nullableNumber = (input: unknown) => input === null ? null : numberOrZero(input)
  return {
    cycle: value.cycle,
    archivedAt: value.archivedAt,
    inventory: {
      books: Array.isArray(rawInventory.books)
        ? rawInventory.books.filter((book): book is string => typeof book === 'string')
        : books.map(book => stringOrEmpty(book.title)).filter(Boolean),
      memories: numberOrZero(rawInventory.memories), experiences: numberOrZero(rawInventory.experiences),
      conversations: numberOrZero(rawInventory.conversations), messages: numberOrZero(rawInventory.messages),
      requests: numberOrZero(rawInventory.requests), snapshots: numberOrZero(rawInventory.snapshots),
      diaries: numberOrZero(rawInventory.diaries), works: numberOrZero(rawInventory.works), notes: numberOrZero(rawInventory.notes),
      appointments: numberOrZero(rawInventory.appointments), onlineActivity: numberOrZero(rawInventory.onlineActivity),
      archivedImports: numberOrZero(rawInventory.archivedImports),
    },
    books: books.map(book => ({ title: stringOrEmpty(book.title), usage: stringOrEmpty(book.usage),
      startOrdinal: numberOrZero(book.startOrdinal), nextOrdinal: numberOrZero(book.nextOrdinal), endOrdinal: numberOrZero(book.endOrdinal) })),
    memories: memories.map(memory => ({ id: stringOrEmpty(memory.id), title: stringOrEmpty(memory.title),
      kind: stringOrEmpty(memory.kind), status: stringOrEmpty(memory.status), revision: numberOrZero(memory.revision),
      bookId: typeof memory.bookId === 'string' ? memory.bookId : null })),
    messages: messages.map(message => ({ day: stringOrEmpty(message.day), kind: stringOrEmpty(message.kind),
      readAt: nullableNumber(message.readAt) })),
  }
}

export function scheduleCycle(root: string, expectedId: string) {
  const state = cycleState(root)
  if (state.id !== expectedId) throw new Error('AUTHOR_CYCLE_CHANGED')
  if (state.pending) return state
  mkdirSync(root, { recursive: true })
  const temporary = pendingFile(root) + '.' + randomUUID() + '.tmp'
  writeFileSync(temporary, JSON.stringify({ from: state.id, id: randomUUID() }), { flag: 'wx', mode: 0o600 })
  try { renameSync(temporary, pendingFile(root)) } catch (error) {
    unlinkSync(temporary)
    if (!existsSync(pendingFile(root))) throw error
  }
  return { ...state, pending: true }
}

export function cancelCycle(root: string) {
  if (existsSync(pendingFile(root))) unlinkSync(pendingFile(root))
  return cycleState(root)
}

/** Under the application instance lock, before opening any author repository. */
export async function applyScheduledCycle(root: string) {
  if (!existsSync(pendingFile(root))) return
  const current = activeCycle(root)
  const { id, from } = JSON.parse(readFileSync(pendingFile(root), 'utf8'))
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('AUTHOR_CYCLE_INVALID')
  if (id === current.id) { unlinkSync(pendingFile(root)); return }
  if (from !== current.id) throw new Error('AUTHOR_CYCLE_CHANGED')
  const next = directory(root, id)
  const archive = join(next, 'archive')
  mkdirSync(archive, { recursive: true })
  const oldPath = join(current.home, 'author-core.sqlite')
  const archiveDb = join(archive, 'author-core.sqlite')
  if (existsSync(oldPath) && !existsSync(archiveDb)) {
    const old = new Database(oldPath, { readonly: true, fileMustExist: true })
    const candidate = join(archive, randomUUID() + '.sqlite')
    try { await createAuthorBackup(old, candidate); renameSync(candidate, archiveDb) } finally { old.close() }
  }
  const inventory = inspectHome(archive, true)
  const inventoryPath = join(archive, '旧资料清单.json')
  const inventoryTemp = inventoryPath + '.' + randomUUID() + '.tmp'
  writeFileSync(inventoryTemp, JSON.stringify({ cycle: from, archivedAt: new Date().toISOString(),
    sourceDirectory: current.home, ...inventory }, null, 2), { flag: 'wx', mode: 0o600 })
  renameSync(inventoryTemp, inventoryPath)
  const fresh = new Database(join(next, 'author-core.sqlite'))
  try {
    fresh.exec('CREATE TABLE IF NOT EXISTS author_cycle_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL)')
    fresh.prepare('INSERT OR IGNORE INTO author_cycle_identity VALUES (1,?)').run(id)
    if (fresh.prepare('SELECT id FROM author_cycle_identity WHERE singleton=1').pluck().get() !== id)
      throw new Error('AUTHOR_CYCLE_INVALID')
    preserveDeletionJournals(archiveDb, fresh)
  } finally { fresh.close() }
  const candidate = join(root, 'author-cycle-' + randomUUID() + '.tmp')
  writeFileSync(candidate, JSON.stringify({ id }), { flag: 'wx', mode: 0o600 })
  renameSync(candidate, activeFile(root))
  unlinkSync(pendingFile(root))
}

function preserveDeletionJournals(archiveDbPath: string, fresh: Database.Database) {
  if (!existsSync(archiveDbPath)) return
  const archived = new Database(archiveDbPath, { readonly: true, fileMustExist: true })
  try {
    const hasTable = (name: string) => Boolean(archived.prepare(
      "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name))
    if (hasTable('author_reading_restrictions')) {
      new AuthorExperienceRepository(fresh).replayRestrictions(archived)
    }
    if (hasTable('author_memory_fingerprint_tombstones')) {
      fresh.exec(`CREATE TABLE IF NOT EXISTS author_memory_fingerprint_tombstones (
        authorId TEXT NOT NULL, bookId TEXT, fingerprint TEXT NOT NULL, memoryId TEXT NOT NULL,
        deletedAt INTEGER NOT NULL, PRIMARY KEY(authorId, bookId, fingerprint)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS author_memory_fingerprint_tombstone_scope
        ON author_memory_fingerprint_tombstones(authorId, coalesce(bookId, ''), fingerprint)`)
      const insert = fresh.prepare(`INSERT OR IGNORE INTO author_memory_fingerprint_tombstones
        (authorId,bookId,fingerprint,memoryId,deletedAt) VALUES (?,?,?,?,?)`)
      for (const row of archived.prepare(`SELECT authorId,bookId,fingerprint,memoryId,deletedAt
        FROM author_memory_fingerprint_tombstones`).iterate() as Iterable<{
          authorId: string; bookId: string | null; fingerprint: string; memoryId: string; deletedAt: number
        }>) insert.run(row.authorId, row.bookId, row.fingerprint, row.memoryId, row.deletedAt)
    }
  } finally { archived.close() }
}
