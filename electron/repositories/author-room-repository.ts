import type Database from 'better-sqlite3'
import type {
  AuthorRoom, AuthorRoomDream, AuthorRoomHandoff, AuthorRoomKeepsake, AuthorRoomMember, AuthorRoomMessage, AuthorRoomStance,
  AuthorRoomsState,
} from '../../src/shared/author-rooms'

export const authorRoomTables = {
  author_rooms: 'id authorId kind title createdAt archivedAt',
  author_room_state: 'authorId activeRoomId awayFromId revision',
  author_room_messages: 'id authorId roomId sequence actorId name origin text createdAt replyTo model',
  author_room_members: 'id authorId roomId name createdAt',
  author_room_handoffs: 'authorId roomId fromRoomId summary carryAppointments createdAt consumedAt',
  author_room_stances: 'id authorId roomId actorId text evidenceId model createdAt supersedes',
  author_room_dreams: 'id authorId day seed text model createdAt',
  author_room_keepsakes: 'id authorId roomId sourceId excerpt createdAt decidedAt status',
} as const

const schema = `
  CREATE TABLE IF NOT EXISTS author_rooms (
    id TEXT PRIMARY KEY, authorId TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('home', 'private', 'group', 'outing')),
    title TEXT NOT NULL, createdAt INTEGER NOT NULL, archivedAt INTEGER
  );
  CREATE INDEX IF NOT EXISTS author_rooms_by_author ON author_rooms(authorId, createdAt DESC);
  CREATE TABLE IF NOT EXISTS author_room_state (
    authorId TEXT PRIMARY KEY, activeRoomId TEXT NOT NULL REFERENCES author_rooms(id),
    awayFromId TEXT REFERENCES author_rooms(id), revision INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS author_room_messages (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, authorId TEXT NOT NULL,
    roomId TEXT NOT NULL REFERENCES author_rooms(id), actorId TEXT NOT NULL, name TEXT,
    origin TEXT NOT NULL CHECK(origin IN ('owner', 'relay', 'bridge', 'author')),
    text TEXT NOT NULL, createdAt INTEGER NOT NULL, replyTo TEXT REFERENCES author_room_messages(id), model TEXT
  );
  CREATE INDEX IF NOT EXISTS author_room_messages_by_room ON author_room_messages(authorId, roomId, sequence DESC);
  CREATE INDEX IF NOT EXISTS author_room_messages_by_date ON author_room_messages(authorId, origin, createdAt DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS author_room_one_reply_per_message ON author_room_messages(replyTo) WHERE replyTo IS NOT NULL;
  CREATE TABLE IF NOT EXISTS author_room_members (
    id TEXT PRIMARY KEY, authorId TEXT NOT NULL,
    roomId TEXT NOT NULL REFERENCES author_rooms(id), name TEXT NOT NULL, createdAt INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS author_room_members_by_room ON author_room_members(authorId, roomId, createdAt);
  CREATE TABLE IF NOT EXISTS author_room_handoffs (
    authorId TEXT NOT NULL, roomId TEXT PRIMARY KEY REFERENCES author_rooms(id),
    fromRoomId TEXT NOT NULL REFERENCES author_rooms(id), summary TEXT NOT NULL,
    carryAppointments INTEGER NOT NULL DEFAULT 0 CHECK(carryAppointments IN (0, 1)), createdAt INTEGER NOT NULL,
    consumedAt INTEGER
  );
  CREATE TABLE IF NOT EXISTS author_room_stances (
    id TEXT PRIMARY KEY, authorId TEXT NOT NULL, roomId TEXT NOT NULL REFERENCES author_rooms(id),
    actorId TEXT NOT NULL, text TEXT NOT NULL, evidenceId TEXT NOT NULL,
    model TEXT NOT NULL, createdAt INTEGER NOT NULL, supersedes TEXT REFERENCES author_room_stances(id)
  );
  CREATE INDEX IF NOT EXISTS author_room_stances_by_room ON author_room_stances(authorId, roomId, actorId, createdAt DESC);
  CREATE TABLE IF NOT EXISTS author_room_dreams (
    id TEXT PRIMARY KEY, authorId TEXT NOT NULL, day TEXT NOT NULL, seed TEXT,
    text TEXT NOT NULL, model TEXT NOT NULL, createdAt INTEGER NOT NULL,
    UNIQUE(authorId, day)
  );
  CREATE TABLE IF NOT EXISTS author_room_keepsakes (
    id TEXT PRIMARY KEY, authorId TEXT NOT NULL, roomId TEXT NOT NULL REFERENCES author_rooms(id),
    sourceId TEXT NOT NULL REFERENCES author_room_messages(id), excerpt TEXT NOT NULL, createdAt INTEGER NOT NULL,
    decidedAt INTEGER, status TEXT NOT NULL CHECK(status IN ('pending', 'accepted', 'declined')),
    UNIQUE(roomId, sourceId)
  );
  CREATE INDEX IF NOT EXISTS author_room_keepsakes_status ON author_room_keepsakes(authorId, status, createdAt DESC);
`

