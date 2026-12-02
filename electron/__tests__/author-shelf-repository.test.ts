import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { AuthorShelfRepository } from '../repositories/author-shelf-repository'

describe('author notes and work', () => {
  it('keeps dated and undated notes, revisions and request idempotency across reopen', () => {
    const db = new Database(':memory:')
    try {
      const shelf = new AuthorShelfRepository(db, 'author')
      const first = shelf.saveNote({ requestId: 'new', text: '今天要读进站前的几页。', dueDay: '2026-11-26' }, 'author')
      expect(shelf.saveNote({ requestId: 'new', text: first.current.text, dueDay: first.dueDay }, 'author')).toEqual(first)
      expect(() => shelf.saveNote({ requestId: 'new', text: '修错了正文' })).toThrow('AUTHOR_SHELF_REQUEST_CONFLICT')
      shelf.saveNote({ requestId: 'undated', text: '留给以后。' })
      const second = shelf.saveNote({ requestId: 'edit', id: first.id, expectedRevision: 1, text: '把上次读到的疑问一块带去。' })
      expect(second).toMatchObject({ revision: 2, dueDay: null, status: 'open' })
      expect(second.current.editor).toBe('owner')
      expect(() => shelf.saveNote({ requestId: 'stale', id: first.id, expectedRevision: 1, text: '过时的修改' }))
        .toThrow('AUTHOR_SHELF_REVISION_CONFLICT')
      const close = { requestId: 'close', id: first.id, expectedRevision: 2, status: 'done' as const }
      const third = shelf.changeStatus(close)
      const reopened = new AuthorShelfRepository(db, 'author')
      expect(reopened.changeStatus(close)).toEqual(third)
      expect(reopened.history(first.id).revisions.map(entry => [entry.revision, entry.text, entry.status]))
        .toEqual([[3, second.current.text, 'done'], [2, second.current.text, 'open'], [1, first.current.text, 'open']])
      expect(reopened.page({ kind: 'note', status: 'open' }).items).toHaveLength(1)
      expect(reopened.page({ kind: 'note', status: 'done' }).items[0].id).toBe(first.id)
    } finally { db.close() }
  })

  it('preserves each source sample and model across work revisions and shelving', () => {
    const db = new Database(':memory:')
    try {
      const shelf = new AuthorShelfRepository(db, 'author')
      const first = shelf.saveWork({ requestId: 'book-one', title: '雨夜', jobId: 'sample-first' },
        { text: '陈遥站在窗边，等雨停。\n隔壁收起了伞。', model: 'fixture-gemini' })
      expect(first.current).toMatchObject({ jobId: 'sample-first', model: 'fixture-gemini', dueDay: null, editor: 'author' })
      shelf.saveWork({ requestId: 'book-two', id: first.id, expectedRevision: 1, title: '雨仍下', jobId: 'sample-rewrite' },
        { text: '隔壁收起伞时，陈遥还在窗边。', model: 'fixture-deepseek' })
      shelf.changeStatus({ requestId: 'shelve', id: first.id, expectedRevision: 2, status: 'shelved' })
      const history = shelf.history(first.id)
      expect(history.item).toMatchObject({ revision: 3, status: 'shelved', title: '雨仍下' })
      expect(history.revisions.map(revision => [revision.jobId, revision.model, revision.editor]))
        .toEqual([['sample-rewrite', 'fixture-deepseek', 'owner'], ['sample-rewrite', 'fixture-deepseek', 'author'],
          ['sample-first', 'fixture-gemini', 'author']])
      expect(history.revisions.at(-1)?.text).toBe('陈遥站在窗边，等雨停。\n隔壁收起了伞。')
      expect(shelf.page({ kind: 'note' }).items).toEqual([])
      expect(shelf.page({ kind: 'work', status: 'open' }).items).toEqual([])
      expect(() => shelf.changeStatus({ requestId: 'invalid', id: first.id, expectedRevision: 3, status: 'done' }))
        .toThrow('AUTHOR_SHELF_INVALID_INPUT')
    } finally { db.close() }
  })

  it('paginates same-time updates and prevents cross-author reads and writes', () => {
    const db = new Database(':memory:')
    try {
      const a = new AuthorShelfRepository(db, 'author-a')
      const b = new AuthorShelfRepository(db, 'author-b')
      const first = a.saveNote({ requestId: 'same', text: 'First' })
      a.saveNote({ requestId: 'next', text: 'Second' })
      b.saveNote({ requestId: 'same', text: 'Another owner' })
      const one = a.page({ kind: 'note', limit: 1 })
      const two = a.page({ kind: 'note', limit: 1, before: one.next ?? undefined })
      expect(one.next).not.toBeNull()
      expect(two.next).toBeNull()
      expect(one.items[0].id).not.toBe(two.items[0].id)
      expect(b.page({ kind: 'note' }).items.map(item => item.preview)).toEqual(['Another owner'])
      expect(() => b.history(first.id)).toThrow('AUTHOR_SHELF_NOT_FOUND')
      expect(() => b.saveNote({ requestId: 'wrong-owner', id: first.id, expectedRevision: 1, text: 'Hidden' }))
        .toThrow('AUTHOR_SHELF_NOT_FOUND')
      expect(() => a.saveNote({ requestId: 'bad-date', text: 'Invalid', dueDay: '2026-02-29' }))
        .toThrow('AUTHOR_SHELF_INVALID_INPUT')
    } finally { db.close() }
  })
})
