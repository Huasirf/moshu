import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AuthorReferenceRepository, type AuthorReferenceInput, type AuthorReferenceScope } from '../repositories/author-reference-repository'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')
const library = { authorId: 'author-one', bookId: null }
const bookA = { authorId: 'author-one', bookId: 'book-a' }
const bookB = { authorId: 'author-one', bookId: 'book-b' }
const otherAuthor = { authorId: 'author-two', bookId: 'book-a' }

function reference(overrides: Partial<AuthorReferenceInput> = {}): AuthorReferenceInput {
  return {
    ...library,
    id: 'reference-one',
    kind: 'reality',
    title: '夜航登记',
    abstract: '有些渡口在开航前登记同乘人。',
    source: '码头访谈笔记',
    coverage: '只读第 2 段',
    locator: '访谈笔记#第2段',
    certainty: 'reported',
    ...overrides,
  }
}

describe('AuthorReferenceRepository', () => {
  let database: import('better-sqlite3').Database
  let references: AuthorReferenceRepository

  beforeEach(() => {
    database = new Database(':memory:')
    references = new AuthorReferenceRepository(database)
  })

  afterEach(() => database.close())

  it('keeps bounded source metadata and normalized abstracts without storing extra source text', () => {
    const input = {
      ...reference({ title: '  夜航\n  登记  ', abstract: '  虚拟访谈　记录了流程。\n ' }),
      fullText: 'This value must never be persisted or returned',
    }
    const created = references.create(input)
    expect(created).toMatchObject({
      title: '夜航 登记',
      abstract: '虚拟访谈 记录了流程。',
      source: input.source,
      locator: input.locator,
      coverage: input.coverage,
      certainty: 'reported',
      status: 'candidate',
    })
    expect(created).not.toHaveProperty('fullText')
    expect(references.get(library, input.id)).toEqual(created)
    expect(references.query(library)).toEqual([])
    expect(references.query({ ...library, status: 'candidate' })).toEqual([created])
    expect(() => references.create(reference({ title: '试图修改旧资料' }))).toThrow()
    expect(references.get(library, input.id)).toEqual(created)
    expect(new AuthorReferenceRepository(database).get(library, input.id)).toEqual(created)
  })

  it('requires an exact author and book for reads, matches, and deletion', () => {
    references.create(reference({ ...bookA, id: 'a-only', status: 'active' }))
    references.create(reference({ ...bookB, id: 'b-only', status: 'active' }))
    references.create(reference({ ...otherAuthor, id: 'other-only', status: 'active' }))
    references.create(reference({ id: 'library-only', status: 'active' }))
    expect(references.query({ ...bookA, query: '渡口' }).map(item => item.id)).toEqual(['a-only'])
    expect(references.query(bookB).map(item => item.id)).toEqual(['b-only'])
    expect(references.query(library).map(item => item.id)).toEqual(['library-only'])
    expect(references.query(otherAuthor).map(item => item.id)).toEqual(['other-only'])
    expect(references.get(bookB, 'a-only')).toBeNull()
    expect(references.remove(otherAuthor, 'a-only')).toBe(false)
    expect(references.remove(library, 'a-only')).toBe(false)
    expect(references.remove(bookA, 'a-only')).toBe(true)
    expect(references.remove(bookA, 'a-only')).toBe(false)
    expect(references.query(bookA)).toEqual([])
  })

  it('changes the note without changing the source, and rejects stale or cross-scope edits', () => {
    const before = references.create(reference({ ...bookA, status: 'active' }))
    const change = { id: before.id, expectedTitle: before.title, expectedAbstract: before.abstract,
      title: '修订后的标题', abstract: '修订后的观察。' }
    expect(() => references.edit(bookB, change)).toThrow('AUTHOR_REFERENCE_EDIT_CONFLICT')
    const updated = references.edit(bookA, change)
    expect(updated).toEqual({ ...before, title: change.title, abstract: change.abstract })
    expect(() => references.edit(bookA, { ...change, abstract: '另一条更新。' })).toThrow('AUTHOR_REFERENCE_EDIT_CONFLICT')
    expect(references.get(bookA, before.id)).toEqual(updated)
  })

  it('filters by kind and literal query and respects result limits', () => {
    references.create(reference({ id: 'common', kind: 'style', title: '常见叫法', status: 'active' }))
    references.create(reference({ id: 'exact', kind: 'fiction', title: '词表有 % 字样', status: 'active' }))
    references.create(reference({ id: 'candidate', kind: 'fiction', title: '候选有 % 字样' }))
    expect(references.query({ ...library, kind: 'fiction', query: '%' }).map(item => item.id)).toEqual(['exact'])
    expect(references.query({ ...library, kind: 'style', query: '%' })).toEqual([])
    expect(references.query({ ...library, status: 'candidate', query: '%' }).map(item => item.id)).toEqual(['candidate'])
    expect(references.query({ ...library, limit: 1 })).toHaveLength(1)
  })

  it('rejects missing book scope and malformed or unbounded reference metadata', () => {
    expect(() => references.query({ authorId: library.authorId } as AuthorReferenceScope)).toThrow('AUTHOR_REFERENCE_INVALID_ID')
    expect(() => references.create(reference({ abstract: 'x'.repeat(421) }))).toThrow('AUTHOR_REFERENCE_INVALID_ABSTRACT')
    expect(() => references.create(reference({ locator: '  ' }))).toThrow('AUTHOR_REFERENCE_INVALID_LOCATOR')
    expect(() => references.create(reference({ coverage: '读取\u0000覆盖' }))).toThrow('AUTHOR_REFERENCE_INVALID_COVERAGE')
    expect(() => references.query({ ...library, limit: 500 })).toThrow('AUTHOR_REFERENCE_INVALID_LIMIT')
    expect(references.query({ ...library, status: 'candidate' })).toEqual([])
  })

  it('imports successful receipt evidence with coverage and reader version, idempotently', () => {
    const receipt = {
      version: 1,
      createdAt: '2026-11-21T08:00:00.000Z',
      sources: [
        {
          kind: 'bilibili', source: 'https://www.bilibili.com/video/BV1234567890', status: 'partial' as const,
          coverage: { read: ['公开标题', '公开简介'], unread: ['音视频内容（未播放、未观看）', 'B站字幕与弹幕（未请求、未获取）'] },
          evidence: [
            { locator: 'title', text: '渡口夜航记录' },
            { locator: 'description', text: '简介提到夜航登记流程。' },
          ],
          gaps: ['未取得字幕。'],
        },
        {
          kind: 'web', source: 'https://example.test/unreadable', status: 'failed' as const,
          coverage: { read: [], unread: ['页面正文'] }, evidence: [], gaps: ['页面无法读取。'],
        },
      ],
    }

    const firstImport = references.importReadingReceipt(library, receipt)
    const retriedImport = references.importReadingReceipt(library, receipt)
    expect(firstImport).toHaveLength(2)
    expect(retriedImport).toEqual(firstImport)
    expect(references.query(library).map(item => item.id).sort()).toEqual(firstImport.map(item => item.id).sort())
    const description = firstImport.find(item => item.locator.endsWith('#description'))!
    expect(description).toMatchObject({
      title: '资料摘录 · 渡口夜航记录',
      abstract: '简介提到夜航登记流程。',
      source: 'https://www.bilibili.com/video/BV1234567890',
      locator: 'https://www.bilibili.com/video/BV1234567890#description',
      certainty: 'reported',
      readerVersion: 'moshu-reading-receipt/1',
      createdAt: Date.parse(receipt.createdAt),
    })
    expect(description.coverage).toContain('未播放、未观看')
    expect(description.coverage).toContain('未取得字幕')
    expect(references.query(library)).toHaveLength(2)
  })

  it('imports only selected Bilibili subtitle cues as pending, traceable references', () => {
    const result = {
      status: 'partial' as const,
      bvid: 'BV1GJ411x7h7',
      part: 2,
      cid: 42,
      language: 'zh-CN',
      kind: 'manual' as const,
      code: 'bili_subtitle_bounded',
      cues: [
        { startMs: 1125, endMs: 2000, text: '先登记同行人的姓名。' },
        { startMs: 2030, endMs: 3100, text: '晚班船会核对最后一张票。' },
      ],
    }

    const first = references.importBilibiliSubtitleCues(library, result, [1])
    const retried = references.importBilibiliSubtitleCues(library, result, [1])
    expect(first).toEqual(retried)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({
      kind: 'reality',
      title: 'B 站字幕 · BV1GJ411x7h7 P2 · 2030ms',
      abstract: '晚班船会核对最后一张票。',
      source: 'https://www.bilibili.com/video/BV1GJ411x7h7/?p=2',
      coverage: 'B 站字幕；部分覆盖；读取 2 条；画面和音频未读取；状态 bili_subtitle_bounded',
      locator: 'P2 · zh-CN · manual · 2030-3100ms · CID 42',
      certainty: 'reported',
      readerVersion: 'moshu-bilibili-subtitles/1',
      status: 'candidate',
    })
    expect(references.query(library)).toEqual([])
    expect(references.query({ ...library, status: 'candidate' })).toEqual(first)
    expect(() => references.importBilibiliSubtitleCues(library, result, [0, 1, 2]))
      .toThrow('AUTHOR_REFERENCE_INVALID_BILIBILI_CUES')
    expect(() => references.importBilibiliSubtitleCues(library, result, [0, 0]))
      .toThrow('AUTHOR_REFERENCE_INVALID_BILIBILI_CUES')
  })

  it('adds the receipt-version column to an older reference table', () => {
    database.exec(`
      DROP TABLE author_references;
      CREATE TABLE author_references (
        id TEXT PRIMARY KEY NOT NULL, authorId TEXT NOT NULL, bookId TEXT,
        kind TEXT NOT NULL, title TEXT NOT NULL, abstract TEXT NOT NULL, source TEXT NOT NULL,
        coverage TEXT NOT NULL, locator TEXT NOT NULL, certainty TEXT NOT NULL,
        status TEXT NOT NULL, createdAt INTEGER NOT NULL
      );
    `)

    const migrated = new AuthorReferenceRepository(database)
    expect(migrated.create(reference({ id: 'legacy-schema' })).readerVersion).toBe('manual/1')
    expect(new AuthorReferenceRepository(database).get(library, 'legacy-schema')?.readerVersion).toBe('manual/1')
  })
})
