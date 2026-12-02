import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type Database from 'better-sqlite3'
import type {
  LegacyArchiveEntry, LegacyArchiveFile, LegacyArchiveKind, LegacyArchiveQuery, LegacyImportCommit, LegacyImportPreview,
} from '../../src/shared/author-legacy-import'
import { authorDiaryDay } from '../repositories/author-life-repository'

export const legacyImportTables = {
  author_legacy_archive: 'id authorId sourceKey kind title bytes body importedAt',
} as const

const schema = `
  CREATE TABLE IF NOT EXISTS author_legacy_archive (
    id TEXT PRIMARY KEY, authorId TEXT NOT NULL, sourceKey TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('diary', 'report', 'work')),
    title TEXT NOT NULL, bytes INTEGER NOT NULL, body TEXT NOT NULL, importedAt INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS author_legacy_archive_listing ON author_legacy_archive(authorId, kind, importedAt DESC);
`
const previewDuration = 5 * 60 * 1000
const maximumFileBytes = 256 * 1024
const maximumBatchBytes = 16 * 1024 * 1024
const maximumFiles = 500
const maximumScans = 4000
const archivePageSize = 40
const entryFields = 'id, sourceKey AS key, kind, title, importedAt, bytes'
const segmentPattern = /^[\p{L}\p{N}\p{M}][\p{L}\p{N}\p{M}_-]{0,79}$/u
const workNamePattern = /^v([1-9][0-9]{0,8})-(.{1,100})\.md$/u
const kinds: readonly LegacyArchiveKind[] = ['diary', 'report', 'work']
const utf8 = new TextDecoder('utf-8', { fatal: true })

interface CapturedFile extends LegacyArchiveFile {
  id: string
  sourceDigest: string
}

interface Capture {
  token: string
  root: string
  expiresAt: number
  files: Map<string, CapturedFile>
  importing: boolean
  result?: { keys: string; imported: number; alreadyImported: number }
}

function fail(code: string): never { throw new Error('AUTHOR_LEGACY_' + code) }

function isNotFound(error: unknown) {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT'
}

async function plainDirectory(path: string): Promise<boolean> {
  try {
    const info = await lstat(path)
    return !info.isSymbolicLink() && info.isDirectory() && relative(path, await realpath(path)) === ''
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
}

async function readBoundedFile(root: string, key: string): Promise<Buffer | null> {
  const parts = key.split('/')
  let parent = root
  if (!await plainDirectory(parent)) return null
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part)
    if (!await plainDirectory(parent)) return null
  }
  const path = join(root, ...parts)
  try {
    const prior = await lstat(path, { bigint: true })
    if (!prior.isFile() || prior.nlink !== 1n || prior.size > BigInt(maximumFileBytes) || relative(path, await realpath(path))) return null
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const actual = await file.stat({ bigint: true })
      if (actual.dev !== prior.dev || actual.ino !== prior.ino || actual.size !== prior.size || actual.nlink !== 1n ||
        !actual.isFile() || relative(path, await realpath(path))) return null
      const bytes = Buffer.alloc(Number(actual.size) + 1)
      let position = 0
      while (position < bytes.length) {
        const { bytesRead } = await file.read(bytes, position, bytes.length - position, position)
        if (!bytesRead) break
        position += bytesRead
      }
      const after = await file.stat({ bigint: true })
      return BigInt(position) === actual.size && after.size === actual.size && after.mtimeNs === actual.mtimeNs
        ? bytes.subarray(0, position) : null
    } finally {
      await file.close()
    }
  } catch (error) {
    if (isNotFound(error) || error instanceof Error && (error as NodeJS.ErrnoException).code === 'ELOOP') return null
    throw error
  }
}

async function sourceDiaryVisible(root: string) {
  const bytes = await readBoundedFile(root, 'config.json')
  if (!bytes) return false
  try {
    const settings = JSON.parse(utf8.decode(bytes))
    return settings?.diary?.visible === true
  } catch {
    return false
  }
}

function archiveBody(kind: LegacyArchiveKind, bytes: Buffer): string | null {
  try {
    const body = utf8.decode(bytes)
    if (body.includes(String.fromCharCode(0))) return null
    if (kind !== 'report') return body.trim() ? body : null
    // The official report appends the diary as its last section. An old public report may retain a
    // private entry after its source permission is withdrawn, so only carry the part before it.
    const diarySection = /^ {0,3}#{1,6}\s+(?:.{0,12}的)?日记\s*$/mu.exec(body)
    const report = diarySection ? body.slice(0, diarySection.index).trimEnd() : body
    return report.trim() ? report : null
  } catch {
    return null
  }
}

