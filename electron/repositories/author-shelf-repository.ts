import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type {
  AuthorShelfHistory, AuthorShelfItem, AuthorShelfKind, AuthorShelfNoteInput, AuthorShelfPage, AuthorShelfQuery,
  AuthorShelfRevision, AuthorShelfStatus, AuthorShelfStatusInput, AuthorShelfSummary, AuthorShelfWorkInput,
} from '../../src/shared/author-shelf'
import { authorDiaryDay } from './author-life-repository'

export const authorShelfTables = {
  author_shelf_items: 'authorId id kind revision updatedAt',
  author_shelf_revisions: 'authorId id revision title status dueDay text jobId model editor at requestId requestHash',
} as const

type RevisionInput = Omit<AuthorShelfRevision, 'revision' | 'at'>
type ItemRow = { id: string; kind: AuthorShelfKind; updatedAt: number }
type Request = { requestId: string; id?: string; expectedRevision?: number }
type Editor = AuthorShelfRevision['editor']

const identifier = /^[\w:.-]{1,160}$/
const workLimit = 120_000
const noteLimit = 200
const shelfStatuses = new Set<AuthorShelfStatus>(['open', 'done', 'shelved'])

function invalid(): never {
  throw new Error('AUTHOR_SHELF_INVALID_INPUT')
}

function idValid(id: unknown): id is string {
  return typeof id === 'string' && identifier.test(id)
}

function cleanText(input: unknown, limit: number) {
  if (typeof input !== 'string' || !input.trim() || input.length > limit || Array.from(input).some(character => {
    const code = character.charCodeAt(0)
    return code < 32 && code !== 9 && code !== 10 && code !== 13 || code === 127
  })) invalid()
  return input.trim()
}

