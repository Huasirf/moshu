import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AuthorConversationRepository, authorConversationDay } from '../repositories/author-conversation-repository'
import { AuthorGrowthRepository } from '../repositories/author-growth-repository'
import { AuthorShelfRepository } from '../repositories/author-shelf-repository'
import { AuthorConversationProposals } from '../services/author-conversation-proposals'

const at = Date.parse('2026-11-25T10:00:00+08:00')
const day = '2026-11-25'
const dayMs = 86_400_000
const directLink = 'https://www.bilibili.com/video/BV1Pr4y1P7Mg/'

describe('persona main conversation and resource grants', () => {
  let db: Database.Database
  let conversation: AuthorConversationRepository
  beforeEach(() => {
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    conversation = new AuthorConversationRepository(db, 'local-author')
  })
  afterEach(() => db.close())

  const learningLetter = (key: string, when = at) =>
    ({ kind: 'observation' as const, text: '读过之后改了判断。', topic: '进场顺序', key, at: when })
  const mediaRequest = (key: string, when = at) => ({
    kind: 'request' as const, text: '这一次希望多搜或多读一段公开视频。', activityId: 'search-run-1', key, at: when,
    request: { purposeKey: '职场换班', items: [
      { resource: 'search' as const, quantity: 2 },
      { resource: 'video' as const, quantity: 1, target: directLink },
    ] },
  })

  it('persists observation IDs, read state, chronological cursors and the stable main thread', () => {
    const first = conversation.append(learningLetter('growth-1'))!
    expect(conversation.append(learningLetter('growth-1'))?.id).toBe(first.id)
    expect(conversation.append(learningLetter('growth-2'))).toBeNull()
    const next = conversation.append({ ...learningLetter('growth-2', at + dayMs), replyToEventId: first.id })!
    expect(conversation.get(next.id, at + dayMs)).toMatchObject({ replyToEventId: first.id, sender: 'author' })
    expect(conversation.markRead(first.id, at + dayMs).readAt).toBe(at + dayMs)
    const restarted = new AuthorConversationRepository(db, 'local-author')
    expect(restarted.threadId).toBe(conversation.threadId)
    const page = restarted.page({ limit: 1 }, at + dayMs)
    expect(page).toMatchObject({ events: [expect.objectContaining({ id: next.id })], unread: 1, nextBeforeSequence: next.sequence })
    expect(restarted.page({ limit: 1, beforeSequence: page.nextBeforeSequence! }, at + dayMs)).toMatchObject({
      events: [expect.objectContaining({ id: first.id })], nextBeforeSequence: null,
    })
    expect(new AuthorConversationRepository(db, 'other-author').get(first.id, at)).toBeNull()
  })

  it('delivers one message per activity and shares the quiet period and daily budget with growth mail', () => {
    const growth = new AuthorGrowthRepository(db, 'local-author')
    growth.settings({ ...growth.profile(), mailEnabled: true, proactiveDailyLimit: 2, proactiveQuietHours: 1 })
    const zone = 'Asia/Shanghai'
    const policy = { enabled: true, dailyLimit: 2, quietHours: 1 }
    const message = (id: string, when: number) => ({
      activityId: id, text: '我刚读到一处有意思的交接安排。', evidence: [{ referenceId: 'public-reference' }],
      timeZone: zone, at: when,
    })
    const writeGrowth = (id: string, when: number) => growth.record({
      topic: '交接', text: '想和你聊聊这段。', referenceIds: [id],
    }, zone, when)
    const elapsed = 3_600_000
    expect(writeGrowth('read-before', at)).toBeTruthy()
    expect(conversation.appendProactive(message('too-soon', at + 1), policy)).toBeNull()
    const delivered = conversation.appendProactive(message('network-run', at + elapsed), policy)!
    expect(delivered).toMatchObject({ kind: 'observation', activityId: 'network-run', readAt: null })
    expect(conversation.appendProactive(message('network-run', at + elapsed), policy)).toBeNull()
    expect(writeGrowth('read-same-day', at + elapsed * 2)).toBeUndefined()
    expect(conversation.appendProactive(message('network-same-day', at + elapsed * 2), policy)).toBeNull()
    const serverRestart = new AuthorConversationRepository(db, 'local-author')
    expect(serverRestart.page().events.filter(event => event.activityId === 'network-run')).toHaveLength(1)
    const tomorrow = at + dayMs
    expect(conversation.appendProactive(message('new-day', tomorrow), policy)?.id).toBeTruthy()
    expect(writeGrowth('read-next-day', tomorrow + 1)).toBeUndefined()
    expect(conversation.appendProactive(message('disabled', tomorrow + elapsed), { ...policy, enabled: false })).toBeNull()
  })

  it('never increases quota by reading and only grants the selected item once', () => {
    const event = conversation.append(mediaRequest('request-1'))!
    expect(conversation.markRead(event.id, at + 1).request?.status).toBe('pending')
    expect(conversation.consumeExtra('search', day, undefined, 'research:one', at + 1)).toBe(false)
    const approve = { id: event.id, expectedRevision: 1, decision: 'grant' as const, itemIds: ['item-2'] }
    expect(conversation.resolve(approve, { at: at + 2 }).request).toMatchObject({
      status: 'granted', revision: 2, items: [
        { id: 'item-1', decision: 'declined', remaining: 0 },
        { id: 'item-2', decision: 'granted', remaining: 1 },
      ],
    })
    const secondWindow = new AuthorConversationRepository(db, 'local-author')
    expect(secondWindow.resolve(approve, { at: at + 3 }).request?.revision).toBe(2)
    expect(() => secondWindow.resolve({ ...approve, itemIds: ['item-1'] }, { at: at + 4 })).toThrow('REVISION_CONFLICT')
    expect(secondWindow.consumeExtra('search', day, undefined, 'research:one', at + 4)).toBe(false)
    expect(secondWindow.consumeExtra('video', day, 'a different video', 'research:one', at + 4)).toBe(false)
    expect(secondWindow.consumeExtra('video', day, directLink, 'research:one', at + 4)).toBe(true)
    expect(conversation.consumeExtra('video', day, directLink, 'research:one', at + 5)).toBe(false)
    expect(conversation.consumeExtra('video', day, directLink, 'research:two', at + 6)).toBe(false)
    expect(conversation.resolve(approve, { at: at + 6 }).request?.items[1].remaining).toBe(0)
  })

  it('reserves quota with the surrounding transaction and honors expiry and withdrawal', () => {
    const event = conversation.append(mediaRequest('request-1'))!
    conversation.resolve({ id: event.id, expectedRevision: 1, decision: 'grant' }, { at: at + 1 })
    expect(() => db.transaction(() => {
      expect(conversation.consumeExtra('search', day, undefined, 'first-step', at + 2)).toBe(true)
      throw new Error('rollback the caller quota')
    }).immediate()).toThrow('rollback')
    expect(conversation.consumeExtra('search', day, undefined, 'first-step', at + 3)).toBe(true)
    expect(conversation.availableExtra('search', day, undefined, at + 3)).toBe(1)
    expect(conversation.availableExtra('search', day, undefined, at + dayMs)).toBe(0)
    expect(conversation.get(event.id, at + dayMs)?.request?.status).toBe('expired')
    const withdrawn = conversation.resolve({ id: event.id, expectedRevision: 2, decision: 'withdraw' }, { at: at + 4 })
    expect(withdrawn.request?.status).toBe('withdrawn')
    expect(conversation.consumeExtra('search', day, undefined, 'second-step', at + 5)).toBe(false)
    expect(conversation.consumeExtra('search', day, undefined, 'first-step', at + 5)).toBe(false)
    expect(db.prepare('SELECT count(*) FROM author_resource_usage').pluck().get()).toBe(1)
  })

  it('coalesces a pending request, cools down denied topics and retains a separate observation slot', () => {
    const event = conversation.append({ ...mediaRequest('request-1'), evidence: [{ referenceId: 'r1' }] })!
    const moreEvidence = conversation.append({ ...mediaRequest('request-2'), evidence: [{ referenceId: 'r2' }] })!
    expect(moreEvidence.id).toBe(event.id)
    expect(moreEvidence.evidence).toEqual([expect.objectContaining({ referenceId: 'r1' }), expect.objectContaining({ referenceId: 'r2' })])
    expect(conversation.append(learningLetter('growth-1'))).toBeTruthy()
    conversation.resolve({ id: event.id, expectedRevision: 1, decision: 'decline' }, { at: at + 1 })
    expect(conversation.append(mediaRequest('request-next-day', at + dayMs))).toBeNull()
    const later = conversation.append(mediaRequest('request-next-week', at + dayMs * 8))!
    conversation.resolve({ id: later.id, expectedRevision: 1, decision: 'decline', neverAskAgain: true }, { at: at + dayMs * 8 + 1 })
    expect(conversation.append(mediaRequest('request-next-month', at + dayMs * 40))).toBeNull()
  })

  it('requires a server-supplied library source after a user chooses a book', () => {
    const event = conversation.append({ kind: 'request', key: 'request-book', text: '我想读一本用户提供的生活小说。', at,
      request: { purposeKey: '生活小说', items: [{ resource: 'book', target: '夜班故事' }] } })!
    const approve = { id: event.id, expectedRevision: 1, decision: 'grant' as const }
    expect(conversation.get(event.id, at + dayMs)?.request?.status).toBe('pending')
    expect(() => conversation.resolve(approve, { at: at + dayMs })).toThrow('BOOK_BINDING_REQUIRED')
    expect(conversation.resolve(approve, { bookBindings: { 'item-1': 'enrolled-book-id' }, at: at + dayMs }).request).toMatchObject({
      status: 'granted', items: [{ decision: 'granted', sourceId: 'enrolled-book-id', remaining: 0 }],
    })
    expect(conversation.get(event.id, at + 8 * dayMs)?.request?.status).toBe('granted')
    expect(conversation.redactEvidence({ sourceId: 'enrolled-book-id' }, at + 9 * dayMs)).toBe(1)
    expect(conversation.get(event.id, at + 9 * dayMs)).toMatchObject({ removed: true, text: '', request: { status: 'withdrawn', items: [] } })
    expect(() => conversation.append({ kind: 'request', key: 'unsafe-book', text: '任意文件', at: at + dayMs,
      request: { purposeKey: '无关书', items: [{ resource: 'book', target: 'C:/Users/private.txt' }] } })).toThrow('INVALID_REQUEST')
    expect(() => conversation.append({ kind: 'request', key: 'unsafe-video', text: '随便看', at: at + dayMs,
      request: { purposeKey: '陌生站点', items: [{ resource: 'video', target: 'https://example.net/video.mp4' }] } })).toThrow('INVALID_REQUEST')
  })

  it('migrates old mail without creating another unread copy and strips removed-source content', () => {
    const growth = new AuthorGrowthRepository(db, 'local-author')
    growth.settings({ ...growth.profile(), mailEnabled: true })
    const letter = growth.record({ topic: '第三次交接', text: '我又发现了一处例证。', referenceIds: ['r1'] }, 'Asia/Shanghai', at)!
    expect(conversation.importLegacy()).toBe(1)
    expect(conversation.importLegacy()).toBe(0)
    expect(conversation.get(letter, at)).toMatchObject({ id: letter, readAt: null, evidence: [{ referenceId: 'r1' }] })
    expect(conversation.markRead(letter, at + 1).readAt).toBe(at + 1)
    expect(growth.state().inbox[0].readAt).toBe(at + 1)
    expect(conversation.append(learningLetter('new-mail'))).toBeNull()
    expect(conversation.redactEvidence({ referenceId: 'r1' }, at + 2)).toBe(1)
    expect(conversation.get(letter, at + 2)).toMatchObject({ removed: true, evidence: [], text: '' })
    expect(conversation.importLegacy()).toBe(0)
    expect(conversation.get(letter, at + 2)?.removed).toBe(true)
  })

  it('never restores pending or unused grants from an old backup', () => {
    const event = conversation.append(mediaRequest('request-1'))!
    conversation.resolve({ id: event.id, expectedRevision: 1, decision: 'grant' }, { at: at + 1 })
    expect(conversation.consumeExtra('search', day, undefined, 'consumed-before-backup', at + 2)).toBe(true)
    expect(conversation.interruptGrants()).toBe(1)
    expect(conversation.get(event.id, at + 3)?.request?.status).toBe('withdrawn')
    expect(conversation.consumeExtra('search', day, undefined, 'after-backup', at + 3)).toBe(false)
    expect(db.prepare('SELECT count(*) FROM author_resource_usage').pluck().get()).toBe(1)
    expect(authorConversationDay(at + 14 * 60 * 60_000, 'Asia/Shanghai')).toBe('2026-11-26')
  })

  it('expires temporary extras without undoing a granted source registration', () => {
    const input = mediaRequest('mixed')
    const event = conversation.append({ ...input, request: { ...input.request, items: [
      { resource: 'book', target: '故事集' }, ...input.request.items,
    ] } })!
    conversation.resolve({ id: event.id, expectedRevision: 1, decision: 'grant' },
      { at: at + 1, bookBindings: { 'item-1': 'story-collection' } })
    expect(conversation.get(event.id, at + dayMs)?.request).toMatchObject({
      status: 'granted', items: [{ sourceId: 'story-collection', remaining: 0 }, { remaining: 0 }, { remaining: 0 }],
    })
    expect(conversation.interruptGrants()).toBe(1)
    expect(conversation.get(event.id, at + 2)?.request).toMatchObject({
      status: 'granted', items: [{ sourceId: 'story-collection', remaining: 0 }, { remaining: 0 }, { remaining: 0 }],
    })
    expect(conversation.consumeExtra('search', day, undefined, 'after-restore', at + 2)).toBe(false)
  })

  it('pages oldest live tasks past newer letters and persists same-card reminders across reopening', () => {
    const question = conversation.append({ kind: 'question', key: 'old-question', text: '下次从哪里开始？', at })!
    const current = at + dayMs * 32
    for (let index = 1; index < 32; index++) conversation.append(learningLetter('letter-' + index, at + dayMs * index))
    const prior = conversation.page({ limit: 1, inbox: 'pending' }, current)
    expect(prior).toMatchObject({ pending: 1, events: [expect.objectContaining({ id: question.id })] })
    conversation.reminder({ action: 'later', eventId: question.id, delayMinutes: 15 }, current)
    expect(conversation.page({ inbox: 'pending' }, current).events).toEqual([])
    expect(conversation.page({ inbox: 'snoozed' }, current).events[0].id).toBe(question.id)
    const restarted = new AuthorConversationRepository(db, 'local-author')
    expect(restarted.dueReminder(current + 5 * 60_000)).toBeNull()
    expect(restarted.dueReminder(current + 15 * 60_000)).toMatchObject({ id: question.id, reminder: { reminderCount: 1 } })
    expect(restarted.dueReminder(current + 16 * 60_000)).toBeNull()
    expect(() => restarted.reminder({ action: 'remind', eventId: question.id }, current + 16 * 60_000)).toThrow('RATE_LIMIT')
    restarted.reminder({ action: 'dismiss', eventId: question.id }, current + 16 * 60_000)
    expect(restarted.dueReminder(current + dayMs)).toBeNull()
    restarted.reminder({ action: 'resume', eventId: question.id }, current + dayMs)
    expect(restarted.page({ inbox: 'pending' }, current + dayMs).pending).toBe(1)
    restarted.reply({ eventId: question.id, requestId: 'direct-reply', text: '先从港口写起。' }, current + dayMs)
    expect(restarted.page({ inbox: 'pending' }, current + dayMs).pending).toBe(0)
    expect(restarted.page({ inbox: 'question' }, current + dayMs).events[0]).toMatchObject({
      answered: true, replies: [{ text: '先从港口写起。' }],
    })
  })

  it('validates the approval before invoking the book binding and rolls back a failed binding', () => {
    const event = conversation.append({ kind: 'request', key: 'atomic-book', text: '请给我看书。', at,
      request: { purposeKey: '合成交接故事', items: [{ resource: 'book' }] } })!
    db.exec('CREATE TABLE bound_test(id TEXT PRIMARY KEY)')
    const approval = { id: event.id, expectedRevision: 1, decision: 'grant' as const, itemIds: ['item-1'] }
    const bindBook = () => {
      db.prepare('INSERT INTO bound_test VALUES (?)').run('once')
      return 'synthetic-source'
    }
    expect(() => conversation.resolve({ ...approval, expectedRevision: 0 }, { at, bindBook })).toThrow('INVALID_REQUEST')
    expect(() => conversation.resolve(approval, { at: at + dayMs * 8, bindBook })).toThrow('REQUEST_CLOSED')
    expect(() => conversation.resolve(approval, { at, bindBook: () => { bindBook(); throw new Error('path binding failed') } }))
      .toThrow('path binding failed')
    expect(db.prepare('SELECT count(*) FROM bound_test').pluck().get()).toBe(0)
    expect(conversation.resolve(approval, { at, bindBook }).request?.items[0].sourceId).toBe('synthetic-source')
    expect(conversation.resolve(approval, { at, bindBook }).request?.status).toBe('granted')
    expect(db.prepare('SELECT count(*) FROM bound_test').pluck().get()).toBe(1)
  })

  it('creates an actual standalone work after approval and counts granted budget only at use', async () => {
    const shelf = new AuthorShelfRepository(db, 'local-author')
    let modelCalls = 0
    const proposals = new AuthorConversationProposals({
      conversation: () => conversation, shelf: () => shelf, now: () => at, timeZone: () => 'Asia/Shanghai',
      generate: async () => { modelCalls++; return { text: '港口有一盏灯，照着未收起的纸船。', model: 'mock-model' } },
      notify: () => {},
    })
    const work = proposals.start({ requestId: 'work-request', kind: 'work', topic: '港口的纸船' })!
    const budget = proposals.start({ requestId: 'budget-request', kind: 'budget', topic: '港口夜班' })!
    expect(conversation.page({ inbox: 'pending' }, at).events.map(event => event.id)).toEqual([budget.id, work.id])
    expect(shelf.page({ kind: 'work' }).items).toEqual([])
    expect(modelCalls).toBe(0)
    expect(conversation.availableExtra('search', day, '港口夜班', at)).toBe(0)
    conversation.resolve({ id: budget.id, expectedRevision: 1, decision: 'grant' }, { at })
    expect(conversation.availableExtra('search', day, '另一个话题', at)).toBe(0)
    expect(conversation.availableExtra('search', day, '港口夜班', at)).toBe(1)
    expect(conversation.consumeExtra('search', day, '港口夜班', 'operation', at)).toBe(true)
    expect(conversation.consumeExtra('search', day, '港口夜班', 'operation', at)).toBe(false)
    expect(db.prepare('SELECT count(*) FROM author_resource_usage').pluck().get()).toBe(1)
    const approve = { id: work.id, expectedRevision: 1, itemId: 'item-1' }
    await proposals.approve(approve)
    await proposals.approve(approve)
    expect(modelCalls).toBe(1)
    const approved = proposals.approvedWork(work.id)!
    expect(approved).toMatchObject({ title: '港口的纸船', sample: '港口有一盏灯，照着未收起的纸船。', chapterCount: 1, status: 'approved' })
    expect(shelf.history(approved.workId).revisions).toHaveLength(1)
    conversation.interruptGrants()
    expect(proposals.approvedWork(work.id)).toEqual(approved)
  })
})
