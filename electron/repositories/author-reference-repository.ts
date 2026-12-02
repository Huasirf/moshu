import type Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import type { BilibiliSubtitleResult } from '../services/author-bilibili-subtitles'
import type { AuthorReferenceEdit } from '../../src/shared/author-studio'

export type AuthorReferenceKind = 'style' | 'fiction' | 'reality'
export type AuthorReferenceCertainty = 'verified' | 'reported' | 'fictional' | 'unknown'
export type AuthorReferenceStatus = 'candidate' | 'active' | 'rejected'

export interface AuthorReferenceScope {
  authorId: string
  /** null means the author's independent library. A book scope uses its stable ID. */
  bookId: string | null
}

export interface AuthorReferenceInput extends AuthorReferenceScope {
  id: string
  kind: AuthorReferenceKind
  title: string
  abstract: string
  source: string
  coverage: string
  locator: string
  certainty: AuthorReferenceCertainty
  /** Version of the reader or import path that recorded this material. */
  readerVersion?: string
  /** Source read time for imported evidence. Manual entries default to insertion time. */
  createdAt?: number
  /** Pass active only for a reference explicitly adopted by the user. */
  status?: AuthorReferenceStatus
}

export interface AuthorReferenceRecord extends AuthorReferenceInput {
  status: AuthorReferenceStatus
  readerVersion: string
  createdAt: number
}

export interface AuthorReferenceQuery extends AuthorReferenceScope {
  kind?: AuthorReferenceKind
  query?: string
  status?: AuthorReferenceStatus
  limit?: number
}

export interface AuthorReadingReceipt {
  version: number
  createdAt: string
  sources: Array<{
    kind: string
    source: string
    status: 'ok' | 'partial' | 'failed'
    coverage: { read: string[]; unread: string[] }
    evidence: Array<{ locator: string; text: string }>
    gaps: string[]
  }>
}

const readReferenceText = (value: string, max: number) => value.normalize('NFC').slice(0, max).replace(/[\uD800-\uDBFF]$/u, '')

function validateId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[a-z0-9_.:-]{1,160}$/i.test(value)) {
    throw new Error('AUTHOR_REFERENCE_INVALID_ID')
  }
}

function validateScope(scope: AuthorReferenceScope): AuthorReferenceScope {
  validateId(scope?.authorId)
  if (scope.bookId !== null) validateId(scope.bookId)
  return { authorId: scope.authorId, bookId: scope.bookId }
}

function normalizedText(value: unknown, field: string, limit: number, allowEmpty = false): string {
  if (typeof value === 'string' && !value.includes('\u0000')) {
    const plain = value.normalize('NFC').replace(/\s+/gu, ' ').trim()
    if ((plain || allowEmpty) && plain.length <= limit) return plain
  }
  throw new Error('AUTHOR_REFERENCE_INVALID_' + field)
}

function validateKind(kind: AuthorReferenceKind) {
  if (kind !== 'style' && kind !== 'fiction' && kind !== 'reality') {
    throw new Error('AUTHOR_REFERENCE_INVALID_KIND')
  }
  return kind
}

function validateStatus(status: AuthorReferenceStatus) {
  if (!['candidate', 'active', 'rejected'].includes(status)) {
    throw new Error('AUTHOR_REFERENCE_INVALID_STATUS')
  }
  return status
}

