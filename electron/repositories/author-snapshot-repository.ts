import type Database from 'better-sqlite3'
import type { AuthorCoreSnapshot } from '../../src/shared/author-core'

export interface PublishedAuthorSnapshot {
  snapshot: AuthorCoreSnapshot
  modelId: string
  modelVersion: string
  memoryVersions: Array<{ id: string; revision: number }>
  values?: string[]
  learnedReferences?: Array<{ id: string; digest: string }>
  growthAnchor?: string
}

/** Store identifiers only. Memory is resolved by revision on each generation. */
export class AuthorSnapshotRepository {
  constructor(private readonly db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS author_snapshots (
        id TEXT PRIMARY KEY NOT NULL,
        content TEXT NOT NULL,
        publishedAt INTEGER NOT NULL
      )
    `)
  }

  publish(record: PublishedAuthorSnapshot, automatic = false) {
    const previous = this.get(record.snapshot.snapshotId)
    if (!previous) {
      this.db.prepare('INSERT INTO author_snapshots (id, content, publishedAt) VALUES (?, ?, ?)')
        .run(record.snapshot.snapshotId, JSON.stringify(record), automatic ? 0 : Date.now())
    } else if (!automatic) {
      this.db.prepare('UPDATE author_snapshots SET publishedAt = ? WHERE id = ?')
        .run(Date.now(), record.snapshot.snapshotId)
    }
    return record.snapshot
  }

  get(id?: string): PublishedAuthorSnapshot | null {
    const row = (id
      ? this.db.prepare('SELECT content FROM author_snapshots WHERE id = ?').get(id)
      : this.db.prepare('SELECT content FROM author_snapshots ORDER BY publishedAt DESC, rowid DESC LIMIT 1').get()) as { content: string } | undefined
    return row ? JSON.parse(row.content) as PublishedAuthorSnapshot : null
  }
}
