import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { AuthorLearningPolicy } from '../services/author-learning-policy'
import { AuthorOwnerDirectiveRepository } from '../repositories/author-owner-directive-repository'

describe('automatic author learning policy', () => {
  it('admits verified observations and keeps uncertain or unsupported habits out of effective habits', () => {
    const db = new Database(':memory:')
    const policy = new AuthorLearningPolicy(db, 'author')
    const observation = { sourceId: 'book-1', origin: 'txt' as const, locator: 'L1-3', usage: 'writing' as const,
      verified: true, observation: '一个小动作影响了交接。', kind: 'experience' as const }
    expect(policy.evaluate(observation)).toMatchObject({ outcome: 'admit', code: 'verified_observation' })
    expect(policy.evaluate({ ...observation, sourceId: 'book-2', kind: 'habit', inference: true }))
      .toMatchObject({ outcome: 'admit', kind: 'impression' })
    expect(policy.evaluate({ ...observation, verified: false })).toMatchObject({ outcome: 'defer', code: 'missing_evidence' })
    policy.record('read-1', observation, policy.evaluate(observation), { id: 'experience-1', revision: 1 })
    expect(() => policy.record('read-1', { ...observation, observation: 'changed' }, policy.evaluate(observation))).toThrow('AUTHOR_LEARNING_REPLAY_CONFLICT')
    expect(policy.list().items[0]).toMatchObject({ targetId: 'experience-1', outcome: 'admit' })
    db.close()
  })

  it('captures only direct user guidance, scopes and supersedes same-topic instructions', () => {
    const db = new Database(':memory:')
    const store = new AuthorOwnerDirectiveRepository(db, 'author')
    expect(store.capture({ messageId: 'm1', text: '以后写对白，少让角色把原因都说全。', bookId: 'book-1' }))
      .toMatchObject({ scope: 'author', topic: 'dialogue', active: true })
    expect(store.capture({ messageId: 'm2', text: '这一章先别揭开门的人是谁。', bookId: 'book-1', chapterNumber: 2 }))
      .toMatchObject({ scope: 'chapter', topic: 'disclosure', active: true })
    expect(store.capture({ messageId: 'm3', text: '比如角色会故意撒谎。', bookId: 'book-1' })).toBeNull()
    expect(store.resolve({ bookId: 'book-1', chapterNumber: 2 })).toHaveLength(2)
    const current = store.list().find(item => item.messageId === 'm1')!
    store.change({ id: current.id, expectedRevision: current.revision, requestId: 'change-1', action: 'scope', scope: 'book', bookId: 'book-1' })
    expect(store.resolve({ bookId: 'book-2' }).find(item => item.topic === 'dialogue')).toBeUndefined()
    db.close()
  })
})