export class AuthorLegacyImportService {
  private readonly captures = new Map<number, Capture>()
  private readonly scanning = new Set<number>()
  private closed = false

  constructor(private readonly db: Database.Database, private readonly authorId: string,
    private readonly options: { diaryVisible?: () => boolean; now?: () => number } = {}) {
    db.exec(schema)
  }

  async preview(sourceRoot: string, sender: number): Promise<LegacyImportPreview> {
    this.requireOpen()
    if (typeof sourceRoot !== 'string' || !sourceRoot || !Number.isInteger(sender)) fail('INVALID_SOURCE')
    if (this.scanning.has(sender) || this.captures.get(sender)?.importing) fail('IMPORT_RUNNING')
    if (this.scanning.size >= 4) fail('TOO_MANY_PREVIEWS')
    this.scanning.add(sender)
    try {
      return await this.scan(sourceRoot, sender)
    } finally {
      this.scanning.delete(sender)
    }
  }

  private async scan(sourceRoot: string, sender: number): Promise<LegacyImportPreview> {
    const root = resolve(sourceRoot)
    if (!await plainDirectory(root)) fail('INVALID_SOURCE')
    this.clearSender(sender)
    let diaryVisible = this.ownerDiaryVisible() && await sourceDiaryVisible(root)
    const files = new Map<string, CapturedFile>()
    let count = 0
    let skipped = 0
    let totalBytes = 0
    let limited = false
    const contains = this.db.prepare('SELECT 1 FROM author_legacy_archive WHERE authorId = ? AND id = ?')
    const inspect = async (folder: string, onEntry: (entry: { name: string; isDirectory(): boolean }) => Promise<void>) => {
      if (limited || !await plainDirectory(join(root, folder))) return
      const directory = await opendir(join(root, folder))
      for await (const entry of directory) {
        if (++count > maximumScans || files.size >= maximumFiles || totalBytes >= maximumBatchBytes) {
          limited = true
          break
        }
        await onEntry(entry)
        if (limited) break
      }
    }
    const include = async (key: string, kind: LegacyArchiveKind, title: string) => {
      const bytes = await readBoundedFile(root, key)
      const body = bytes && archiveBody(kind, bytes)
      if (!bytes || body === null) {
        skipped++
        return
      }
      if (totalBytes + bytes.length > maximumBatchBytes) {
        limited = true
        return
      }
      this.requireOpen()
      const id = this.id(key, body)
      const sourceDigest = createHash('sha256').update(bytes).digest('hex')
      files.set(key, { id, sourceDigest, key, kind, title, bytes: bytes.length, alreadyImported: Boolean(contains.get(this.authorId, id)) })
      totalBytes += bytes.length
    }
    for (const [folder, kind] of [['diary', 'diary'], ['out', 'report']] as const) {
      if (kind === 'diary' && !diaryVisible) continue
      await inspect(folder, async entry => {
        const day = entry.name.slice(0, -3)
        if (entry.name.endsWith('.md') && authorDiaryDay(day)) await include(folder + '/' + entry.name, kind, day)
      })
    }
    await inspect('works', async work => {
      if (!work.isDirectory() || !segmentPattern.test(work.name)) return
      const folder = 'works/' + work.name
      await inspect(folder, async entry => {
        const match = workNamePattern.exec(entry.name)
        if (match && !entry.name.includes('\\')) await include(folder + '/' + entry.name, 'work', match[2] + ' · v' + match[1])
      })
    })
    this.requireOpen()
    if (diaryVisible && (!await sourceDiaryVisible(root) || !this.ownerDiaryVisible())) {
      diaryVisible = false
      for (const [key, item] of files) if (item.kind === 'diary') files.delete(key)
    }
    this.requireOpen()
    const now = this.now()
    for (const [key, item] of this.captures) if (item.expiresAt <= now) this.captures.delete(key)
    if (this.captures.size >= 25) fail('TOO_MANY_PREVIEWS')
    const token = randomUUID()
    const expiresAt = now + previewDuration
    this.captures.set(sender, { token, root, expiresAt, files, importing: false })
    const sorted = [...files.values()].map(({ id: _id, sourceDigest: _sourceDigest, ...file }) => file)
      .sort((first, next) => first.kind.localeCompare(next.kind) || next.key.localeCompare(first.key, undefined, { numeric: true }))
    return { token, files: sorted, expiresAt, diaryVisible, limited, skipped }
  }