type RoomPosition = Pick<AuthorRoomsState, 'activeRoomId' | 'awayFromId' | 'revision'>
type RoomMessageDraft = Omit<AuthorRoomMessage, 'sequence'>
type ThreadQuote = { id: string; type: 'user' | 'assistant'; text: string; createdAt: number; activityId?: string }

const messageFields = 'id, sequence, actorId, name, origin, text, createdAt, replyTo, model'
const roomFields = 'id, kind, title, createdAt, archivedAt'
const stanceFields = 'id, actorId, text, evidenceId, model, createdAt, supersedes'
const dreamFields = 'id, day, seed, text, model, createdAt'
const keepsakeFields = 'id, roomId, sourceId, excerpt, createdAt, decidedAt, status'

export class AuthorRoomRepository {
  constructor(private readonly db: Database.Database, private readonly authorId: string) {
    db.exec(schema)
  }

  prepareHome(homeId: string, at: number) {
    this.db.transaction(() => {
      this.db.prepare(`INSERT OR IGNORE INTO author_rooms(id, authorId, kind, title, createdAt)
        VALUES (?, ?, 'home', '', ?)`).run(homeId, this.authorId, at)
      this.db.prepare(`INSERT OR IGNORE INTO author_room_state(authorId, activeRoomId, revision)
        VALUES (?, ?, 1)`).run(this.authorId, homeId)
    }).immediate()
  }

  position(): RoomPosition {
    return this.db.prepare('SELECT activeRoomId, awayFromId, revision FROM author_room_state WHERE authorId = ?')
      .get(this.authorId) as RoomPosition
  }

  room(id: string) {
    return this.db.prepare(`SELECT ${roomFields} FROM author_rooms WHERE authorId = ? AND id = ?`)
      .get(this.authorId, id) as AuthorRoom | undefined
  }

  rooms() {
    return this.db.prepare(`SELECT ${roomFields} FROM author_rooms WHERE authorId = ?
      ORDER BY CASE kind WHEN 'home' THEN 0 ELSE 1 END, createdAt DESC, rowid DESC`).all(this.authorId) as AuthorRoom[]
  }

  create(room: AuthorRoom, revision: number, handoff?: Pick<AuthorRoomHandoff, 'summary' | 'carryAppointments'>) {
    this.db.transaction(() => {
      const existing = this.room(room.id)
      if (existing) {
        const previous = this.handoff(room.id)
        if (existing.kind !== room.kind || existing.title !== room.title ||
          previous?.summary !== handoff?.summary || previous?.carryAppointments !== handoff?.carryAppointments) {
          throw new Error('AUTHOR_ROOM_REQUEST_CONFLICT')
        }
        return
      }
      const position = this.checkedPosition(revision)
      if (position.awayFromId) throw new Error('AUTHOR_ROOM_AWAY')
      const from = this.room(position.activeRoomId)!
      if (handoff && (room.kind !== 'private' || !['home', 'private'].includes(from.kind))) {
        throw new Error('AUTHOR_ROOM_HANDOFF_SCOPE')
      }
      this.db.prepare('INSERT INTO author_rooms(id, authorId, kind, title, createdAt) VALUES (?, ?, ?, ?, ?)')
        .run(room.id, this.authorId, room.kind, room.title, room.createdAt)
      if (handoff) this.db.prepare(`INSERT INTO author_room_handoffs(authorId, roomId, fromRoomId, summary, carryAppointments, createdAt)
        VALUES (?, ?, ?, ?, ?, ?)`).run(this.authorId, room.id, from.id, handoff.summary, Number(handoff.carryAppointments), room.createdAt)
      this.setPosition(room.id, room.kind === 'outing' ? from.id : null)
    }).immediate()
  }