/** A store of bounded reference abstracts and source metadata, with exact scope on every operation. */
export class AuthorReferenceRepository {
  constructor(private readonly database: Database.Database) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS author_references (
        id TEXT PRIMARY KEY NOT NULL,
        authorId TEXT NOT NULL,
        bookId TEXT,
        kind TEXT NOT NULL CHECK(kind IN ('style', 'fiction', 'reality')),
        title TEXT NOT NULL,
        abstract TEXT NOT NULL,
        source TEXT NOT NULL,
        coverage TEXT NOT NULL,
        locator TEXT NOT NULL,
        certainty TEXT NOT NULL CHECK(certainty IN ('verified', 'reported', 'fictional', 'unknown')),
        status TEXT NOT NULL CHECK(status IN ('candidate', 'active', 'rejected')),
        readerVersion TEXT NOT NULL DEFAULT 'manual/1',
        createdAt INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS author_reference_scope ON author_references(authorId, bookId, status, createdAt DESC);
    `)
    const columns = database.prepare('PRAGMA table_info(author_references)').all() as Array<{ name: string }>
    if (!columns.some(column => column.name === 'readerVersion')) {
      database.exec("ALTER TABLE author_references ADD COLUMN readerVersion TEXT NOT NULL DEFAULT 'manual/1'")
    }
  }

  create(input: AuthorReferenceInput): AuthorReferenceRecord {
    return this.insert(input, false)
  }

  /** Idempotent insert for evidence imports that may be retried after an interrupted job. */
  createIfAbsent(input: AuthorReferenceInput): AuthorReferenceRecord {
    return this.insert(input, true)
  }

  private insert(input: AuthorReferenceInput, ignoreExisting: boolean): AuthorReferenceRecord {
    const scope = validateScope(input)
    validateId(input.id)
    if (!['verified', 'reported', 'fictional', 'unknown'].includes(input.certainty)) {
      throw new Error('AUTHOR_REFERENCE_INVALID_CERTAINTY')
    }

    const record: AuthorReferenceRecord = {
      ...scope,
      id: input.id,
      kind: validateKind(input.kind),
      title: normalizedText(input.title, 'TITLE', 160),
      abstract: normalizedText(input.abstract, 'ABSTRACT', 420),
      source: normalizedText(input.source, 'SOURCE', ignoreExisting ? 12_000 : 320),
      coverage: normalizedText(input.coverage, 'COVERAGE', 280),
      locator: normalizedText(input.locator, 'LOCATOR', 1100),
      certainty: input.certainty,
      status: validateStatus(input.status === undefined ? 'candidate' : input.status),
      readerVersion: normalizedText(input.readerVersion ?? 'manual/1', 'READER_VERSION', 80),
      createdAt: input.createdAt ?? Date.now(),
    }
    if (!Number.isSafeInteger(record.createdAt) || record.createdAt < 0) {
      throw new Error('AUTHOR_REFERENCE_INVALID_CREATED_AT')
    }

    const result = this.database.prepare(`
      INSERT ${ignoreExisting ? 'OR IGNORE ' : ''}INTO author_references
        (id, authorId, bookId, kind, title, abstract, source, coverage, locator, certainty, status, readerVersion, createdAt)
      VALUES (@id, @authorId, @bookId, @kind, @title, @abstract, @source, @coverage, @locator, @certainty, @status, @readerVersion, @createdAt)
    `).run(record)
    if (result.changes === 0) {
      const existing = this.get(scope, record.id)
      if (existing) return existing
      throw new Error('AUTHOR_REFERENCE_ID_CONFLICT')
    }
    return record
  }

  /** Store only successfully read evidence, preserving scope, coverage, and reader receipt version. */
  importReadingReceipt(scopeInput: AuthorReferenceScope, receipt: AuthorReadingReceipt, status: AuthorReferenceStatus = 'active'): AuthorReferenceRecord[] {
    const scope = validateScope(scopeInput)
    if (!receipt || !Number.isSafeInteger(receipt.version) || receipt.version < 1 ||
      typeof receipt.createdAt !== 'string' || !Number.isFinite(Date.parse(receipt.createdAt)) || !Array.isArray(receipt.sources)) {
      throw new Error('AUTHOR_REFERENCE_INVALID_RECEIPT')
    }
    const createdAt = Date.parse(receipt.createdAt)
    const readerVersion = `moshu-reading-receipt/${receipt.version}`
    const records: AuthorReferenceInput[] = []
    for (const source of receipt.sources) {
      if ((source.status !== 'ok' && source.status !== 'partial') || !Array.isArray(source.evidence) || !source.evidence.length) continue
      const pageTitle = source.evidence.find(item => item.locator === 'title')?.text.trim()
      const host = (() => { try { return new URL(source.source).hostname } catch { return source.source } })()
      const baseTitle = readReferenceText(pageTitle || host || '外部资料', 110)
      const coverage = readReferenceText([
        `阅读器：${readerVersion}`,
        `读取状态：${source.status}`,
        source.coverage.read.length ? `已读：${source.coverage.read.join('、')}` : '',
        source.coverage.unread.length ? `未读：${source.coverage.unread.join('、')}` : '',
        source.gaps.length ? `缺口：${source.gaps.join('、')}` : '',
      ].filter(Boolean).join('；'), 280)
      for (const evidence of source.evidence) {
        if (typeof evidence.locator !== 'string' || typeof evidence.text !== 'string' || !evidence.text.trim()) continue
        const id = 'read-' + createHash('sha256').update(JSON.stringify([
          scope.authorId, scope.bookId, readerVersion, source.source, evidence.locator, evidence.text.normalize('NFC'),
        ])).digest('hex')
        records.push({
          ...scope, id, kind: 'reality',
          title: readReferenceText(`${evidence.locator === 'title' ? '页面标题' : '资料摘录'} · ${baseTitle}`, 160),
          abstract: readReferenceText(evidence.text, 420), source: source.source,
          coverage, locator: readReferenceText(`${source.source}#${evidence.locator}`, 1100),
          certainty: 'reported', status, readerVersion, createdAt,
        })
      }
    }
    return this.database.transaction(() => records.map(record => this.createIfAbsent(record))).immediate()
  }

  importBilibiliSubtitleCues(scopeInput: AuthorReferenceScope, result: BilibiliSubtitleResult, cueIndexes: number[]): AuthorReferenceRecord[] {
    const scope = validateScope(scopeInput)
    if (!result || !/^BV[0-9A-Za-z]{10}$/.test(result.bvid) ||
      (result.status !== 'ready' && result.status !== 'partial') ||
      !Number.isSafeInteger(result.part) || (result.part ?? 0) < 1 || (result.part ?? 0) > 1000 ||
      typeof result.language !== 'string' || !/^[a-z0-9]{1,8}(?:-[a-z0-9]{1,8}){0,3}$/i.test(result.language) ||
      !['manual', 'ai', 'unknown'].includes(result.kind ?? '') || !Array.isArray(result.cues) ||
      !Array.isArray(cueIndexes) || cueIndexes.length < 1 || cueIndexes.length > 12 ||
      cueIndexes.some(index => !Number.isSafeInteger(index) || index < 0 || index >= result.cues.length) ||
      new Set(cueIndexes).size !== cueIndexes.length) {
      throw new Error('AUTHOR_REFERENCE_INVALID_BILIBILI_CUES')
    }

    const part = result.part!
    const language = result.language!
    const trackKind = result.kind!
    const source = `https://www.bilibili.com/video/${result.bvid}/?p=${part}`
    const coverage = `B 站字幕；${result.status === 'partial' ? '部分覆盖' : '所选字幕轨已读'}；读取 ${result.cues.length} 条；画面和音频未读取` +
      (result.code ? `；状态 ${result.code}` : '')
    const records = cueIndexes.map(index => {
      const cue = result.cues[index]
      if (!cue || !Number.isSafeInteger(cue.startMs) || cue.startMs < 0 || !Number.isSafeInteger(cue.endMs) ||
        cue.endMs <= cue.startMs || typeof cue.text !== 'string' || !cue.text.trim() || cue.text.length > 400) {
        throw new Error('AUTHOR_REFERENCE_INVALID_BILIBILI_CUES')
      }
      const identity = [scope.authorId, scope.bookId, result.bvid, part, result.cid ?? null,
        language, trackKind, cue.startMs, cue.endMs, cue.text.normalize('NFC')]
      const id = 'bili-' + createHash('sha256').update(JSON.stringify(identity)).digest('hex')
      const locator = `P${part} · ${language} · ${trackKind} · ${cue.startMs}-${cue.endMs}ms` +
        (result.cid ? ` · CID ${result.cid}` : '')
      return {
        ...scope, id, kind: 'reality' as const,
        title: `B 站字幕 · ${result.bvid} P${part} · ${cue.startMs}ms`,
        abstract: cue.text, source, coverage, locator, certainty: 'reported' as const,
        readerVersion: 'moshu-bilibili-subtitles/1', status: 'candidate' as const, createdAt: Date.now(),
      }
    })
    return this.database.transaction(() => records.map(record => this.createIfAbsent(record))).immediate()
  }

  /** Exact lookup for management. Callers preparing model context should only use active records. */
  get(scope: AuthorReferenceScope, id: string): AuthorReferenceRecord | null {
    const { authorId, bookId } = validateScope(scope)
    validateId(id)
    const record = this.database.prepare(`
      SELECT * FROM author_references WHERE authorId = ? AND bookId IS ? AND id = ?
    `).get(authorId, bookId, id) as AuthorReferenceRecord | undefined
    return record ?? null
  }

  /** Query active material by default. Management views may explicitly request candidates. */
  query(input: AuthorReferenceQuery): AuthorReferenceRecord[] {
    const scope = validateScope(input)
    const status = validateStatus(input.status === undefined ? 'active' : input.status)
    const kind = input.kind === undefined ? null : validateKind(input.kind)
    const query = input.query === undefined ? '' : normalizedText(input.query, 'QUERY', 180, true)
    const limit = input.limit === undefined ? 4 : input.limit
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error('AUTHOR_REFERENCE_INVALID_LIMIT')

    return this.database.prepare(`
      SELECT * FROM author_references
      WHERE authorId = @authorId AND bookId IS @bookId AND status = @status
        AND (@kind IS NULL OR kind = @kind)
        AND (@query = '' OR instr(lower(title || ' ' || abstract || ' ' || source), lower(@query)) > 0)
      ORDER BY createdAt DESC, rowid DESC
      LIMIT @limit
    `).all({ ...scope, kind, query, status, limit }) as AuthorReferenceRecord[]
  }

  remove(scope: AuthorReferenceScope, id: string): boolean {
    const { authorId, bookId } = validateScope(scope)
    validateId(id)
    return this.database.prepare(`
      DELETE FROM author_references WHERE authorId = ? AND bookId IS ? AND id = ?
    `).run(authorId, bookId, id).changes === 1
  }

  edit(scope: AuthorReferenceScope, input: AuthorReferenceEdit) {
    const { authorId, bookId } = validateScope(scope)
    validateId(input?.id)
    const title = normalizedText(input.title, 'TITLE', 160)
    const abstract = normalizedText(input.abstract, 'ABSTRACT', 420)
    return this.database.transaction(() => {
      const result = this.database.prepare(`
        UPDATE author_references SET title = ?, abstract = ?
        WHERE authorId = ? AND bookId IS ? AND id = ? AND status IN ('candidate', 'active') AND title = ? AND abstract = ?
      `).run(title, abstract, authorId, bookId, input.id,
        normalizedText(input.expectedTitle, 'TITLE', 160), normalizedText(input.expectedAbstract, 'ABSTRACT', 420))
      if (!result.changes) throw new Error('AUTHOR_REFERENCE_EDIT_CONFLICT')
      return this.get(scope, input.id)!
    }).immediate()
  }

  adopt(scope: AuthorReferenceScope, id: string) {
    const { authorId, bookId } = validateScope(scope)
    validateId(id)
    return this.database.prepare(`UPDATE author_references SET status = 'active'
      WHERE authorId = ? AND bookId IS ? AND id = ? AND status = 'candidate'`)
      .run(authorId, bookId, id).changes === 1
  }

  updateStatus(scope: AuthorReferenceScope, id: string, status: AuthorReferenceStatus) {
    const { authorId, bookId } = validateScope(scope)
    validateId(id)
    return this.database.prepare('UPDATE author_references SET status = ? WHERE authorId = ? AND bookId IS ? AND id = ?')
      .run(validateStatus(status), authorId, bookId, id).changes === 1
  }
}
