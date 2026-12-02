import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ExperienceNote, SourceUse } from '../../src/shared/author-experience'
import { AuthorGrowthRepository } from '../repositories/author-growth-repository'
import { AuthorExperienceRepository } from '../repositories/author-experience-repository'
import { AuthorMemoryRepository, readStyleEvidence } from '../repositories/author-memory-repository'
import { AuthorExperienceGrowthService, pruneExperienceGrowth } from '../services/author-experience-growth'

const author = { authorId: 'local-author', bookId: null }
const timeZone = 'Asia/Shanghai'
const at = Date.parse('2026-11-25T02:30:00Z')
const experience = { situation: '有人接手旧岗位', choice: '负责人留出机会', consequence: '新人发现自己的疏漏', tags: ['自行纠错'] }

describe('reading-driven author growth', () => {
  let db: Database.Database
  let reading: AuthorExperienceRepository
  let growth: AuthorGrowthRepository
  let memories: AuthorMemoryRepository
  let service: AuthorExperienceGrowthService

  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    reading = new AuthorExperienceRepository(db)
    growth = new AuthorGrowthRepository(db, author.authorId)
    memories = new AuthorMemoryRepository(db)
    service = new AuthorExperienceGrowthService(db, author.authorId, reading, growth, memories)
  })
  afterEach(() => db.close())

  function source(name: string, usage: SourceUse) {
    return reading.enroll({ title: name + '.txt', sha256: name, units: [1, 2].map(offset => ({
      ordinal: offset, chapterOrdinal: offset, title: '章' + offset, start: 0, end: 10, startLine: 4, endLine: 5, hash: name + offset,
    })) }, { token: '', startOrdinal: 1, endOrdinal: 2, usage })
  }

  function step(sourceId: string, notes: ExperienceNote[]) {
    const { nextOrdinal, revision } = reading.source(sourceId)
    const input = { sourceId, requestId: sourceId + '-' + revision, expectedRevision: revision }
    reading.reserve(input)
    reading.complete(input, nextOrdinal, notes)
    return service.afterReading(sourceId, notes, timeZone, at)
  }

  function note(sourceId: string, id: string): ExperienceNote {
    return { id, sourceId, revision: 1, ordinal: 1, notice: '看见有人旋过登记簿', question: '为什么没有直接指出漏项？',
      reaction: '猜测登记人没有看清楚', start: 0, end: 5, startLine: 4, endLine: 4, experience }
  }

  function resolve(first: ExperienceNote): ExperienceNote {
    return { ...first, revision: 2, resolution: '后来发现这个动作给新人留下了自己纠错的机会',
      resolvedAt: { ordinal: 2, start: 6, end: 10, chapterTitle: '后一章' } }
  }

  it('sends a bounded mail after a newly resolved reading question and retains source-linked diary even for private sources', () => {
    growth.settings({ ...growth.profile(), mailEnabled: true })
    const first = note(source('炉边', 'private'), 'first')
    expect(step(first.sourceId, [first])).toBeUndefined()
    const changed = resolve(first)
    const id = step(first.sourceId, [changed])
    expect(id).toMatch(/^[a-f0-9]{64}$/)
    expect(service.afterReading(first.sourceId, [changed], timeZone, at)).toBeUndefined()
    const second = note(source('门房', 'private'), 'second')
    step(second.sourceId, [second])
    step(second.sourceId, [resolve(second)])
    expect(growth.state().inbox).toEqual([expect.objectContaining({ id, experienceEvidence: [
      { noteId: first.id, sourceId: first.sourceId, revision: 2, locator: expect.stringContaining('L4–4') },
    ] })])
    expect(growth.state().diary[0].entries).toHaveLength(2)
    expect(memories.list(author)).toEqual([])
    service.removeSource(first.sourceId)
    expect(growth.state().inbox).toEqual([])
    expect(growth.unreadCount()).toBe(0)
    expect(growth.state().diary[0].entries).toHaveLength(1)
    expect(growth.record({ topic: '当日其他见闻', text: '无重复通知', referenceIds: ['ref'] }, timeZone, at)).toBeUndefined()
  })

  it('shares an explicitly useful first-person craft observation only through the existing mail permission', () => {
    growth.settings({ ...growth.profile(), mailEnabled: true, proactiveDailyLimit: 2 })
    const sourceId = source('今晚的临时交接', 'private')
    const crafted: ExperienceNote = {
      id: 'craft-note', sourceId, revision: 1, ordinal: 1, notice: '我喜欢她把登记簿推回去。',
      start: 0, end: 8, startLine: 4, endLine: 4, share: '我喜欢那个动作让新人自己找空格。',
      evidence: { ordinal: 1, chapterTitle: '临时交班', start: 0, end: 8, startLine: 4, endLine: 4, quote: '推回登记簿。' },
      craft: { favorite: '她把登记簿推回来。', why: '我喜欢她留出自己发现的机会。', technique: '让物件的移动交出行动空间。',
        boundary: '紧急时先说出风险。', imitation: '老顾问停住清单，留出两行。阿绫伏身核对。', outcome: '最后一句更具体。' },
      learning: { kind: 'observation', code: 'verified_observation' },
    }
    const messageId = service.afterReading(sourceId, [crafted], timeZone, at)
    expect(messageId).toMatch(/^[a-f0-9]{64}$/)
    expect(growth.state().inbox).toMatchObject([{ id: messageId, topic: '读到一段喜欢的写法',
      text: '我喜欢那个动作让新人自己找空格。',
      experienceEvidence: [{ sourceId, noteId: 'craft-note', revision: 1 }],
    }])
    expect(service.afterReading(sourceId, [crafted], timeZone, at)).toBeUndefined()
    expect(growth.state().inbox).toHaveLength(1)
  })

  it('requires corroboration across writing-enabled sources and leaves the proposal out of effective memory until approval', () => {
    const first = note(source('炉边', 'writing'), 'first')
    step(first.sourceId, [first, note(first.sourceId, 'same-book')])
    const restricted = note(source('私人', 'private'), 'restricted')
    step(restricted.sourceId, [restricted])
    const counterexample = { ...note(source('反例', 'writing'), 'counterexample'), reaction: '这个安排太生硬。' }
    step(counterexample.sourceId, [counterexample])
    expect(memories.list(author)).toEqual([])
    const second = note(source('门房', 'writing'), 'second')
    step(second.sourceId, [second])
    const [candidate] = memories.list(author)
    expect(candidate).toMatchObject({ status: 'candidate', kind: 'preference', sourceLabel: '跨书阅历候选' })
    const evidence = JSON.parse(candidate.styleJson!).experienceEvidence
    expect(evidence.map((item: { sourceId: string }) => item.sourceId)).toEqual([second.sourceId, first.sourceId])
    expect(readStyleEvidence(candidate.styleJson)?.evidence).toHaveLength(2)
    expect(memories.search(author, '关键动作')).toEqual([])
    service.afterReading(second.sourceId, [second], timeZone, at)
    expect(memories.list(author)).toHaveLength(1)
    memories.mutate(author, { id: candidate.id, expectedRevision: candidate.revision, action: 'approve' })
    expect(memories.search(author, '关键动作')).toHaveLength(1)
    reading.setUsage({ sourceId: first.sourceId, expectedRevision: reading.source(first.sourceId).revision, usage: 'trial' })
    service.revokeSource(first.sourceId)
    expect(memories.get(author, candidate.id)).toMatchObject({ status: 'disabled' })
    expect(memories.get(author, candidate.id)?.styleJson).toBeTruthy()
    expect(memories.historyPage(author, { id: candidate.id }).items.some(item => item.snapshot !== null)).toBe(true)
  })

  it('only promotes explicitly nominated user feedback into a pending proposal', () => {
    const first = note(source('炉边', 'writing'), 'first')
    step(first.sourceId, [first])
    reading.feedback({ id: first.id, expectedRevision: 1, requestId: 'feedback', text: '喜欢人物给对方留出自己开口的机会。' })
    expect(service.afterFeedback(first.id)).toBeUndefined()
    const candidate = service.afterFeedback(first.id, true)!
    expect(candidate).toMatchObject({ status: 'candidate', sourceLabel: '用户阅历反馈', text: '喜欢人物给对方留出自己开口的机会。' })
    expect(service.afterFeedback(first.id, true)?.id).toBe(candidate.id)
  })

  it('removes source-linked copies when staged backup restrictions have already been replayed', () => {
    growth.settings({ ...growth.profile(), mailEnabled: true })
    const first = note(source('炉边', 'writing'), 'first')
    step(first.sourceId, [first])
    step(first.sourceId, [resolve(first)])
    reading.feedback({ id: first.id, expectedRevision: 2, requestId: 'feedback', text: '喜欢由新人自己察觉。' })
    const candidate = service.afterFeedback(first.id, true)!
    reading.remove({ sourceId: first.sourceId, expectedRevision: reading.source(first.sourceId).revision })
    pruneExperienceGrowth(db)
    expect(memories.get(author, candidate.id)?.status).toBe('deleted')
    expect(growth.state().inbox).toEqual([])
    expect(growth.state().diary).toEqual([])
  })
})