  select(roomId: string, revision: number) {
    this.db.transaction(() => {
      const position = this.checkedPosition(revision)
      if (position.awayFromId) throw new Error('AUTHOR_ROOM_AWAY')
      const room = this.room(roomId)
      if (!room || room.archivedAt !== null || room.kind === 'outing') throw new Error('AUTHOR_ROOM_NOT_AVAILABLE')
      if (roomId !== position.activeRoomId) this.setPosition(roomId, null)
    }).immediate()
  }

  returnFromOuting(revision: number, at: number) {
    this.db.transaction(() => {
      const position = this.checkedPosition(revision)
      if (!position.awayFromId) return
      this.db.prepare("UPDATE author_rooms SET archivedAt = ? WHERE id = ? AND authorId = ? AND kind = 'outing'")
        .run(at, position.activeRoomId, this.authorId)
      this.setPosition(position.awayFromId, null)
    }).immediate()
  }

  private checkedPosition(revision: number) {
    const position = this.position()
    if (position.revision !== revision) throw new Error('AUTHOR_ROOM_STATE_CHANGED')
    return position
  }

  private setPosition(roomId: string, awayFromId: string | null) {
    this.db.prepare(`UPDATE author_room_state SET activeRoomId = ?, awayFromId = ?, revision = revision + 1
      WHERE authorId = ?`).run(roomId, awayFromId, this.authorId)
  }

  messages(roomId: string, before: number, count: number) {
    return this.db.prepare(`SELECT ${messageFields} FROM author_room_messages
      WHERE authorId = ? AND roomId = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?`)
      .all(this.authorId, roomId, before, count) as AuthorRoomMessage[]
  }

  message(roomId: string, id: string) {
    return this.db.prepare(`SELECT ${messageFields} FROM author_room_messages
      WHERE authorId = ? AND roomId = ? AND id = ?`).get(this.authorId, roomId, id) as AuthorRoomMessage | undefined
  }

  reply(roomId: string, messageId: string) {
    return this.db.prepare(`SELECT ${messageFields} FROM author_room_messages
      WHERE authorId = ? AND roomId = ? AND replyTo = ?`).get(this.authorId, roomId, messageId) as AuthorRoomMessage | undefined
  }

  authorMessages(roomId: string, count: number) {
    return this.db.prepare(`SELECT ${messageFields} FROM author_room_messages
      WHERE authorId = ? AND roomId = ? AND origin = 'author' ORDER BY sequence DESC LIMIT ?`)
      .all(this.authorId, roomId, count) as AuthorRoomMessage[]
  }

  post(roomId: string, draft: RoomMessageDraft) {
    this.db.transaction(() => {
      const prior = this.message(roomId, draft.id)
      if (prior) {
        if (prior.actorId !== draft.actorId || prior.text !== draft.text || prior.replyTo !== draft.replyTo) {
          throw new Error('AUTHOR_ROOM_REQUEST_CONFLICT')
        }
        return
      }
      this.insertMessage(roomId, draft)
    }).immediate()
  }

  saveReply(roomId: string, draft: RoomMessageDraft, handoff: AuthorRoomHandoff | null) {
    this.db.transaction(() => {
      const room = this.room(roomId)
      if (!room || room.archivedAt !== null) throw new Error('AUTHOR_ROOM_NOT_AVAILABLE')
      if (draft.replyTo && this.reply(roomId, draft.replyTo)) return
      this.insertMessage(roomId, draft)
      if (handoff) {
        const update = this.db.prepare(`UPDATE author_room_handoffs SET consumedAt = ?
          WHERE authorId = ? AND roomId = ? AND consumedAt IS NULL`).run(draft.createdAt, this.authorId, roomId)
        if (!update.changes) throw new Error('AUTHOR_ROOM_HANDOFF_ALREADY_USED')
      }
    }).immediate()
  }

