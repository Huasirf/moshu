import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBilibiliAccount } from '../services/author-bilibili-account'

vi.mock('electron', () => ({ safeStorage: {} }))

const key = 'fixture-challenge-key'
const secret = 'fixture%2Csession'
const loginUrl = 'https://account.bilibili.com/h5/account-h5/auth/scan-web?navhide=1&qrcode_key=' + key
const ready = { code: 0, data: { isLogin: true, uname: '测试账号完整昵称', mid: 123456789 } }
const summary = { maskedUid: '••••6789', maskedName: '测•••' }
const generation = (url = loginUrl) => Response.json({ code: 0, data: { qrcode_key: key, url } })
const poll = (code: number, withSession = false) => {
  const headers = new Headers()
  if (withSession) {
    headers.append('set-cookie', 'bili_jct=fixture-csrf; Path=/; Secure')
    headers.append('set-cookie', 'SESSDATA=' + secret + '; Path=/; Secure; HttpOnly')
  }
  return Response.json({ code: 0, data: { code } }, { headers })
}
const sampleCipher = {
  isAvailable: () => true,
  encrypt: (plain: string) => Buffer.from(Buffer.from(plain, 'utf8').map(byte => byte ^ 0x83)),
  decrypt: (encoded: Buffer) => Buffer.from(encoded.map(byte => byte ^ 0x83)).toString('utf8'),
}

let folder: string
let filePath: string
let time: number
const advance = (ms: number) => { time += ms }

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'moshu-bili-test-'))
  filePath = join(folder, 'account.enc')
  time = 0
})

afterEach(() => { rmSync(folder, { force: true, recursive: true }) })

function makeClient(...responses: Response[]) {
  const fetchImpl = vi.fn<typeof fetch>()
  for (const response of responses) fetchImpl.mockResolvedValueOnce(response)
  return { fetchImpl, client: createBilibiliAccount({ filePath, cipher: sampleCipher, fetchImpl, now: () => time }) }
}

describe('read-only Bilibili account connection', () => {
  it('renders QR locally, rate limits polling, and stores only after local confirmation', async () => {
    const { client, fetchImpl } = makeClient(generation(), poll(86101), poll(86090), poll(0, true), Response.json(ready))
    const initial = await client.begin()
    expect(initial).toMatchObject({ state: 'waiting', expiresAt: 180_000 })
    expect(initial.challengeId).toMatch(/^[\w-]{36}$/)
    const svg = Buffer.from(initial.qrImage!.split(',')[1], 'base64').toString('utf8')
    expect(svg).toContain('<svg')
    expect(svg).not.toMatch(/<script|https:\/\/|fixture-challenge-key/)
    const id = initial.challengeId!
    expect(id).not.toBe(key)
    expect(await client.begin()).toMatchObject({ errorCode: 'bili_rate_limited' })
    expect(client.confirm(id)).toMatchObject({ errorCode: 'bili_confirmation_pending' })
    expect(await client.status(id)).toMatchObject({ state: 'waiting' })
    expect(await client.status(id)).toMatchObject({ state: 'waiting' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    advance(1500)
    expect(await client.status(id)).toMatchObject({ state: 'scanned' })
    advance(1500)
    expect(await client.status(id)).toMatchObject({ state: 'confirmed', account: summary })
    expect(await client.status()).toEqual({ state: 'disconnected' })
    expect(existsSync(filePath)).toBe(false)
    expect(client.confirm(id)).toEqual({ state: 'saved', account: summary })
    const data = readFileSync(filePath)
    expect(data.includes(Buffer.from(secret))).toBe(false)
    expect(sampleCipher.decrypt(data)).not.toContain('fixture-csrf')
    expect(sampleCipher.decrypt(data)).not.toContain(ready.data.uname)
    expect(readdirSync(folder)).toEqual(['account.enc'])
    expect(await client.status(id)).toEqual({ state: 'expired' })
    expect(fetchImpl.mock.calls.map(([url, opts]) => [new URL(String(url)).hostname, opts?.method, opts?.redirect])).toEqual([
      ['passport.bilibili.com', 'GET', 'error'],
      ['passport.bilibili.com', 'GET', 'error'],
      ['passport.bilibili.com', 'GET', 'error'],
      ['passport.bilibili.com', 'GET', 'error'],
      ['api.bilibili.com', 'GET', 'error'],
    ])
    expect(new Headers(fetchImpl.mock.calls[0][1]?.headers).has('cookie')).toBe(false)
    expect(new Headers(fetchImpl.mock.calls[4][1]?.headers).get('cookie')).toBe('SESSDATA=' + secret)

    const restarted = makeClient(Response.json(ready)).client
    expect(await restarted.status()).toEqual({ state: 'saved', account: summary })
    expect(await restarted.check()).toEqual({ state: 'saved', account: summary })
    expect(restarted.disconnect()).toEqual({ state: 'disconnected' })
    expect(await makeClient().client.status()).toEqual({ state: 'disconnected' })
    expect(readdirSync(folder)).toEqual([])
  })

  it('expires the pending credential, including a previously confirmed phone scan', async () => {
    const { client, fetchImpl } = makeClient(generation(), poll(0, true), Response.json(ready))
    const { challengeId } = await client.begin()
    expect(await client.status(challengeId)).toMatchObject({ state: 'confirmed' })
    advance(180_000)
    expect(client.confirm(challengeId!)).toEqual({ state: 'expired' })
    expect(await client.status(challengeId)).toEqual({ state: 'expired' })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(existsSync(filePath)).toBe(false)
  })

  it('invalidates a network response that finishes after a disconnect', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    let finish: (response: Response) => void = () => {}
    fetchImpl.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const client = createBilibiliAccount({ filePath, cipher: sampleCipher, fetchImpl, now: () => time })
    const pending = client.begin()
    expect(client.disconnect()).toEqual({ state: 'disconnected' })
    finish(generation())
    expect(await pending).toEqual({ state: 'disconnected' })
    expect(await client.status()).toEqual({ state: 'disconnected' })
  })

  it('does not persist credentials when secure storage is unavailable or a session is missing', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const locked = createBilibiliAccount({ filePath, cipher: { ...sampleCipher, isAvailable: () => false }, fetchImpl, now: () => time })
    expect(await locked.begin()).toMatchObject({ errorCode: 'bili_storage_unavailable' })
    expect(fetchImpl).not.toHaveBeenCalled()
    const { client } = makeClient(generation(), poll(0))
    const { challengeId } = await client.begin()
    expect(await client.status(challengeId)).toMatchObject({ errorCode: 'bili_missing_session' })
    expect(client.confirm(challengeId!)).toEqual({ state: 'expired' })
    expect(existsSync(filePath)).toBe(false)
  })

  it('rejects an outside QR target, oversized response, and redirect response', async () => {
    expect(await makeClient(generation('https://other.example/?qrcode_key=' + key)).client.begin())
      .toMatchObject({ errorCode: 'bili_invalid_response' })
    expect(await makeClient(new Response(JSON.stringify({ padding: 'x'.repeat(100_000) }))).client.begin())
      .toMatchObject({ errorCode: 'bili_response_too_large' })
    expect(await makeClient(Response.redirect('https://other.example/')).client.begin())
      .toMatchObject({ errorCode: 'bili_http' })
  })

  it('supports the older official QR path and rejects ambiguous QR keys', async () => {
    const legacyUrl = 'https://passport.bilibili.com/h5-app/passport/login/scan?qrcode_key=' + key
    expect(await makeClient(generation(legacyUrl)).client.begin()).toMatchObject({ state: 'waiting' })
    expect(await makeClient(generation(loginUrl + '&qrcode_key=other')).client.begin())
      .toMatchObject({ state: 'error', errorCode: 'bili_invalid_response' })
  })

  it('reports sanitized DNS errors and reconnects after a transient account check fails', async () => {
    const { client, fetchImpl } = makeClient(generation(), poll(0, true))
    fetchImpl.mockRejectedValueOnce(new Error('private upstream detail', { cause: { code: 'ENOTFOUND' } }))
    fetchImpl.mockResolvedValueOnce(Response.json(ready))
    const { challengeId } = await client.begin()
    expect(await client.status(challengeId)).toMatchObject({ state: 'scanned', errorCode: 'dns_failed' })
    expect(await client.status(challengeId)).toMatchObject({ state: 'scanned' })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    advance(1500)
    expect(await client.status(challengeId)).toMatchObject({ state: 'confirmed', account: summary })
    expect(client.confirm(challengeId!)).toEqual({ state: 'saved', account: summary })
    expect(await makeClient(Response.json({ code: -101 })).client.check())
      .toEqual({ state: 'error', errorCode: 'bili_session_expired' })
  })
})

