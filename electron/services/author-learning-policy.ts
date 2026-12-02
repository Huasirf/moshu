import type Database from 'better-sqlite3'
import type {
  LearningAssessment, LearningDecision, LearningDecisionPage, LearningDecisionQuery, LearningKind, LearningProposal,
} from '../../src/shared/author-learning'
import { digest } from '../repositories/author-experience-repository'

export const learningTables = {
  author_learning_decisions: 'id authorId operationKey inputDigest sourceId origin locator usage kind outcome code reason targetId targetRevision createdAt version',
} as const

const version = 1
const origins = new Set(['txt', 'web', 'bilibili', 'style', 'lesson', 'habit'])
const uses = new Set(['private', 'trial', 'writing'])
const kinds = new Set<LearningKind>(['observation', 'experience', 'counterexample', 'impression', 'habit'])
const acceptedOutcomes = new Set(['admit', 'admit_as_counterexample'])
const identifier = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 &&
  value.length <= 500 && Array.from(value).every(character => {
    const code = character.charCodeAt(0)
    return code >= 32 && code !== 127
  })
const compact = (text: string | undefined, max: number) => text
  ? Array.from(text).filter(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
    .join('').trim().slice(0, max) : ''

export function isAdmitted(assessment: LearningAssessment) {
  return acceptedOutcomes.has(assessment.outcome)
}

/** The caller supplies evidence verified against bytes/cues from the actual reader, never from the model. */
export class AuthorLearningPolicy {
  constructor(private readonly db: Database.Database, private readonly authorId: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS author_learning_decisions (
        id INTEGER PRIMARY KEY, authorId TEXT NOT NULL, operationKey TEXT NOT NULL, inputDigest TEXT NOT NULL,
        sourceId TEXT, origin TEXT NOT NULL, locator TEXT, usage TEXT NOT NULL, kind TEXT NOT NULL,
        outcome TEXT NOT NULL, code TEXT NOT NULL, reason TEXT NOT NULL, targetId TEXT, targetRevision INTEGER,
        createdAt INTEGER NOT NULL, version INTEGER NOT NULL, UNIQUE(authorId, operationKey)
      );
      CREATE INDEX IF NOT EXISTS author_learning_source_idx ON author_learning_decisions(authorId, sourceId, id);
    `)
  }

  evaluate(input: LearningProposal): LearningAssessment {
    const initialKind = input.kind ?? 'observation'
    if (!origins.has(input.origin) || !uses.has(input.usage) || !kinds.has(initialKind) ||
      !identifier(input.sourceId) || !compact(input.locator, 500)) {
      return { kind: 'observation', outcome: 'discard', code: 'invalid_source', reason: '来源或用途不可验证。' }
    }
    if (!input.verified) {
      return { kind: initialKind, outcome: 'defer', code: 'missing_evidence', reason: '没有在实际读取的范围内定位到依据。' }
    }
    const observation = compact(input.observation, 600)
    if (!observation) {
      return { kind: initialKind, outcome: 'discard', code: 'empty_observation', reason: '没有值得保存的内容。' }
    }
    if (initialKind === 'habit') {
      const sources = new Set(input.evidenceSourceIds?.filter(identifier))
      if (input.conflict) {
        return { kind: 'impression', outcome: 'admit', code: 'owner_guidance_conflict', reason: '仅留作个人印象，和现行用户教导冲突。' }
      }
      if (input.inference || sources.size < 2 || !compact(input.useWhen, 350) || !compact(input.exception, 350)) {
        return { kind: 'impression', outcome: 'admit', code: 'insufficient_support_for_habit', reason: '暂作个人印象，继续积累独立证据与适用边界。' }
      }
    }
    if (input.inference) {
      return { kind: 'impression', outcome: 'admit', code: 'unconfirmed_interpretation', reason: '依据可定位，解释暂未验证。' }
    }
    if (initialKind === 'counterexample') {
      return { kind: initialKind, outcome: 'admit_as_counterexample', code: 'verified_counterexample',
        reason: compact(input.reason, 300) || '保留其上下文，作为写法比较。' }
    }
    return { kind: initialKind, outcome: 'admit', code: 'verified_observation',
      reason: compact(input.reason, 300) || '依据与本次实际读取范围相符。' }
  }

  record(operationKey: string, input: LearningProposal, assessment: LearningAssessment, target?: { id: string; revision?: number }) {
    if (!identifier(operationKey)) throw new Error('AUTHOR_LEARNING_INVALID_OPERATION')
    const inputDigest = digest(input)
    return this.db.transaction(() => {
      const existing = this.db.prepare('SELECT id, inputDigest FROM author_learning_decisions WHERE authorId = ? AND operationKey = ?')
        .get(this.authorId, operationKey) as { id: number; inputDigest: string } | undefined
      if (existing) {
        if (existing.inputDigest !== inputDigest) throw new Error('AUTHOR_LEARNING_REPLAY_CONFLICT')
        return existing.id
      }
      const stored = this.db.prepare(`INSERT INTO author_learning_decisions
        (authorId, operationKey, inputDigest, sourceId, origin, locator, usage, kind, outcome, code, reason, targetId, targetRevision, createdAt, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(this.authorId, operationKey, inputDigest, input.sourceId, input.origin, compact(input.locator, 500), input.usage,
          assessment.kind, assessment.outcome, assessment.code, compact(assessment.reason, 300),
          target?.id ?? null, target?.revision ?? null, Date.now(), version)
      return Number(stored.lastInsertRowid)
    }).immediate()
  }

  list(input: LearningDecisionQuery = {}): LearningDecisionPage {
    const { cursor, limit = 50, sourceId } = input
    if ((cursor !== undefined && (!Number.isSafeInteger(cursor) || cursor < 1)) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || (sourceId !== undefined && !identifier(sourceId))) {
      throw new Error('AUTHOR_LEARNING_INVALID_PAGE')
    }
    const rows = this.db.prepare(`SELECT id, sourceId, origin, locator, usage, kind, outcome, code, reason,
      targetId, targetRevision, createdAt, version FROM author_learning_decisions WHERE authorId = ?
      AND (? IS NULL OR id < ?) AND (? IS NULL OR sourceId = ?) ORDER BY id DESC LIMIT ?`)
      .all(this.authorId, cursor ?? null, cursor ?? null, sourceId ?? null, sourceId ?? null, limit + 1) as LearningDecision[]
    const items = rows.slice(0, limit)
    return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null }
  }

  removeSource(sourceId: string) {
    this.db.prepare(`UPDATE author_learning_decisions SET sourceId = NULL, locator = NULL, reason = '',
      targetId = NULL, targetRevision = NULL, outcome = 'discard', code = 'source_removed'
      WHERE authorId = ? AND sourceId = ?`).run(this.authorId, sourceId)
  }
}