  private insertMessage(roomId: string, draft: RoomMessageDraft) {
    this.db.prepare(`INSERT INTO author_room_messages(id, authorId, roomId, actorId, name, origin, text, createdAt, replyTo, model)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(draft.id, this.authorId, roomId, draft.actorId, draft.name,
      draft.origin, draft.text, draft.createdAt, draft.replyTo, draft.model)
  }

  pressure(roomId: string) {
    return this.db.prepare(`SELECT count(*) AS messages, coalesce(sum(length(text)), 0) AS characters
      FROM author_room_messages WHERE authorId = ? AND roomId = ?`).get(this.authorId, roomId) as
      { messages: number; characters: number }
  }

  members(roomId: string) {
    return this.db.prepare(`SELECT id, name, createdAt FROM author_room_members WHERE authorId = ? AND roomId = ?
      ORDER BY createdAt, rowid`).all(this.authorId, roomId) as AuthorRoomMember[]
  }

  member(roomId: string, id: string) {
    return this.db.prepare('SELECT id, name, createdAt FROM author_room_members WHERE authorId = ? AND roomId = ? AND id = ?')
      .get(this.authorId, roomId, id) as AuthorRoomMember | undefined
  }

  addMember(roomId: string, member: AuthorRoomMember) {
    this.db.transaction(() => {
      const prior = this.member(roomId, member.id)
      if (prior) {
        if (prior.name !== member.name) throw new Error('AUTHOR_ROOM_REQUEST_CONFLICT')
        return
      }
      if (this.members(roomId).length >= 32) throw new Error('AUTHOR_ROOM_MEMBER_LIMIT')
      this.db.prepare('INSERT INTO author_room_members(id, authorId, roomId, name, createdAt) VALUES (?, ?, ?, ?, ?)')
        .run(member.id, this.authorId, roomId, member.name, member.createdAt)
    }).immediate()
  }

  postFromBridge(roomId: string, member: AuthorRoomMember, draft: RoomMessageDraft) {
    this.db.transaction(() => {
      if (!this.member(roomId, member.id)) this.addMember(roomId, member)
      this.post(roomId, draft)
    }).immediate()
  }

  handoff(roomId: string) {
    const row = this.db.prepare(`SELECT fromRoomId, summary, carryAppointments, createdAt, consumedAt FROM author_room_handoffs
      WHERE authorId = ? AND roomId = ?`).get(this.authorId, roomId) as (Omit<AuthorRoomHandoff, 'carryAppointments'> & { carryAppointments: number }) | undefined
    return row ? { ...row, carryAppointments: Boolean(row.carryAppointments) } : undefined
  }

  stances(roomId: string) {
    return this.db.prepare(`SELECT ${stanceFields} FROM author_room_stances WHERE authorId = ? AND roomId = ?
      ORDER BY createdAt DESC, rowid DESC LIMIT 100`).all(this.authorId, roomId) as AuthorRoomStance[]
  }

  stance(roomId: string, id: string) {
    return this.db.prepare(`SELECT ${stanceFields} FROM author_room_stances WHERE authorId = ? AND roomId = ? AND id = ?`)
      .get(this.authorId, roomId, id) as AuthorRoomStance | undefined
  }

  saveStance(roomId: string, input: AuthorRoomStance) {
    this.db.transaction(() => {
      if (this.stance(roomId, input.id)) return
      if (input.supersedes && this.db.prepare('SELECT 1 FROM author_room_stances WHERE authorId = ? AND roomId = ? AND supersedes = ?')
        .get(this.authorId, roomId, input.supersedes)) throw new Error('AUTHOR_ROOM_STANCE_CHANGED')
      this.db.prepare(`INSERT INTO author_room_stances(id, authorId, roomId, actorId, text, evidenceId, model, createdAt, supersedes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(input.id, this.authorId, roomId, input.actorId, input.text, input.evidenceId, input.model, input.createdAt, input.supersedes)
    }).immediate()
  }

  dreams() {
    return this.db.prepare(`SELECT ${dreamFields} FROM author_room_dreams WHERE authorId = ?
      ORDER BY day DESC LIMIT 30`).all(this.authorId) as AuthorRoomDream[]
  }

  dream(day: string) {
    return this.db.prepare(`SELECT ${dreamFields} FROM author_room_dreams WHERE authorId = ? AND day = ?`)
      .get(this.authorId, day) as AuthorRoomDream | undefined
  }

  hasDreamRequest(id: string) {
    return Boolean(this.db.prepare('SELECT 1 FROM author_room_dreams WHERE authorId = ? AND id = ?').get(this.authorId, id))
  }

