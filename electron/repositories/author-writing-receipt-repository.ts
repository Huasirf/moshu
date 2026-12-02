import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { AuthorWritingReceipt } from '../../src/shared/author-core'

type StartReceipt = Omit<AuthorWritingReceipt, 'id' | 'status' | 'startedAt' | 'finishedAt' | 'error' | 'tokens'>
export const authorWritingTables = { author_writing_receipts: 'id bookId startedAt body' } as const

export class AuthorWritingReceiptRepository {
  constructor(private readonly database: Database.Database) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS author_writing_receipts (
        id TEXT PRIMARY KEY NOT NULL,
        bookId TEXT NOT NULL,
        startedAt INTEGER NOT NULL,
        body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS author_writing_receipts_book ON author_writing_receipts(bookId, startedAt DESC);
    `)
    const endedAt = Date.now()
    database.prepare(`UPDATE author_writing_receipts
      SET body = json_set(body, '$.status', 'interrupted', '$.finishedAt', ?)
      WHERE json_extract(body, '$.status') = 'running'`).run(endedAt)
  }

  start(bookId: string, input: StartReceipt) {
    const record: AuthorWritingReceipt = { ...input, id: randomUUID(), status: 'running', startedAt: Date.now() }
    this.database.prepare('INSERT INTO author_writing_receipts (id, bookId, startedAt, body) VALUES (?, ?, ?, ?)')
      .run(record.id, bookId, record.startedAt, JSON.stringify(record))
    return record
  }

  finish(record: AuthorWritingReceipt, status: 'returned' | 'failed' | 'cancelled', details: { error?: string; tokens?: number }) {
    this.database.prepare('UPDATE author_writing_receipts SET body = ? WHERE id = ?')
      .run(JSON.stringify({ ...record, ...details, status, finishedAt: Date.now() }), record.id)
  }

  list(bookId: string) {
    const rows = this.database.prepare(
      'SELECT body FROM author_writing_receipts WHERE bookId = ? ORDER BY startedAt DESC, rowid DESC LIMIT 100',
    ).all(bookId) as { body: string }[]
    return rows.map(row => JSON.parse(row.body) as AuthorWritingReceipt)
  }
}
