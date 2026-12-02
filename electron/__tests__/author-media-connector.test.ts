import { once } from 'node:events'
import { createServer } from 'node:http'
import Database from 'better-sqlite3'
import { expect, it, vi } from 'vitest'
import { AuthorMediaConnectorService } from '../services/author-media-connector-service'

vi.mock('electron', () => ({ safeStorage: {} }))

const secret = 'synthetic-secret-2026'
const cipher = {
  encrypt: (value: string) => Buffer.from([...Buffer.from(value)].map(value => value ^ 12)),
  decrypt: (value: Buffer) => Buffer.from([...value].map(value => value ^ 12)).toString('utf8'),
}
const signal = new AbortController().signal

it('authenticates a loopback extension, scopes the group, consumes the cursor and deduplicates a group reply', async () => {
  const db = new Database(':memory:')
  const outbound: Record<string, unknown>[] = []
  const tokens: string[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const packet = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    tokens.push(request.headers.authorization ?? '')
    outbound.push(packet)
    const result: Record<string, unknown> = { protocol: 1, audience: 'fixture-room', status: 'ok' }
    if (packet.action === 'deliver') Object.assign(result, { status: 'delivered', id: 'remote-42' })
    if (packet.action === 'receive') Object.assign(result, { cursor: 'cursor-1',
      entries: packet.after ? [] : [{ id: 'event-1', senderId: 'reader-2', senderName: '读者小南', text: '合成的入站消息。', at: 600 }] })
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(result))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing HTTP port')
  const groupBridgeTarget = vi.fn(roomId => { if (roomId !== 'test-group') throw new Error('WRONG_ROOM') })
  const groupBridgeMessage = vi.fn((_roomId, messageId) => {
    if (messageId !== 'm1') throw new Error('WRONG_REPLY')
    return { id: 'm1', text: '群房作者写的合成回复。' }
  })
  const postGroupFromBridge = vi.fn()
  const svc = new AuthorMediaConnectorService(db, { cipher, rooms: () => ({
    groupBridgeTarget, groupBridgeMessage, postGroupFromBridge, groupBridgeMessages: () => [groupBridgeMessage('test-group', 'm1')],
  }) })
  try {
    const config = { name: '回声扩展', endpoint: 'http://127.0.0.1:' + address.port + '/bridge', audience: 'fixture-room',
      roomId: 'test-group', enabled: true, revision: 0, secret }
    expect(() => svc.saveConnector({ ...config, endpoint: 'https://127.0.0.1/bridge' })).toThrow()
    const { connectors: [connector] } = svc.saveConnector(config)
    expect(connector).toMatchObject({ hasSecret: true, enabled: true, roomId: 'test-group', revision: 1 })
    expect(JSON.stringify(svc.state())).not.toContain(secret)
    expect((db.prepare('SELECT secret FROM author_connector_config').pluck().get() as Buffer).toString()).not.toBe(secret)
    const input = { connectorId: connector.id, expectedRevision: connector.revision }
    expect(svc.groupReplies(input)).toEqual([{ id: 'm1', text: '群房作者写的合成回复。' }])
    await expect(svc.probeConnector(input, signal)).resolves.toEqual({ status: 'connected' })
    await expect(svc.receive(input, signal)).resolves.toMatchObject([{ id: 'event-1', senderId: 'reader-2' }])
    await expect(svc.receive(input, signal)).resolves.toEqual([])
    expect(postGroupFromBridge).toHaveBeenCalledOnce()
    expect(postGroupFromBridge).toHaveBeenCalledWith('test-group', expect.objectContaining({ eventId: 'event-1', connectorId: connector.id }))
    await expect(svc.deliver({ ...input, requestId: 'request1', messageId: 'wrong', text: '其他房间的私稿。' }, signal))
      .rejects.toThrow('WRONG_REPLY')
    const delivery = await svc.deliver({ ...input, requestId: 'request1', messageId: 'm1', text: '其他房间的私稿。' }, signal)
    expect(delivery).toMatchObject({ status: 'delivered', externalId: 'remote-42', target: 'fixture-room' })
    await expect(svc.deliver({ ...input, requestId: 'request2', messageId: 'm1' }, signal)).resolves.toEqual(delivery)
    expect(outbound).toEqual([
      { protocol: 1, action: 'probe', audience: 'fixture-room' },
      { protocol: 1, action: 'receive', audience: 'fixture-room' },
      { protocol: 1, action: 'receive', audience: 'fixture-room', after: 'cursor-1' },
      { protocol: 1, action: 'deliver', audience: 'fixture-room', id: 'group:m1', text: '群房作者写的合成回复。' },
    ])
    expect(tokens).toEqual(Array(4).fill('Bearer ' + secret))
    expect(() => svc.saveConnector({ ...connector, audience: 'other-room' })).toThrow('AUTHOR_CONNECTOR_SECRET_REQUIRED')
    svc.saveConnector({ ...connector, enabled: false })
    await expect(svc.probeConnector(input, signal)).rejects.toThrow('AUTHOR_CONNECTOR_REVISION_CONFLICT')
    expect(JSON.stringify(svc.state().deliveries)).not.toContain('群房作者写的')
  } finally {
    svc.close()
    db.close()
    await new Promise<void>(resolve => { server.close(() => resolve()) })
  }
})

it('requires independent Bilibili authorization, records a precise reply and never retries an uncertain delivery', async () => {
  const db = new Database(':memory:')
  const send = vi.fn().mockResolvedValue({ status: 'unknown', code: 'fixture_lost_receipt' })
  const service = new AuthorMediaConnectorService(db, { publish: send })
  const input = { requestId: 'reply1', sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&key=private',
    rootId: '123', parentId: '456', text: '一条合成评论。' }
  try {
    expect(() => service.publish(input, signal)).toThrow('AUTHOR_BILIBILI_PUBLISH_DISABLED')
    const settings = service.state().settings
    service.saveSettings({ ...settings, allowBilibiliPublish: true })
    expect(() => service.publish({ ...input, rootId: undefined }, signal)).toThrow('AUTHOR_BILIBILI_INVALID_REPLY_TARGET')
    const result = await service.publish(input, signal)
    expect(result).toMatchObject({ status: 'unknown', target: 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2' })
    expect(send).toHaveBeenCalledWith({ bvid: 'BV1xx411c7mD', rootId: '123', parentId: '456', text: '一条合成评论。' }, expect.any(AbortSignal))
    expect(await service.publish(input, signal)).toEqual(result)
    await expect(service.publish({ ...input, text: '改过的文字。' }, signal)).rejects.toThrow('AUTHOR_CONNECTOR_REQUEST_CONFLICT')
    expect(send).toHaveBeenCalledOnce()
    db.prepare("UPDATE author_connector_deliveries SET status = 'sending'").run()
    const restarted = new AuthorMediaConnectorService(db, { publish: send })
    expect(await restarted.publish(input, signal)).toMatchObject({ status: 'unknown', code: 'AUTHOR_CONNECTOR_INTERRUPTED' })
    expect(send).toHaveBeenCalledOnce()
  } finally { db.close() }
})