  saveDream(dream: AuthorRoomDream) {
    this.db.prepare(`INSERT INTO author_room_dreams(id, authorId, day, seed, text, model, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(authorId, day) DO NOTHING`).run(dream.id, this.authorId, dream.day, dream.seed, dream.text, dream.model, dream.createdAt)
  }

  keepsakes(roomId?: string) {
    return roomId ? this.db.prepare(`SELECT ${keepsakeFields} FROM author_room_keepsakes WHERE authorId = ? AND roomId = ?
      ORDER BY createdAt DESC, rowid DESC`).all(this.authorId, roomId) as AuthorRoomKeepsake[]
      : this.db.prepare(`SELECT ${keepsakeFields} FROM author_room_keepsakes WHERE authorId = ? AND status = 'accepted'
        ORDER BY createdAt DESC, rowid DESC LIMIT 100`).all(this.authorId) as AuthorRoomKeepsake[]
  }

  requestKeepsake(roomId: string, id: string, sourceId: string, excerpt: string, at: number) {
    this.db.transaction(() => {
      const previous = this.keepsakes(roomId)
      if (previous.some(item => item.sourceId === sourceId)) return
      if (previous.length >= 3) throw new Error('AUTHOR_ROOM_KEEPSAKE_LIMIT')
      this.db.prepare(`INSERT INTO author_room_keepsakes(id, authorId, roomId, sourceId, excerpt, createdAt, status)
        VALUES (?, ?, ?, ?, ?, ?, 'pending')`).run(id, this.authorId, roomId, sourceId, excerpt, at)
    }).immediate()
  }

  decideKeepsake(id: string, accept: boolean, at: number) {
    this.db.transaction(() => {
      const current = this.db.prepare('SELECT status FROM author_room_keepsakes WHERE authorId = ? AND id = ?')
        .pluck().get(this.authorId, id)
      if (!current) throw new Error('AUTHOR_ROOM_NOT_AVAILABLE')
      const status = accept ? 'accepted' : 'declined'
      if (current === status) return
      if (current !== 'pending') throw new Error('AUTHOR_ROOM_STATE_CHANGED')
      this.db.prepare('UPDATE author_room_keepsakes SET status = ?, decidedAt = ? WHERE authorId = ? AND id = ?')
        .run(status, at, this.authorId, id)
    }).immediate()
  }

  roomStatements(start: number, end: number, limit: number) {
    return this.db.prepare(`SELECT id, createdAt AS at, roomId, text FROM author_room_messages
      WHERE authorId = ? AND origin = 'author' AND createdAt >= ? AND createdAt < ?
      ORDER BY createdAt DESC, sequence DESC LIMIT ?`).all(this.authorId, start, end, limit) as
      Array<{ id: string; at: number; roomId: string; text: string }>
  }

  homeQuotes(homeId: string, start: number, end: number, limit: number, authorsOnly: boolean, id?: string) {
    // The residence owns only the home thread. Other author conversations are not part of this view.
    const hasConversation = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'author_conversation_events'").get()
    const shares = hasConversation ? this.db.prepare(`SELECT id, at AS createdAt, text, activityId,
      CASE kind WHEN 'reply' THEN 'user' ELSE 'assistant' END AS type FROM author_conversation_events
      WHERE authorId = ? AND at >= ? AND at < ? AND removed = 0 AND (? = 0 OR kind <> 'reply') AND (? IS NULL OR id = ?)
      ORDER BY at DESC, sequence DESC LIMIT ?`).all(this.authorId, start, end, Number(authorsOnly), id ?? null, id ?? null, limit) as ThreadQuote[] : []
    const hasJobs = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'author_jobs'").get()
    const chat = hasJobs ? this.db.prepare(`SELECT j.id || ':' || e.sequence AS id, e.type, e.data AS text, e.createdAt
      FROM author_jobs j JOIN author_job_events e ON e.jobId = j.id
      WHERE j.authorId = ? AND j.conversationId = ? AND j.intent = 'chat'
        AND e.createdAt >= ? AND e.createdAt < ? AND (e.type = 'assistant' OR (? = 0 AND e.type = 'user'))
        AND (? IS NULL OR j.id || ':' || e.sequence = ?)
      ORDER BY e.createdAt DESC, j.id DESC, e.sequence DESC LIMIT ?`)
      .all(this.authorId, homeId, start, end, Number(authorsOnly), id ?? null, id ?? null, limit) as ThreadQuote[] : []
    return [...shares, ...chat].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit)
  }
}
