import type Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import type { AuthorMemoryDraft, AuthorStyleEvidence } from '../../src/shared/author-studio'

export interface AuthorMemoryScope { authorId: string; bookId: string | null }
type MemoryKind = AuthorMemoryDraft['kind']
type MemoryStatus = 'candidate' | 'effective' | 'disabled' | 'deleted'

interface MemoryFields {
  title: string
  text: string
  kind: MemoryKind
  sourceLabel: string
  sourceRef: string | null
  useWhen: string | null
  counterexample: string | null
  styleJson?: string | null
}

type MemorySnapshot = MemoryFields & { status: Exclude<MemoryStatus, 'deleted'> }
type MemoryAction = MemoryChange['action'] | 'propose' | 'restore'

export interface MemoryHistoryPage {
  items: Array<{
    revision: number
    action: MemoryAction
    at: number
    reason: string | null
    snapshot: MemorySnapshot | null
    restoredFromRevision: number | null
  }>
  nextBeforeRevision: number | null
}

export interface AuthorMemory extends AuthorMemoryScope, MemoryFields {
  id: string
  status: MemoryStatus
  fingerprint: string | null
  revision: number
  createdAt: number
  updatedAt: number
}

export type MemoryProposal = AuthorMemoryScope & Pick<MemoryFields, 'title' | 'text' | 'kind' | 'sourceLabel'> &
  Partial<Pick<MemoryFields, 'sourceRef' | 'useWhen' | 'counterexample' | 'styleJson'>> & { sourceFingerprint: string }

export interface MemoryChange {
  id: string
  expectedRevision: number
  action: 'approve' | 'enable' | 'disable' | 'delete' | 'edit'
  reason?: string
  patch?: Partial<Omit<MemoryFields, 'kind'>>
}

interface RestoreRequest { id: string; expectedRevision: number; fromRevision: number }
type RestoreChange = RestoreRequest & { action: 'restore' }

const kinds = new Set<MemoryKind>(['technique', 'preference', 'knowledge', 'experience', 'perspective'])
const words = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const validId = (value: unknown) => typeof value === 'string' && /^[\w:.-]{1,160}$/.test(value)

function terms(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase()
  const tokens = [...words.segment(normalized)].filter(part => part.isWordLike).map(part => part.segment)
  for (const run of normalized.match(/\p{Script=Han}{2,}/gu) ?? []) {
    const characters = [...run]
    for (let index = 0; index + 1 < characters.length; index++) tokens.push(characters[index] + characters[index + 1])
  }
  return [...new Set(tokens)]
}

function validateScope(scope: AuthorMemoryScope) {
  if (!validId(scope?.authorId) || (scope.bookId !== null && !validId(scope.bookId))) throw new Error('AUTHOR_MEMORY_INVALID_SCOPE')
}

function value(input: unknown, limit: number, required = false): string {
  if (input == null && !required) return ''
  if (typeof input !== 'string' || input.length > limit || input.includes('\0') || (required && !input.trim())) {
    throw new Error('AUTHOR_MEMORY_INVALID_TEXT')
  }
  return input.trim().normalize('NFC')
}

function normalize(input: MemoryProposal | MemoryFields): MemoryFields {
  if (!kinds.has(input.kind)) throw new Error('AUTHOR_MEMORY_INVALID_KIND')
  return {
    title: value(input.title, 200, true), text: value(input.text, 3600, true), kind: input.kind,
    sourceLabel: value(input.sourceLabel, 320, true), sourceRef: value(input.sourceRef, 1000) || null,
    useWhen: value(input.useWhen, 500) || null, counterexample: value(input.counterexample, 500) || null,
    styleJson: value(input.styleJson, 16_000) || null,
  }
}

