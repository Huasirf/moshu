import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthorConversationRepository } from '../repositories/author-conversation-repository'
import { AuthorJobRepository } from '../repositories/author-job-repository'
import { AuthorRoomService } from '../services/author-room-service'
import type { AuthorVisit, AuthorVisitQuery } from '../../src/shared/author-life'

const databases: Database.Database[] = []
const authorId = 'test-author'
const privateText = '只在住所里的交接原文。'

function fixture() {
  const db = new Database(':memory:')
  databases.push(db)
  db.pragma('foreign_keys = ON')
  const conversation = new AuthorConversationRepository(db, authorId)
  let now = Date.parse('2026-11-26T16:12:00Z')
  const visits: AuthorVisit[] = []
  const generate = vi.fn(async (_system: string, _input: string, _signal: AbortSignal) => ({ text: '模型回复。', model: 'test-only' }))
  const options = {
    homeThread: () => conversation.threadId,
    timeZone: () => 'Asia/Shanghai',
    visits: (query: AuthorVisitQuery) => ({
      items: visits.filter(visit => visit.at < (query.before?.at ?? Infinity)).slice(0, query.limit),
      nextBefore: null,
    }),
    generate,
    now: () => now,
  }
  const service = new AuthorRoomService(db, authorId, options)
  const create = async (kind: 'private' | 'group', title: string, handoff?: string) => {
    const revision = service.state().revision
    await service.change({ action: 'create', kind, title, requestId: title.replace(/\s/g, '-'), revision, handoff })
    return service.state().activeRoomId
  }
  return { db, service, options, visits, create, generate, conversation, setNow: (value: number) => { now = value } }
}

afterEach(() => { databases.splice(0).forEach(db => db.close()) })