export class AuthorShelfRepository {
  constructor(private readonly db: Database.Database, private readonly authorId: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS author_shelf_items (
        authorId TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('note','work')),
        revision INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        PRIMARY KEY(authorId, id)
      );
      CREATE INDEX IF NOT EXISTS author_shelf_page ON author_shelf_items(authorId, kind, updatedAt DESC, id DESC);
      CREATE TABLE IF NOT EXISTS author_shelf_revisions (
        authorId TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
        title TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('open','done','shelved')), dueDay TEXT,
        text TEXT NOT NULL, jobId TEXT, model TEXT,
        editor TEXT NOT NULL CHECK(editor IN ('owner','author')), at INTEGER NOT NULL,
        requestId TEXT NOT NULL, requestHash TEXT NOT NULL,
        PRIMARY KEY(authorId, id, revision), UNIQUE(authorId, requestId),
        FOREIGN KEY(authorId, id) REFERENCES author_shelf_items(authorId, id) ON DELETE CASCADE
      );`)
  }

  page(input: AuthorShelfQuery): AuthorShelfPage {
    if (!input || input.kind !== 'note' && input.kind !== 'work' ||
      input.status !== undefined && !shelfStatuses.has(input.status) ||
      input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) ||
      input.before !== undefined && (!input.before || !idValid(input.before.id) ||
        !Number.isSafeInteger(input.before.updatedAt) || input.before.updatedAt < 0)) invalid()
    const limit = input.limit ?? 30
    const rows = this.db.prepare(`
      SELECT i.id, i.kind, i.revision, i.updatedAt, r.title, r.status, r.dueDay, substr(r.text, 1, 180) AS preview
      FROM author_shelf_items i INNER JOIN author_shelf_revisions r USING (authorId, id, revision)
      WHERE i.authorId = @authorId AND i.kind = @kind
        AND (@status IS NULL OR r.status = @status)
        AND (@at IS NULL OR (i.updatedAt, i.id) < (@at, @id))
      ORDER BY i.updatedAt DESC, i.id DESC LIMIT @count
    `).all({
      authorId: this.authorId, kind: input.kind, status: input.status ?? null,
      at: input.before?.updatedAt ?? null, id: input.before?.id ?? null, count: limit + 1,
    }) as AuthorShelfSummary[]
    const items = rows.slice(0, limit)
    const last = items.at(-1)
    return { items, next: rows.length > limit && last ? { updatedAt: last.updatedAt, id: last.id } : null }
  }

  history(id: string, beforeRevision?: number): AuthorShelfHistory {
    if (!idValid(id) || beforeRevision !== undefined && (!Number.isSafeInteger(beforeRevision) || beforeRevision < 1)) invalid()
    return this.db.transaction(() => {
      const item = this.get(id)
      if (!item) throw new Error('AUTHOR_SHELF_NOT_FOUND')
      const limit = 10
      const revisions = this.db.prepare(`
        SELECT revision, title, status, dueDay, text, jobId, model, editor, at
        FROM author_shelf_revisions WHERE authorId = ? AND id = ? AND revision < ?
        ORDER BY revision DESC LIMIT ?
      `).all(this.authorId, id, beforeRevision ?? item.revision + 1, limit + 1) as AuthorShelfRevision[]
      const page = revisions.slice(0, limit)
      return { item, revisions: page, nextBeforeRevision: revisions.length > limit ? page.at(-1)!.revision : null }
    })()
  }

  saveNote(input: AuthorShelfNoteInput, editor: Editor = 'owner'): AuthorShelfItem {
    if (!input || input.dueDay != null && !authorDiaryDay(input.dueDay)) invalid()
    const body = cleanText(input.text, noteLimit)
    const title = input.title === undefined ? body.split(/\r?\n/, 1)[0].slice(0, 60) : cleanText(input.title, 120)
    const dueDay = input.dueDay ?? null
    return this.write(input, 'note', [title, body, dueDay, editor], previous => ({
      title, dueDay, text: body, model: null, jobId: null, status: previous?.status ?? 'open', editor,
    }))
  }

  saveWork(input: AuthorShelfWorkInput, source: { text: string; model: string | null }): AuthorShelfItem {
    if (!input || !idValid(input.jobId) || !source) invalid()
    const title = cleanText(input.title, 120)
    const body = cleanText(source.text, workLimit)
    const model = source.model == null ? null : cleanText(source.model, 200)
    return this.write(input, 'work', [title, input.jobId], previous => ({
      title, dueDay: null, text: body, model, jobId: input.jobId, status: previous?.status ?? 'open', editor: 'author',
    }))
  }

  changeStatus(input: AuthorShelfStatusInput): AuthorShelfItem {
    if (!input || !idValid(input.id) || !shelfStatuses.has(input.status)) invalid()
    const previous = this.get(input.id)
    if (!previous) throw new Error('AUTHOR_SHELF_NOT_FOUND')
    if (previous.kind === 'work' && input.status === 'done') invalid()
    return this.write(input, previous.kind, [input.status], prior => {
      if (!prior) throw new Error('AUTHOR_SHELF_NOT_FOUND')
      return { ...prior, status: input.status, editor: 'owner' }
    })
  }

  private get(id: string, revision?: number): AuthorShelfItem | undefined {
    const item = this.db.prepare('SELECT id, kind, updatedAt FROM author_shelf_items WHERE authorId = ? AND id = ?')
      .get(this.authorId, id) as ItemRow | undefined
    if (!item) return
    const current = this.db.prepare(`
      SELECT revision, title, status, dueDay, text, jobId, model, editor, at
      FROM author_shelf_revisions WHERE authorId = ? AND id = ? AND (? IS NULL OR revision = ?)
      ORDER BY revision DESC LIMIT 1
    `).get(this.authorId, id, revision ?? null, revision ?? null) as AuthorShelfRevision | undefined
    if (!current) return
    return {
      ...item, title: current.title, status: current.status, dueDay: current.dueDay,
      revision: current.revision, updatedAt: current.at, preview: current.text.slice(0, 180), current,
    }
  }

  private write(
    input: Request, kind: AuthorShelfKind, payload: unknown[], build: (previous?: AuthorShelfRevision) => RevisionInput,
  ): AuthorShelfItem {
    if (!idValid(input.requestId) || input.id !== undefined && !idValid(input.id) ||
      (input.id === undefined ? input.expectedRevision !== undefined
        : !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision! < 1)) invalid()
    const requestHash = createHash('sha256').update(JSON.stringify([kind, input.id, input.expectedRevision, payload])).digest('hex')
    return this.db.transaction(() => {
      const previous = this.db.prepare('SELECT id, revision, requestHash FROM author_shelf_revisions WHERE authorId = ? AND requestId = ?')
        .get(this.authorId, input.requestId) as { id: string; revision: number; requestHash: string } | undefined
      if (previous) {
        if (requestHash !== previous.requestHash) throw new Error('AUTHOR_SHELF_REQUEST_CONFLICT')
        return this.get(previous.id, previous.revision)!
      }
      const existing = input.id ? this.get(input.id) : undefined
      if (input.id && (!existing || existing.kind !== kind)) throw new Error('AUTHOR_SHELF_NOT_FOUND')
      if (existing && input.expectedRevision !== existing.revision) throw new Error('AUTHOR_SHELF_REVISION_CONFLICT')
      const id = existing?.id ?? randomUUID()
      const revision = (existing?.revision ?? 0) + 1
      const at = Date.now()
      const value = build(existing?.current)
      this.db.prepare(`
        INSERT INTO author_shelf_items (authorId, id, kind, revision, updatedAt) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(authorId, id) DO UPDATE SET revision = excluded.revision, updatedAt = excluded.updatedAt
      `).run(this.authorId, id, kind, revision, at)
      this.db.prepare(`
        INSERT INTO author_shelf_revisions
          (authorId, id, revision, title, status, dueDay, text, jobId, model, editor, at, requestId, requestHash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(this.authorId, id, revision, value.title, value.status, value.dueDay, value.text, value.jobId, value.model,
        value.editor, at, input.requestId, requestHash)
      return this.get(id, revision)!
    }).immediate()
  }
}
