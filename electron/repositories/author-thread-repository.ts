import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentConversation } from '../../src/stores/agent-store'
import type { SavedThreads, ThreadStoragePatch } from '../../src/shared/author-thread-storage'
import { restoreThreadEvents, type LegacyAgentMessage } from '../../src/services/agent/thread-events'

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')

/** The task queue spans books. Keep its journal apart from whichever manuscript DB is open. */
export class AuthorThreadRepository {
  private db: import('better-sqlite3').Database

  constructor(directory: string) {
    fs.mkdirSync(directory, { recursive: true })
    this.db = new Database(path.join(directory, 'author-threads.sqlite'))
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS preferences (id INTEGER PRIMARY KEY CHECK(id = 1), body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, created REAL NOT NULL, header TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        thread TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        id TEXT NOT NULL, position INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (thread, id)
      );
      CREATE INDEX IF NOT EXISTS event_order ON events(thread, position);
    `)
    try {
      if (!this.db.prepare('SELECT id FROM preferences WHERE id = 1').get()) {
        const oldPath = path.join(directory, 'author-agent-state.json')
        const old = fs.existsSync(oldPath) ? JSON.parse(fs.readFileSync(oldPath, 'utf8'))?.state : null
        const legacy: Array<AgentConversation & { messages?: LegacyAgentMessage[] }> = old?.conversations ?? []
        this.write({
          settings: { defaultMode: old?.defaultMode ?? 'planning', activeConversationId: old?.activeConversationId ?? null, activeByProject: old?.activeByProject ?? {} },
          remove: [], threads: legacy.map(({ events, messages, ...header }) => ({
            header, remove: [], events: (events ?? restoreThreadEvents(messages ?? [])).map((event, index) => ({ index, event })),
          })),
        })
      }
    } catch (error) { this.db.close(); throw error }
  }

  read(): SavedThreads {
    return this.db.transaction(() => {
      const prefs = this.db.prepare('SELECT body FROM preferences WHERE id = 1').get() as { body: string }
      const headers = this.db.prepare('SELECT header FROM threads ORDER BY created DESC, rowid DESC').all() as { header: string }[]
      const conversations = headers.map(({header}) => ({ ...JSON.parse(header), events: [] }) as AgentConversation)
      const byId = new Map(conversations.map(thread => [thread.id, thread]))
      for (const row of this.db.prepare('SELECT thread, body FROM events ORDER BY thread, position').iterate() as Iterable<{thread: string; body: string}>) {
        byId.get(row.thread)!.events.push(JSON.parse(row.body))
      }
      return { ...JSON.parse(prefs.body), conversations }
    })()
  }

  write(patch: ThreadStoragePatch) {
    const upsertThread = this.db.prepare('INSERT INTO threads(id,created,header) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET header=excluded.header')
    const upsertEvent = this.db.prepare('INSERT INTO events(thread,id,position,body) VALUES (?,?,?,?) ON CONFLICT(thread,id) DO UPDATE SET position=excluded.position, body=excluded.body')
    const deleteEvent = this.db.prepare('DELETE FROM events WHERE thread=? AND id=?')
    const deleteThread = this.db.prepare('DELETE FROM threads WHERE id=?')
    this.db.transaction(() => {
      for (const id of patch.remove) deleteThread.run(id)
      for (const { header, events, remove } of patch.threads) {
        upsertThread.run(header.id, header.createdAt, JSON.stringify(header))
        for (const id of remove) deleteEvent.run(header.id, id)
        for (const { index, event } of events) upsertEvent.run(header.id, event.id, index, JSON.stringify(event))
      }
      if (patch.settings) this.db.prepare('INSERT OR REPLACE INTO preferences VALUES (1,?)').run(JSON.stringify(patch.settings))
    })()
  }

  close() { this.db.close() }
}