describe('residence, rooms and scope', () => {
  it('carries an explicit summary into one successful private response and preserves position across service restart', async () => {
    const { db, service, options, create, generate, conversation } = fixture()
    conversation.append({ kind: 'observation', key: 'home-share', text: privateText, at: options.now() })
    expect(service.page(service.state().homeId).messages[0].text).toBe(privateText)

    const roomId = await create('private', 'room-1', '请继续谈第三次交接。')
    expect(service.page(roomId).handoff?.fromRoomId).toBe(conversation.threadId)
    await service.change({ action: 'post', roomId, requestId: 'post-1', text: '我们继续。' })
    const [first] = service.page(roomId).messages
    const reply = { action: 'reply', roomId, messageId: first.id, requestId: 'reply-1' } as const
    generate.mockRejectedValueOnce(new Error('simulated failure'))
    await expect(service.change(reply)).rejects.toThrow('simulated failure')
    expect(service.page(roomId).handoff?.consumedAt).toBeNull()
    await service.change(reply)
    await service.change({ ...reply, requestId: 'retry-different-id' })
    expect(generate).toHaveBeenCalledTimes(2)
    expect(JSON.parse(generate.mock.calls[1][1]).handoff).toBe('请继续谈第三次交接。')
    expect(service.page(roomId).handoff?.consumedAt).toBe(options.now())
    service.close()

    const reopened = new AuthorRoomService(db, authorId, options)
    expect(reopened.state().activeRoomId).toBe(roomId)
    expect(reopened.page(roomId).messages).toHaveLength(2)
    await reopened.change({ action: 'post', roomId, requestId: 'post-2', text: '下一句。' })
    await reopened.change({ action: 'reply', roomId, messageId: reopened.page(roomId).messages[0].id, requestId: 'reply-2' })
    expect(JSON.parse(generate.mock.calls[2][1])).not.toHaveProperty('handoff')
    expect(generate.mock.calls[2][1]).not.toContain(privateText)
  })

  it('isolates same-name group members, bridge identities, model inputs, and outbound message lookup', async () => {
    const { service, create, generate, conversation } = fixture()
    conversation.append({ kind: 'observation', key: 'home-share', text: privateText })
    const privateRoomId = await create('private', 'private-1', privateText)
    await service.change({ action: 'post', roomId: privateRoomId, requestId: 'post', text: privateText })
    const privatePost = service.page(privateRoomId).messages[0]
    await service.change({ action: 'reply', roomId: privateRoomId, requestId: 'reply', messageId: privatePost.id })
    const privateReply = service.page(privateRoomId).messages[0]
    const startRevision = service.state().revision
    await expect(service.change({ action: 'create', kind: 'group', title: '群房', requestId: 'bad', revision: startRevision, handoff: privateText }))
      .rejects.toThrow('AUTHOR_ROOM_HANDOFF_SCOPE')
    const roomId = await create('group', 'group-1')
    const nextGroup = await create('group', 'group-2')
    await service.change({ action: 'member', roomId, requestId: 'one', name: '阿宁' })
    await service.change({ action: 'member', roomId, requestId: 'two', name: '阿宁' })
    const [one, two] = service.page(roomId).members
    expect(one.id).not.toBe(two.id)
    await expect(service.change({ action: 'post', roomId: nextGroup, requestId: 'wrong-room', actorId: one.id, text: '跨房。' }))
      .rejects.toThrow('AUTHOR_ROOM_MEMBER_NOT_FOUND')
    await service.change({ action: 'post', roomId, requestId: 'post', actorId: one.id, text: '这是转录的群友原话。' })
    const bridgePost = { connectorId: 'remote', senderId: 'one', senderName: '阿宁', text: '来自桥。', eventId: 'event' }
    service.postGroupFromBridge(roomId, bridgePost)
    service.postGroupFromBridge(roomId, bridgePost)
    const [bridged, memberPost] = service.page(roomId).messages
    expect(service.page(roomId).messages).toHaveLength(2)
    expect(memberPost).toMatchObject({ origin: 'relay', actorId: one.id, name: '阿宁' })
    expect(bridged).toMatchObject({ origin: 'bridge', name: '阿宁' })
    expect(bridged.actorId).not.toBe(one.id)
    expect(() => service.groupBridgeTarget(privateRoomId)).toThrow('AUTHOR_ROOM_GROUP_REQUIRED')
    expect(() => service.groupBridgeMessage(roomId, privateReply.id)).toThrow('AUTHOR_ROOM_BRIDGE_MESSAGE_SCOPE')
    expect(() => service.groupBridgeMessage(roomId, memberPost.id)).toThrow('AUTHOR_ROOM_BRIDGE_MESSAGE_SCOPE')
    await expect(service.change({ action: 'reply', roomId, requestId: 'wrong-source', messageId: privatePost.id }))
      .rejects.toThrow('AUTHOR_ROOM_QUOTE_NOT_FOUND')
    await service.change({ action: 'reply', roomId, requestId: 'reply', messageId: memberPost.id })
    expect(generate.mock.calls[1][1]).not.toContain(privateText)
    expect(generate.mock.calls[1][1]).not.toContain('handoff')
    const [groupReply] = service.groupBridgeMessages(roomId)
    expect(service.groupBridgeMessage(roomId, groupReply.id)).toEqual(groupReply)
    expect(service.groupBridgeMessages(nextGroup)).toEqual([])
    await service.change({ action: 'stance', roomId, requestId: 'view', messageId: bridged.id })
    expect(service.page(roomId).stances[0]).toMatchObject({ evidenceId: bridged.id, actorId: bridged.actorId, model: 'test-only' })
  })

  it('returns from an outing to the prior room and keeps the outing as readable history', async () => {
    const { service, create } = fixture()
    const roomId = await create('private', 'room-before-outing')
    const revision = service.state().revision
    const leave = { action: 'leave', requestId: 'outing', title: '去散步', revision } as const
    await service.change(leave)
    await service.change(leave)
    const away = service.state()
    expect(away.awayFromId).toBe(roomId)
    expect(away.rooms.find(room => room.id === away.activeRoomId)?.kind).toBe('outing')
    await expect(service.change({ action: 'select', revision: away.revision, roomId })).rejects.toThrow('AUTHOR_ROOM_AWAY')
    await service.change({ action: 'post', roomId: away.activeRoomId, requestId: 'outing-post', text: '拍了张灯塔照片。' })
    const quote = service.page(away.activeRoomId).messages[0]
    await expect(service.change({ action: 'keepsake', roomId: away.activeRoomId, messageId: quote.id }))
      .rejects.toThrow('AUTHOR_ROOM_KEEPSAKE_SCOPE')
    await service.change({ action: 'reply', roomId: away.activeRoomId, requestId: 'outing-reply', messageId: quote.id })
    const suggestion = service.page(away.activeRoomId).messages[0]
    await service.change({ action: 'keepsake', roomId: away.activeRoomId, messageId: suggestion.id })
    await service.change({ action: 'keepsake', roomId: away.activeRoomId, messageId: suggestion.id })
    expect(service.state().keepsakes).toHaveLength(0)
    const [pending] = service.page(away.activeRoomId).keepsakes
    expect(pending).toMatchObject({ status: 'pending', sourceId: suggestion.id })
    await service.change({ action: 'return', revision: away.revision })
    expect(service.state()).toMatchObject({ activeRoomId: roomId, awayFromId: null })
    expect(service.page(away.activeRoomId).messages[1].text).toBe('拍了张灯塔照片。')
    await service.change({ action: 'decide-keepsake', id: pending.id, accept: true })
    expect(service.state().keepsakes).toMatchObject([{ excerpt: suggestion.text, status: 'accepted' }])
    await expect(service.change({ action: 'decide-keepsake', id: pending.id, accept: false })).rejects.toThrow('AUTHOR_ROOM_STATE_CHANGED')
    await expect(service.change({ action: 'post', roomId: away.activeRoomId, requestId: 'late', text: '又进去了。' }))
      .rejects.toThrow('AUTHOR_ROOM_NOT_AVAILABLE')
  })

  it('uses local dates for actual receipts and keeps creative dreams out of conversation and daily facts', async () => {
    const { service, generate, conversation, options, visits, setNow } = fixture()
    expect(service.state().today).toBe('2026-11-27')
    const otherDay = Date.parse('2026-11-26T15:59:59.999Z')
    const thisDay = Date.parse('2026-11-26T16:00:00Z')
    const otherNextDay = thisDay + 24 * 60 * 60 * 1000
    conversation.append({ kind: 'observation', key: 'home-previous-day', text: '昨天那句。', at: otherDay })
    conversation.append({ kind: 'report', key: 'home-today', text: '今天这句。', at: thisDay })
    visits.push(...[otherNextDay, thisDay, otherDay].map((at, index): AuthorVisit =>
      ({ at, activityId: 'visit-' + index, seq: 1, kind: 'reading', title: '合成书', locators: [], notes: [], coverage: 'ok' })))
    const dream = { action: 'dream', requestId: 'dream', seed: '飞过河的纸船。' } as const
    await service.change(dream)
    await service.change({ ...dream, requestId: 'dream-same-day' })
    expect(generate).toHaveBeenCalledTimes(1)
    expect(generate.mock.calls[0][1]).not.toContain('今天这句。')
    expect(service.state().dreams).toMatchObject([{ day: '2026-11-27', seed: dream.seed }])
    expect(service.day({ day: '2026-11-27' }).visits.map(visit => visit.activityId)).toEqual(['visit-1'])
    expect(service.day({ day: '2026-11-27' }).statements.map(statement => statement.text)).toEqual(['今天这句。'])
    expect(service.day({ day: '2026-11-26' }).statements.map(statement => statement.text)).toEqual(['昨天那句。'])
    setNow(options.now() + 24 * 60 * 60 * 1000)
    await service.change(dream)
    expect(generate).toHaveBeenCalledTimes(1)
  })

  it('ignores a late model result after system suspension and keeps the handoff for retry', async () => {
    const { service, create, generate } = fixture()
    const roomId = await create('private', 'suspend-room', '继续前一个话题。')
    await service.change({ action: 'post', roomId, requestId: 'post', text: '我想确认下。' })
    const messageId = service.page(roomId).messages[0].id
    let resolve!: (result: { text: string; model: string }) => void
    generate.mockImplementationOnce(() => new Promise(value => { resolve = value }))
    const reply = { action: 'reply', roomId, requestId: 'reply', messageId } as const
    const pending = service.change(reply)
    service.lifecycle({ suspended: true })
    resolve({ text: '迟到的结果。', model: 'fixture' })
    await expect(pending).rejects.toThrow()
    expect(service.page(roomId).messages).toHaveLength(1)
    expect(service.page(roomId).handoff?.consumedAt).toBeNull()
    service.lifecycle({ suspended: false })
    await service.change(reply)
    expect(service.page(roomId).messages).toHaveLength(2)
  })

  it('records views of exact home quotes with revisions and excludes unrelated or withdrawn evidence', async () => {
    const { db, service, generate } = fixture()
    const { homeId } = service.state()
    const jobs = new AuthorJobRepository(db)
    jobs.start({ id: 'home-job', requestId: 'home-job', authorId, conversationId: homeId, intent: 'chat', modelId: null, input: '家里说的原话。' })
    jobs.append('home-job', 'user', '家里说的原话。')
    jobs.start({ id: 'other-job', requestId: 'other-job', authorId, conversationId: 'other-conversation', intent: 'chat', modelId: null, input: '其他会话原话。' })
    jobs.append('other-job', 'user', '其他会话原话。')
    expect(service.page(homeId).messages.map(message => message.text)).toEqual(['家里说的原话。'])
    await expect(service.change({ action: 'stance', roomId: homeId, messageId: 'other-job:1', requestId: 'wrong-room' }))
      .rejects.toThrow('AUTHOR_ROOM_QUOTE_NOT_FOUND')
    await service.change({ action: 'stance', roomId: homeId, messageId: 'home-job:1', requestId: 'first' })
    await service.change({ action: 'stance', roomId: homeId, messageId: 'home-job:1', requestId: 'second' })
    const [latest, original] = service.page(homeId).stances
    expect(latest).toMatchObject({ evidence: { text: '家里说的原话。' }, supersedes: original.id })
    expect(JSON.parse(generate.mock.calls[1][1])).toEqual({ quote: '家里说的原话。', earlier: '模型回复。' })
    db.prepare('DELETE FROM author_job_events WHERE jobId = ?').run('home-job')
    expect(service.page(homeId).stances).toEqual([])
  })

  it('records a revised view using a different statement from the same member and rejects cross-member uptake', async () => {
    const { service, create, generate } = fixture()
    const roomId = await create('group', 'stance-room')
    await service.change({ action: 'member', roomId, requestId: 'first', name: '阿宁' })
    await service.change({ action: 'member', roomId, requestId: 'second', name: '阿宁' })
    const [first, second] = service.page(roomId).members
    await service.change({ action: 'post', roomId, actorId: first.id, requestId: 'first', text: '纸船要等雨小。' })
    const messageId = service.page(roomId).messages[0].id
    await service.change({ action: 'stance', roomId, requestId: 'first', messageId })
    const [prior] = service.page(roomId).stances
    await service.change({ action: 'post', roomId, actorId: second.id, requestId: 'second', text: '我们马上走。' })
    await expect(service.change({ action: 'stance', roomId, requestId: 'other', messageId: service.page(roomId).messages[0].id, priorStanceId: prior.id }))
      .rejects.toThrow('AUTHOR_ROOM_STANCE_CHANGED')
    await service.change({ action: 'post', roomId, actorId: first.id, requestId: 'third', text: '我是担心下游没开灯。' })
    const newEvidence = service.page(roomId).messages[0].id
    await service.change({ action: 'stance', roomId, requestId: 'revised', messageId: newEvidence, priorStanceId: prior.id })
    const [latest] = service.page(roomId).stances
    expect(latest).toMatchObject({ evidenceId: newEvidence, supersedes: prior.id, actorId: first.id })
    expect(generate.mock.calls[1][1]).toContain('我是担心下游没开灯。')
  })

  it('carries only still-open appointments with explicit private handoff consent', async () => {
    const { db, service, options, generate } = fixture()
    service.close()
    const appointments = vi.fn(() => [
      { title: '第一个约定', at: 1, status: 'planned' as const },
      { title: '已取消', at: 0, status: 'cancelled' as const },
      { title: '第二个约定', at: 2, status: 'waiting' as const },
      { title: '第三个约定', at: 3, status: 'planned' as const },
    ])
    const rooms = new AuthorRoomService(db, authorId, { ...options, appointments })
    const { revision } = rooms.state()
    await expect(rooms.change({ action: 'create', kind: 'group', revision, title: '群房', requestId: 'group', carryAppointments: true }))
      .rejects.toThrow('AUTHOR_ROOM_HANDOFF_SCOPE')
    await rooms.change({ action: 'create', kind: 'private', revision, title: '带约定的私聊', requestId: 'private', carryAppointments: true })
    const { activeRoomId: roomId } = rooms.state()
    for (const suffix of ['first', 'second']) {
      await rooms.change({ action: 'post', roomId, requestId: 'post-' + suffix, text: '继续聊。' })
      await rooms.change({ action: 'reply', roomId, requestId: 'reply-' + suffix, messageId: rooms.page(roomId).messages[0].id })
    }
    expect(JSON.parse(generate.mock.calls[0][1]).appointments).toEqual([
      { title: '第一个约定', at: 1 }, { title: '第二个约定', at: 2 },
    ])
    expect(JSON.parse(generate.mock.calls[1][1])).not.toHaveProperty('appointments')
    expect(appointments).toHaveBeenCalledTimes(1)
  })
})
