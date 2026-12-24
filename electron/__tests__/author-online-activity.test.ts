import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { AuthorOnlineActivity, authorQuotaTime, checkPublicActivityQuery, activityUrl, defaultAuthorAutonomy } from '../services/author-online-activity'

describe('author online activity', () => {
  it('stores idempotent, redacted activity events and paginates details', () => {
    const db = new Database(':memory:')
    const store = new AuthorOnlineActivity(db)
    store.begin({ id: 'run-1', at: 10, kind: 'web', trigger: 'free', title: '公开研究' })
    store.append('run-1', 'query', { type: 'query', query: '夜班交接', provider: 'bocha' }, 11)
    store.append('run-1', 'url', { type: 'open', url: 'https://example.com/article?token=secret&id=abc' }, 12)
    store.append('run-1', 'url', { type: 'open', url: 'https://example.com/article?id=abc' }, 13)
    store.finish('run-1', 'completed', null, 14)
    const detail = store.detail('run-1')!
    expect(detail.events).toHaveLength(2)
    expect(JSON.stringify(detail)).not.toContain('secret')
    expect(store.page({ limit: 1 }).items[0].id).toBe('run-1')
    expect(store.reserve('operation', 'tasks', '2026-01-01', 15, 1)).toBe(true)
    expect(store.reserve('operation', 'tasks', '2026-01-01', 15, 1)).toBe(false)
    db.close()
  })

  it('rejects private query material and normalizes public links', () => {
    expect(() => checkPublicActivityQuery('find token=private')).toThrow('AUTHOR_RESEARCH_PRIVATE_QUERY')
    expect(activityUrl('https://example.com/story?utm_source=x&id=abc')).toBe('https://example.com/story?id=abc')
    expect(defaultAuthorAutonomy.enabled).toBe(false)
  })

  it('uses a fixed accounting timezone and preserves it after a config change', () => {
    const db = new Database(':memory:')
    const store = new AuthorOnlineActivity(db)
    const first = new Date('2026-07-01T17:00:00.000Z').getTime()
    const initial = store.reserve('one', 'tasks', '2026-07-02', first, 2)
    expect(initial).toBe(true)
    expect(authorQuotaTime(db, 'Asia/Shanghai', first, true).day).toBe('2026-07-02')
    const nextMorning = new Date('2026-07-02T01:00:00.000Z').getTime()
    expect(authorQuotaTime(db, 'America/Los_Angeles', nextMorning, true).day).toBe('2026-07-02')
    expect(authorQuotaTime(db, 'America/Los_Angeles', nextMorning - 86_400_000, true).day).toBe('2026-07-02')
    db.close()
  })

  it('treats shutdown as an idempotent no-op for late callbacks', () => {
    const db = new Database(':memory:')
    const store = new AuthorOnlineActivity(db)
    store.close()
    store.close()
    expect(store.settings().nextAt).toBeNull()
    expect(store.page()).toEqual({ items: [], nextBefore: null })
    expect(store.detail('missing')).toBeNull()
    expect(store.reserve('late', 'tasks', '2026-01-01', 1, 1)).toBe(false)
    db.close()
  })

  it('persists 1000 for every autonomy quota and rejects larger values', () => {
    const db = new Database(':memory:')
    const store = new AuthorOnlineActivity(db)
    const { revision: _revision, ...policy } = defaultAuthorAutonomy
    const limits = {
      ...policy, dailyTasks: 1000, dailyReadingUnits: 1000, dailyVideos: 1000, dailyModelCalls: 1000,
    }
    store.update({ expectedRevision: 0, policy: limits }, 0)
    for (const field of ['dailyTasks', 'dailyReadingUnits', 'dailyVideos', 'dailyModelCalls'] as const) {
      expect(() => store.update({ expectedRevision: 1, policy: { ...limits, [field]: 1001 } }, 0))
        .toThrow('AUTHOR_AUTONOMY_INVALID_POLICY')
    }
    expect(store.settings().policy).toEqual({ ...limits, revision: 1 })
    db.close()
  })
})
