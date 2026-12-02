import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthorGrowthRepository } from '../repositories/author-growth-repository'
import { AuthorJobRepository } from '../repositories/author-job-repository'
import { AuthorMemoryRepository, readStyleEvidence } from '../repositories/author-memory-repository'
import { AuthorLessonFeedbackService } from '../services/author-lesson-feedback'
import { parseStyleCards } from '../services/style-learning-evidence'
import { AUTHOR_LESSONS } from '../../src/shared/author-lessons'

function card(quote: string) {
  return {
    title: '对白交接', technique: '让人物先确认手头负责的事。', useWhen: '多人交接任务时。',
    counterexample: '安全复诵时沿用统一的术语。', expectedEffect: '读者能认出角色此刻关心的事。', sceneTags: ['交接'],
    evidence: [{ sampleId: 's1', quote, relation: 'supports', observation: '用户希望先说清楚结果。' }],
    examplePairs: [{ context: '旧车站交班', good: '今天最后一班走了。', bad: '运行状态已发生转变。', why: '常用词更容易理解。' }],
  }
}

describe('人格成长与文风学习', () => {
  let db: Database.Database
  beforeEach(() => { db = new Database(':memory:'); db.pragma('foreign_keys = ON') })
  afterEach(() => db.close())

  it('从实际匹配的证据推导 UTF-16 位置，不保留原文并拒绝虚构定位', () => {
    const quote = '她最后把钥匙交给了看门人。'
    const text = '🌊一段开头\n' + quote + '\n隔天才等到回信。'
    const source = { kind: 'txt' as const, title: '素材', sha256: 'doc', sizeBytes: 100, encoding: 'utf-8' as const,
      excerpts: [{ start: 200, end: 200 + text.length, startLine: 40, endLine: 42, text }] }
    const [parsed] = parseStyleCards(JSON.stringify([card(quote)]), source)
    expect(parsed.style.evidence[0].locator).toContain(`L41-41 [${200 + text.indexOf(quote)},${200 + text.indexOf(quote) + quote.length})`)
    expect(JSON.stringify(parsed)).not.toContain(quote)
    expect(parsed.style.verification).toBe('single')
    expect(() => parseStyleCards(JSON.stringify([card('这段文字没有出现在选段里。')]), source)).toThrow('AUTHOR_STYLE_INVALID_OUTPUT')
  })

  it('课次反馈先保留，重试能提炼一次，并保留选段及删除擦除', async () => {
    const jobs = new AuthorJobRepository(db)
    jobs.start({ id: 'lesson-attempt', requestId: 'learn-request', authorId: 'local-author', conversationId: 'lesson-chat',
      modelId: 'stub', input: '练习', intent: 'lesson', lessonId: AUTHOR_LESSONS[0].id, lessonStage: 'learn' })
    jobs.transition('lesson-attempt', 'queued', 'running')
    jobs.transition('lesson-attempt', 'running', 'completed', { type: 'assistant', data: '🌊交班\r\n下一班来了。' })
    const memories = new AuthorMemoryRepository(db)
    const service = new AuthorLessonFeedbackService(db, jobs, memories, 'local-author')
    const attempt = service.attempt('lesson-attempt')
    const feedback = '直接说结果'
    const input = { requestId: 'feedback', attemptId: 'lesson-attempt', responseHash: attempt.responseHash,
      feedback, selection: { start: 5, end: attempt.answer.length } }
    const signal = new AbortController().signal
    const model = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(JSON.stringify([card(feedback)]))
    await expect(service.submit(input, signal, model)).rejects.toThrow('offline')
    expect(service.attempt(input.attemptId).feedback[0].candidateId).toBeNull()
    const result = await service.submit(input, signal, model)
    const repeated = await service.submit({ ...input, requestId: 'duplicate' }, signal, model)
    expect(repeated).toEqual(result)
    expect(model).toHaveBeenCalledTimes(2)
    const scope = { authorId: 'local-author', bookId: null }
    const candidate = memories.get(scope, result.candidateId!)!
    expect(candidate.status).toBe('candidate')
    expect(candidate.sourceRef).toContain('lesson-attempt [5,11)')
    expect(readStyleEvidence(candidate.styleJson)?.examplePairs).toHaveLength(1)
    memories.mutate(scope, { id: candidate.id, expectedRevision: candidate.revision, action: 'approve', patch: { title: '直说交接' } })
    expect(memories.search(scope, '交接')[0].title).toBe('直说交接')
    memories.mutate(scope, { id: candidate.id, expectedRevision: 2, action: 'delete' })
    expect(memories.get(scope, candidate.id)?.styleJson).toBeNull()
    expect(memories.historyPage(scope, { id: candidate.id }).items.every(item => item.snapshot === null)).toBe(true)
  })

  it('主动收藏回执只在允许时产生未读来信，按来源去重并保留日记', () => {
    const repository = new AuthorGrowthRepository(db, 'local-author')
    const profile = repository.profile()
    expect(profile.mailEnabled).toBe(false)
    repository.settings({ ...profile, mailEnabled: true })
    expect(() => repository.settings(profile)).toThrow('AUTHOR_GROWTH_REVISION_CONFLICT')
    const at = Date.parse('2026-11-23T15:30:00Z')
    repository.record({ topic: '职业对白', text: '有实际阅读记录。', referenceIds: ['ref-1'] }, 'Asia/Shanghai', at, ['source-1'])
    repository.record({ topic: '职业对白', text: '改了提炼文字。', referenceIds: ['new-summary'] }, 'Asia/Shanghai', at, ['source-1'])
    repository.record({ topic: '风格', text: '第二次阅读。', referenceIds: ['ref-2'] }, 'Asia/Shanghai', at, ['source-2'])
    const state = repository.state()
    expect(state.diary[0]).toMatchObject({ day: '2026-11-23', entries: expect.any(Array) })
    expect(state.diary[0].entries).toHaveLength(2)
    expect(state.inbox).toHaveLength(1)
    expect(state.inbox[0].readAt).toBeNull()
    repository.markRead(state.inbox[0].id)
    expect(repository.state().inbox[0].readAt).toBeTypeOf('number')
  })

  it('开口后跨午夜保持安静，重复学习不占用第二个发信名额', () => {
    const growth = new AuthorGrowthRepository(db, 'local-author')
    growth.settings({ ...growth.profile(), mailEnabled: true, proactiveDailyLimit: 2, proactiveQuietHours: 6 })
    const send = (id: string, utc: string) => growth.record({ topic: id, text: id, referenceIds: [id] },
      'Asia/Shanghai', Date.parse('2026-11-' + utc + ':00Z'))
    expect(send('晚间分享', '25T15:59')).toBeTruthy()
    expect(send('午夜阅读', '25T16:01')).toBeUndefined()
    expect(send('晚间分享', '26T00:00')).toBeUndefined()
    expect(send('上午分享', '26T00:00')).toBeTruthy()
    expect(send('下午分享', '26T06:00')).toBeTruthy()
    expect(send('晚间阅读', '26T12:00')).toBeUndefined()
  })
})