export function readStyleEvidence(input?: string | null): AuthorStyleEvidence | undefined {
  if (!input) return undefined
  try {
    const parsed: AuthorStyleEvidence = JSON.parse(input)
    const practice = parsed?.readingPractice
    if (Array.isArray(parsed?.evidence) && Array.isArray(parsed.examplePairs) && Array.isArray(parsed.sceneTags) &&
      parsed.examplePairs.every(pair => pair && typeof pair.context === 'string' && typeof pair.good === 'string' &&
        typeof pair.bad === 'string' && typeof pair.why === 'string') &&
      parsed.evidence.every(item => item && typeof item.locator === 'string' && typeof item.observation === 'string') &&
      parsed.sceneTags.every(tag => typeof tag === 'string') && typeof parsed.expectedEffect === 'string' &&
      (!practice || [practice.favorite, practice.why, practice.technique, practice.boundary, practice.imitation, practice.outcome]
        .every(value => typeof value === 'string') &&
        (practice.tags === undefined || Array.isArray(practice.tags) && practice.tags.every(tag => typeof tag === 'string')) &&
        (practice.quote === undefined || typeof practice.quote === 'string') &&
        (practice.locator === undefined || typeof practice.locator === 'string') &&
        (practice.sourceId === undefined || typeof practice.sourceId === 'string')) &&
      (parsed.experienceEvidence === undefined || Array.isArray(parsed.experienceEvidence) &&
        parsed.experienceEvidence.every(item => item && typeof item.sourceId === 'string' && typeof item.noteId === 'string' &&
          Number.isSafeInteger(item.revision) && typeof item.locator === 'string'))) return parsed
  } catch { /* Legacy or invalid extension data stays out of the prompt. */ }
  return undefined
}

function snapshot(row: AuthorMemory): MemorySnapshot | null {
  const { status, title, text, kind, sourceLabel, sourceRef, useWhen, counterexample, styleJson } = row
  return status === 'deleted' ? null : { status, title, text, kind, sourceLabel, sourceRef, useWhen, counterexample,
    ...(styleJson ? { styleJson } : {}) }
}