it('separately saves and revokes a public posting credential and scopes the confirmed reply', async () => {
  const publishToken = 'a'.repeat(32)
  const video = 'BV1xx411c7mD'
  const headers = new Headers()
  headers.append('set-cookie', 'SESSDATA=' + secret + '; Secure')
  headers.append('set-cookie', 'bili_jct=' + publishToken + '; Secure')
  const { client, fetchImpl } = makeClient(generation(), Response.json({ code: 0, data: { code: 0 } }, { headers }),
    Response.json(ready), Response.json({ code: 0, data: { bvid: video, aid: 99 } }),
    Response.json({ code: 0, data: { rpid_str: '1234567890123456789' } }))
  const input = { bvid: video, text: '@例子 测试回复。', rootId: '101', parentId: '102',
    mention: { name: '例子', userId: '1234567890123456788' } }
  const signal = new AbortController().signal
  await expect(client.publish(input, signal)).resolves.toMatchObject({ status: 'rejected', code: 'bili_publish_authorization_required' })
  const { challengeId } = await client.begin(true)
  expect(await client.status(challengeId)).toMatchObject({ state: 'confirmed', publishAuthorized: true })
  expect(client.confirm(challengeId!)).toMatchObject({ state: 'saved', publishAuthorized: true })
  expect(await client.publish(input, signal)).toEqual({ status: 'delivered', externalId: '1234567890123456789' })
  const [url, request] = fetchImpl.mock.calls.at(-1)!
  expect(String(url)).toBe('https://api.bilibili.com/x/v2/reply/add')
  expect(request).toMatchObject({ method: 'POST', redirect: 'error' })
  expect(Object.fromEntries(request!.body as URLSearchParams)).toMatchObject({ oid: '99', message: '@例子 测试回复。',
    root: '101', parent: '102', csrf: publishToken, at_name_to_mid: '{"例子":1234567890123456788}' })
  client.revokePublishing()
  expect(await client.status()).toEqual({ state: 'saved', account: summary })
  expect(sampleCipher.decrypt(readFileSync(filePath))).not.toContain(publishToken)
  await expect(client.publish(input, signal)).resolves.toMatchObject({ status: 'rejected', code: 'bili_publish_authorization_required' })
  expect(fetchImpl).toHaveBeenCalledTimes(5)
})