  async confirm(input: LegacyImportCommit, sender: number) {
    this.requireOpen()
    const capture = this.captures.get(sender)
    if (!input || typeof input.token !== 'string' || !capture || capture.token !== input.token || capture.expiresAt <= this.now()) fail('PREVIEW_EXPIRED')
    if (!Array.isArray(input.keys) || input.keys.length < 1 || input.keys.length > maximumFiles ||
      input.keys.some(key => typeof key !== 'string')) fail('INVALID_SELECTION')
    const keys = [...new Set(input.keys)].sort()
    const selected = keys.map(key => {
      const item = capture.files.get(key)
      if (!item) fail('INVALID_SELECTION')
      return item
    })
    const selection = JSON.stringify(keys)
    if (capture.result) {
      if (capture.result.keys !== selection) fail('PREVIEW_ALREADY_IMPORTED')
      return { imported: capture.result.imported, alreadyImported: capture.result.alreadyImported }
    }
    if (capture.importing) fail('IMPORT_RUNNING')
    capture.importing = true
    try {
      const containsDiary = selected.some(item => item.kind === 'diary')
      if (containsDiary) await this.checkDiary(capture.root)
      const copies: Array<CapturedFile & { body: string }> = []
      for (const item of selected) {
        const bytes = await readBoundedFile(capture.root, item.key)
        const body = bytes && archiveBody(item.kind, bytes)
        if (!bytes || body === null || createHash('sha256').update(bytes).digest('hex') !== item.sourceDigest) fail('SOURCE_CHANGED')
        copies.push({ ...item, body })
      }
      if (containsDiary) await this.checkDiary(capture.root)
      this.requireOpen()
      if (this.captures.get(sender) !== capture || capture.expiresAt <= this.now()) fail('PREVIEW_EXPIRED')
      const insert = this.db.prepare(`INSERT INTO author_legacy_archive(id, authorId, sourceKey, kind, title, bytes, body, importedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`)
      const at = this.now()
      const imported = this.db.transaction(() => copies.reduce((count, item) =>
        count + insert.run(item.id, this.authorId, item.key, item.kind, item.title, item.bytes, item.body, at).changes, 0)).immediate()
      const result = { imported, alreadyImported: selected.length - imported }
      capture.result = { keys: selection, ...result }
      return result
    } finally {
      capture.importing = false
    }
  }

  list(input: LegacyArchiveQuery = {}): { entries: LegacyArchiveEntry[]; hasMore: boolean } {
    this.requireOpen()
    const { page = 1, kind } = input ?? {}
    if (!Number.isInteger(page) || page < 1 || page > 10_000 || kind !== undefined && !kinds.includes(kind)) fail('INVALID_SELECTION')
    const rows = this.db.prepare(`SELECT ${entryFields} FROM author_legacy_archive WHERE authorId = ? AND (? IS NULL OR kind = ?)
      AND (? = 1 OR kind <> 'diary') ORDER BY importedAt DESC, sourceKey DESC, id DESC LIMIT ? OFFSET ?`)
      .all(this.authorId, kind ?? null, kind ?? null, Number(this.ownerDiaryVisible()), archivePageSize + 1,
        (page - 1) * archivePageSize) as LegacyArchiveEntry[]
    return { entries: rows.slice(0, archivePageSize), hasMore: rows.length > archivePageSize }
  }

  detail(id: string) {
    this.requireOpen()
    if (typeof id !== 'string' || !/^[0-9a-f]{64}$/u.test(id)) fail('INVALID_SELECTION')
    return this.db.prepare(`SELECT ${entryFields}, body FROM author_legacy_archive
      WHERE authorId = ? AND id = ? AND (? = 1 OR kind <> 'diary')`)
      .get(this.authorId, id, Number(this.ownerDiaryVisible())) as (LegacyArchiveEntry & { body: string }) | undefined ?? null
  }

  clearSender(sender: number) { this.captures.delete(sender) }

  close() {
    this.closed = true
    this.captures.clear()
  }

  private requireOpen() { if (this.closed) fail('CLOSED') }
  private now() { return this.options.now?.() ?? Date.now() }
  private ownerDiaryVisible() { return this.options.diaryVisible?.() !== false }

  private async checkDiary(root: string) {
    if (!this.ownerDiaryVisible() || !await sourceDiaryVisible(root) || !this.ownerDiaryVisible()) fail('DIARY_HIDDEN')
  }

  private id(key: string, body: string) {
    return createHash('sha256').update(JSON.stringify([this.authorId, key, body])).digest('hex')
  }
}