/** A separate journal and disposable index, with exact scope on every read and write. */
export class AuthorMemoryRepository {
  constructor(private readonly db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS author_memories (
        id TEXT PRIMARY KEY NOT NULL, authorId TEXT NOT NULL, bookId TEXT,
        status TEXT NOT NULL CHECK(status IN ('candidate', 'effective', 'disabled', 'deleted')),
        revision INTEGER NOT NULL, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
        fingerprint TEXT, title TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL,
        sourceLabel TEXT NOT NULL, sourceRef TEXT, useWhen TEXT, counterexample TEXT, styleJson TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS author_memory_fingerprint
        ON author_memories(authorId, coalesce(bookId, ''), fingerprint) WHERE fingerprint IS NOT NULL;
      CREATE INDEX IF NOT EXISTS author_memory_scope ON author_memories(authorId, bookId, status);
      CREATE TABLE IF NOT EXISTS author_memory_fingerprint_tombstones (
        authorId TEXT NOT NULL, bookId TEXT, fingerprint TEXT NOT NULL, memoryId TEXT NOT NULL,
        deletedAt INTEGER NOT NULL, PRIMARY KEY(authorId, bookId, fingerprint)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS author_memory_fingerprint_tombstone_scope
        ON author_memory_fingerprint_tombstones(authorId, coalesce(bookId, ''), fingerprint);
      CREATE TABLE IF NOT EXISTS author_style_trial_reviews (
        trialId TEXT PRIMARY KEY NOT NULL, authorId TEXT NOT NULL, bookId TEXT, trialRevision INTEGER NOT NULL,
        fingerprint TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('approve', 'reject')),
        formalMemoryId TEXT, decidedAt INTEGER NOT NULL
      );
      DROP INDEX IF EXISTS author_style_trial_review_fingerprint;
      CREATE INDEX IF NOT EXISTS author_style_trial_review_scope
        ON author_style_trial_reviews(authorId, bookId, decision);
      CREATE TABLE IF NOT EXISTS author_memory_revisions (
        memoryId TEXT NOT NULL REFERENCES author_memories(id), revision INTEGER NOT NULL,
        action TEXT NOT NULL, reason TEXT, at INTEGER NOT NULL, snapshotJson TEXT, restoredFromRevision INTEGER,
        PRIMARY KEY(memoryId, revision)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS author_memory_fts USING fts5(memoryId UNINDEXED, tokens, tokenize='unicode61');
    `)
    db.transaction(() => {
      const memoryColumns = db.pragma('table_info(author_memories)') as Array<{ name: string }>
      if (!memoryColumns.some(column => column.name === 'styleJson')) {
        db.exec('ALTER TABLE author_memories ADD COLUMN styleJson TEXT')
      }
      const columns = db.pragma('table_info(author_memory_revisions)') as Array<{ name: string }>
      if (!columns.some(column => column.name === 'snapshotJson')) {
        db.exec('ALTER TABLE author_memory_revisions ADD COLUMN snapshotJson TEXT')
      }
      if (!columns.some(column => column.name === 'restoredFromRevision')) {
        db.exec('ALTER TABLE author_memory_revisions ADD COLUMN restoredFromRevision INTEGER')
      }
    }).immediate()
  }

  propose(input: MemoryProposal): AuthorMemory {
    validateScope(input)
    const fields = normalize(input)
    const fingerprint = createHash('sha256').update(value(input.sourceFingerprint, 8_000, true)).digest('hex')
    const add = this.db.transaction(() => {
      const existing = this.db.prepare(`SELECT * FROM author_memories WHERE authorId = ? AND bookId IS ? AND fingerprint = ?`)
        .get(input.authorId, input.bookId, fingerprint) as AuthorMemory | undefined
      if (existing) return existing
      if (this.db.prepare('SELECT 1 FROM author_memory_fingerprint_tombstones WHERE authorId = ? AND bookId IS ? AND fingerprint = ?')
        .get(input.authorId, input.bookId, fingerprint)) throw new Error('AUTHOR_MEMORY_FINGERPRINT_DELETED')
      const now = Date.now()
      const row = this.db.prepare(`
        INSERT INTO author_memories (
          id, authorId, bookId, status, revision, createdAt, updatedAt,
          fingerprint, title, text, kind, sourceLabel, sourceRef, useWhen, counterexample, styleJson
        ) VALUES (?, ?, ?, 'candidate', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
      `).get(randomUUID(), input.authorId, input.bookId, now, now, fingerprint, fields.title, fields.text,
        fields.kind, fields.sourceLabel, fields.sourceRef, fields.useWhen, fields.counterexample, fields.styleJson) as AuthorMemory
      this.record(row, 'propose', null)
      return row
    })
    return add.immediate()
  }

  list(scope: AuthorMemoryScope): AuthorMemory[] {
    validateScope(scope)
    return this.db.prepare(`
      SELECT * FROM author_memories WHERE authorId = ? AND bookId IS ? ORDER BY updatedAt DESC, rowid DESC
    `).all(scope.authorId, scope.bookId) as AuthorMemory[]
  }

  getByFingerprint(scope: AuthorMemoryScope, fingerprint: string) {
    validateScope(scope)
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('AUTHOR_MEMORY_INVALID_FINGERPRINT')
    return this.db.prepare('SELECT * FROM author_memories WHERE authorId = ? AND bookId IS ? AND fingerprint = ?')
      .get(scope.authorId, scope.bookId, fingerprint) as AuthorMemory | undefined
  }

  search(scope: AuthorMemoryScope, query: string): AuthorMemory[] {
    validateScope(scope)
    const keywords = terms(value(query, 180)).slice(0, 40)
    if (!keywords.length) return []
    const match = keywords.map(word => '"' + word.replaceAll('"', '""') + '"').join(' OR ')
    return this.db.prepare(`
      SELECT m.* FROM author_memory_fts f JOIN author_memories m ON m.id = f.memoryId
      WHERE author_memory_fts MATCH ? AND m.authorId = ? AND m.bookId IS ? AND m.status = 'effective'
      ORDER BY bm25(author_memory_fts), m.updatedAt DESC LIMIT 40
    `).all(match, scope.authorId, scope.bookId) as AuthorMemory[]
  }

  mutate(scope: AuthorMemoryScope, change: MemoryChange): AuthorMemory | null {
    return this.change(scope, change)
  }

  restoreRevision(scope: AuthorMemoryScope, input: RestoreRequest): AuthorMemory | null {
    if (!validId(input.id) || !Number.isSafeInteger(input.expectedRevision) ||
      !Number.isSafeInteger(input.fromRevision) || input.fromRevision < 1 || input.fromRevision >= input.expectedRevision) {
      throw new Error('AUTHOR_MEMORY_INVALID_HISTORY')
    }
    return this.change(scope, { ...input, action: 'restore' })
  }

  private change(scope: AuthorMemoryScope, change: MemoryChange | RestoreChange): AuthorMemory | null {
    validateScope(scope)
    const edit = this.db.transaction(() => {
      const row = this.get(scope, change.id)
      if (!row) return null
      if (row.revision !== change.expectedRevision) throw new Error('AUTHOR_MEMORY_REVISION_CONFLICT')
      const status = nextStatus(row.status, change.action)
      const fields = this.nextFields(row, change)
      if (change.action === 'delete' && row.fingerprint) {
        this.db.prepare(`INSERT OR IGNORE INTO author_memory_fingerprint_tombstones
          (authorId, bookId, fingerprint, memoryId, deletedAt) VALUES (?, ?, ?, ?, ?)`)
          .run(row.authorId, row.bookId, row.fingerprint, row.id, Date.now())
      }
      const next = this.db.prepare(`
        UPDATE author_memories
        SET status = ?, revision = revision + 1, updatedAt = ?, title = ?, text = ?, sourceLabel = ?,
          sourceRef = ?, useWhen = ?, counterexample = ?, styleJson = ?, fingerprint = CASE WHEN ? = 'deleted' THEN NULL ELSE fingerprint END
        WHERE id = ? RETURNING *
      `).get(status, Date.now(), fields.title, fields.text, fields.sourceLabel,
        fields.sourceRef, fields.useWhen, fields.counterexample, fields.styleJson ?? null, status, row.id) as AuthorMemory
      this.db.prepare('DELETE FROM author_memory_fts WHERE memoryId = ?').run(row.id)
      if (status === 'effective') this.index(next)
      if (status === 'deleted') {
        this.db.prepare('UPDATE author_memory_revisions SET reason = NULL, snapshotJson = NULL WHERE memoryId = ?').run(row.id)
      } else {
        // An older database only recorded operation metadata. Preserve its last known contents before editing them.
        this.db.prepare(`
          UPDATE author_memory_revisions SET snapshotJson = ? WHERE memoryId = ? AND revision = ? AND snapshotJson IS NULL
        `).run(JSON.stringify(snapshot(row)), row.id, row.revision)
      }
      const reason = status !== 'deleted' && change.action !== 'restore' ? value(change.reason, 500) || null : null
      this.record(next, change.action, reason, change.action === 'restore' ? change.fromRevision : null)
      return next
    })
    return edit.immediate()
  }

  proposeTrial(input: MemoryProposal, fingerprint: string): AuthorMemory {
    validateScope(input)
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('AUTHOR_MEMORY_INVALID_FINGERPRINT')
    const fields = normalize(input)
    return this.db.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM author_memories WHERE authorId = ? AND bookId IS ? AND fingerprint = ?')
        .get(input.authorId, input.bookId, fingerprint) as AuthorMemory | undefined
      if (existing) return existing
      const tombstone = this.db.prepare('SELECT memoryId FROM author_memory_fingerprint_tombstones WHERE authorId = ? AND bookId IS ? AND fingerprint = ?')
        .get(input.authorId, input.bookId, fingerprint)
      if (tombstone) throw new Error('AUTHOR_MEMORY_FINGERPRINT_DELETED')
      const now = Date.now()
      const row = this.db.prepare(`
        INSERT INTO author_memories (
          id, authorId, bookId, status, revision, createdAt, updatedAt,
          fingerprint, title, text, kind, sourceLabel, sourceRef, useWhen, counterexample, styleJson
        ) VALUES (?, ?, ?, 'candidate', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
      `).get(randomUUID(), input.authorId, input.bookId, now, now, fingerprint, fields.title, fields.text,
        fields.kind, fields.sourceLabel, fields.sourceRef, fields.useWhen, fields.counterexample, fields.styleJson) as AuthorMemory
      this.record(row, 'propose', '从文风试学候选提交审批')
      return row
    }).immediate()
  }

  reviewTrial(input: { trialId: string; authorId: string; bookId: string | null; trialRevision: number;
    fingerprint: string; decision: 'approve' | 'reject'; formalMemoryId?: string | null }): {
      decision: 'approve' | 'reject'; formalMemoryId: string | null; repeated: boolean
    } {
    validateScope(input)
    if (!validId(input.trialId) || !Number.isSafeInteger(input.trialRevision) || input.trialRevision < 1 ||
      !/^[a-f0-9]{64}$/.test(input.fingerprint) || !['approve', 'reject'].includes(input.decision)) {
      throw new Error('AUTHOR_STYLE_TRIAL_INVALID')
    }
    return this.db.transaction((): { decision: 'approve' | 'reject'; formalMemoryId: string | null; repeated: boolean } => {
      const prior = this.db.prepare('SELECT authorId, bookId, trialRevision, fingerprint, decision, formalMemoryId FROM author_style_trial_reviews WHERE trialId = ?')
        .get(input.trialId) as { authorId: string; bookId: string | null; trialRevision: number; fingerprint: string;
          decision: 'approve' | 'reject'; formalMemoryId: string | null } | undefined
      if (prior) {
        if (prior.authorId !== input.authorId || prior.bookId !== input.bookId || prior.fingerprint !== input.fingerprint) {
          throw new Error('AUTHOR_STYLE_TRIAL_SCOPE_CONFLICT')
        }
        if (prior.trialRevision !== input.trialRevision) throw new Error('AUTHOR_STYLE_TRIAL_REVISION_CONFLICT')
        if (prior.decision !== input.decision) throw new Error('AUTHOR_STYLE_TRIAL_ALREADY_REVIEWED')
        return { decision: prior.decision, formalMemoryId: prior.formalMemoryId, repeated: true }
      }
      if (input.decision === 'approve') {
        const earlier = this.db.prepare(`SELECT trialId, formalMemoryId FROM author_style_trial_reviews
          WHERE authorId = ? AND bookId IS ? AND fingerprint = ? AND decision = 'approve'`)
          .get(input.authorId, input.bookId, input.fingerprint) as { trialId: string; formalMemoryId: string | null } | undefined
        if (earlier) {
          this.db.prepare(`INSERT INTO author_style_trial_reviews VALUES (?, ?, ?, ?, ?, 'approve', ?, ?)`)
            .run(input.trialId, input.authorId, input.bookId, input.trialRevision, input.fingerprint, earlier.formalMemoryId, Date.now())
          return { decision: 'approve', formalMemoryId: earlier.formalMemoryId, repeated: true }
        }
      }
      this.db.prepare(`INSERT INTO author_style_trial_reviews
        (trialId, authorId, bookId, trialRevision, fingerprint, decision, formalMemoryId, decidedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(input.trialId, input.authorId, input.bookId, input.trialRevision, input.fingerprint,
          input.decision, input.formalMemoryId ?? null, Date.now())
      return { decision: input.decision, formalMemoryId: input.formalMemoryId ?? null, repeated: false }
    }).immediate()
  }

  rebuild(): number {
    return this.db.transaction(() => {
      this.db.exec('DELETE FROM author_memory_fts')
      const rows = this.db.prepare("SELECT * FROM author_memories WHERE status = 'effective'").all() as AuthorMemory[]
      for (const row of rows) this.index(row)
      return rows.length
    }).immediate()
  }

  history(scope: AuthorMemoryScope, id: string) {
    validateScope(scope)
    return this.db.prepare(`
      SELECT r.revision, r.action, CASE WHEN m.status = 'deleted' THEN NULL ELSE r.reason END AS reason, r.at
      FROM author_memory_revisions r JOIN author_memories m ON m.id = r.memoryId
      WHERE m.authorId = ? AND m.bookId IS ? AND m.id = ? ORDER BY r.revision
    `).all(scope.authorId, scope.bookId, id) as Array<Pick<MemoryHistoryPage['items'][number], 'revision' | 'action' | 'reason' | 'at'>>
  }

  historyPage(scope: AuthorMemoryScope, input: { id: string; beforeRevision?: number; limit?: number }): MemoryHistoryPage {
    validateScope(scope)
    const { id, beforeRevision, limit = 20 } = input
    if (!validId(id) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      (beforeRevision !== undefined && (!Number.isSafeInteger(beforeRevision) || beforeRevision < 1))) {
      throw new Error('AUTHOR_MEMORY_INVALID_HISTORY')
    }
    // Pin the displayed revisions and tombstone check to a single SQLite read transaction.
    return this.db.transaction(() => {
      const memory = this.get(scope, id)
      if (!memory) return { items: [], nextBeforeRevision: null }
      const rows = this.db.prepare(`
        SELECT revision, action, reason, at, snapshotJson, restoredFromRevision FROM author_memory_revisions
        WHERE memoryId = ? AND revision <= ? ORDER BY revision DESC LIMIT ?
      `).all(id, beforeRevision === undefined ? memory.revision : beforeRevision - 1, limit + 1) as
        Array<Omit<MemoryHistoryPage['items'][number], 'snapshot'> & { snapshotJson: string | null }>
      const deleted = memory.status === 'deleted'
      const items = rows.slice(0, limit).map(({ revision, action, reason, at, snapshotJson, restoredFromRevision }) => ({
        revision, action, at, restoredFromRevision, reason: deleted ? null : reason,
        snapshot: deleted ? null : readSnapshot(revision, snapshotJson, memory),
      }))
      return { items, nextBeforeRevision: rows.length > limit ? items[items.length - 1].revision : null }
    })()
  }

  get(scope: AuthorMemoryScope, id: string) {
    validateScope(scope)
    return this.db.prepare('SELECT * FROM author_memories WHERE authorId = ? AND bookId IS ? AND id = ?')
      .get(scope.authorId, scope.bookId, id) as AuthorMemory | undefined
  }

  private nextFields(row: AuthorMemory, change: MemoryChange | RestoreChange): MemoryFields {
    if (change.action === 'delete') {
      return { ...row, title: '', text: '', sourceLabel: '', sourceRef: null, useWhen: null, counterexample: null, styleJson: null }
    }
    if (change.action === 'restore') {
      const entry = this.db.prepare('SELECT snapshotJson FROM author_memory_revisions WHERE memoryId = ? AND revision = ?')
        .get(row.id, change.fromRevision) as { snapshotJson: string | null } | undefined
      const previous = readSnapshot(change.fromRevision, entry?.snapshotJson ?? null, row)
      if (!previous) throw new Error('AUTHOR_MEMORY_HISTORY_UNAVAILABLE')
      return normalize({ ...previous, kind: row.kind })
    }
    if (change.action === 'edit' || (change.action === 'approve' && change.patch)) {
      const patch = Object.fromEntries(Object.entries(change.patch ?? {}).filter(([, field]) => field !== undefined))
      return normalize({ ...row, ...patch })
    }
    return normalize(row)
  }

  private index(row: AuthorMemory) {
    const style = readStyleEvidence(row.styleJson)
    const tokens = terms([row.title, row.text, row.useWhen, row.sourceLabel, ...style?.sceneTags ?? [],
      ...style?.examplePairs.map(pair => pair.context) ?? []].filter(Boolean).join(' ')).join(' ')
    this.db.prepare('INSERT INTO author_memory_fts (memoryId, tokens) VALUES (?, ?)').run(row.id, tokens)
  }

  private record(row: AuthorMemory, action: MemoryAction, reason: string | null, restoredFromRevision: number | null = null) {
    const contents = snapshot(row)
    this.db.prepare(`
      INSERT INTO author_memory_revisions (memoryId, revision, action, reason, at, snapshotJson, restoredFromRevision)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(row.id, row.revision, action, reason, row.updatedAt, contents ? JSON.stringify(contents) : null, restoredFromRevision)
  }
}

function readSnapshot(revision: number, stored: string | null, memory: AuthorMemory): MemorySnapshot | null {
  if (stored) return JSON.parse(stored) as MemorySnapshot
  return revision === memory.revision ? snapshot(memory) : null
}

function nextStatus(status: MemoryStatus, action: MemoryChange['action'] | 'restore'): MemoryStatus {
  if (status !== 'deleted') {
    if (action === 'delete') return 'deleted'
    if (action === 'approve' && status === 'candidate' || action === 'enable' && status === 'disabled') return 'effective'
    if (action === 'disable' && status === 'effective') return 'disabled'
    if (action === 'restore' || action === 'edit' && status !== 'disabled') return status
  }
  throw new Error('AUTHOR_MEMORY_INVALID_TRANSITION')
}
