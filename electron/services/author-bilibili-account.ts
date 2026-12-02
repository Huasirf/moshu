import { safeStorage } from 'electron'
import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { MOSHU_HOME } from '../utils/config-utils'
import { renderAuthorQr } from '../lib/author-qr.mjs'
import { readBilibiliSubtitles, type BilibiliSubtitleInput } from './author-bilibili-subtitles'
import { identifyBilibiliHotCommentVideo } from './author-bilibili-comments'
import { bilibiliId, boundedBody } from './author-bilibili-discovery'
import type { AuthorBilibiliPublishInput } from '../../src/shared/author-media-connector'

const lifetime = 180_000
const minBeginInterval = 1_500
const minPollInterval = 1_200
const responseLimit = 96 * 1024
const storageLimit = 32 * 1024
const passport = 'https://passport.bilibili.com'
const beginUrl = passport + '/x/passport-login/web/qrcode/generate?source=main-fe-header'
const navUrl = 'https://api.bilibili.com/x/web-interface/nav'
const qrDestinations = new Map([
  [passport, '/h5-app/passport/login/scan'],
  ['https://account.bilibili.com', '/h5/account-h5/auth/scan-web'],
])
const sessionPattern = /^SESSDATA=[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]{1,4096}$/
const publishTokenPattern = /^[a-f0-9]{32}$/i
const replyIdPattern = /^[1-9]\d{0,19}$/

interface AccountSummary {
  maskedUid: string
  maskedName: string
}

export interface BilibiliAccountStatus {
  state: 'disconnected' | 'waiting' | 'scanned' | 'confirmed' | 'saved' | 'expired' | 'error'
  challengeId?: string
  expiresAt?: number
  qrImage?: string
  account?: AccountSummary
  errorCode?: string
  publishAuthorized?: boolean
}

interface Challenge {
  id: string
  key: string
  expiresAt: number
  image: string
  lastPoll: number
  busy: boolean
  state: 'waiting' | 'scanned' | 'confirmed'
  session?: string
  publishToken?: string
  allowPublishing: boolean
  account?: AccountSummary
  errorCode?: string
}

interface SavedAccount {
  session: string
  account: AccountSummary
  publishToken?: string
}

export type BilibiliPublicSendResult =
  | { status: 'delivered'; externalId: string }
  | { status: 'unknown' | 'rejected'; code: string }

interface AccountDependencies {
  filePath: string
  cipher: {
    isAvailable(): boolean
    encrypt(plain: string): Buffer
    decrypt(encrypted: Buffer): string
  }
  fetchImpl?: typeof fetch
  now?: () => number
  renderQr?: (value: string) => string
}

class AccountError extends Error {
  constructor(readonly code: string) { super(code) }
}

function codeFor(error: unknown, fallback: string) {
  return error instanceof AccountError ? error.code : fallback
}

function fail(code: string): BilibiliAccountStatus {
  return { state: 'error', errorCode: code }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AccountError('bili_invalid_response')
  return value as Record<string, unknown>
}

async function requestJson(fetchImpl: typeof fetch, url: string, session?: string) {
  const signal = AbortSignal.timeout(10_000)
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      signal,
      headers: {
        accept: 'application/json',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        referer: 'https://www.bilibili.com/',
        ...(session ? { cookie: session } : {}),
      },
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new AccountError(response.status === 429 || response.status === 412 ? 'bili_rate_limited' : 'bili_http')
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
      let chunk = await reader.read()
      while (!chunk.done) {
        signal.throwIfAborted()
        bytes += chunk.value.byteLength
        if (bytes > responseLimit) throw new AccountError('bili_response_too_large')
        chunks.push(chunk.value)
        chunk = await reader.read()
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    let value: unknown
    try { value = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) }
    catch { throw new AccountError('bili_invalid_response') }
    return { value: record(value), headers: response.headers }
  } catch (error) {
    if (error instanceof AccountError) throw error
    if (signal.aborted) throw new AccountError('bili_timeout')
    const cause = error instanceof Error ? error.cause as { code?: string } | undefined : undefined
    if (cause?.code === 'ENOTFOUND' || cause?.code === 'EAI_AGAIN') throw new AccountError('dns_failed')
    throw new AccountError('bili_network')
  }
}

function accountCookies(headers: Headers) {
  const lines = headers.getSetCookie?.() ?? []
  let session: string | undefined
  let publishToken: string | undefined
  for (const line of lines.length ? lines : (headers.get('set-cookie') ?? '').split(/,(?=\s*[\w-]+=)/)) {
    const field = line.split(';', 1)[0].trim()
    if (sessionPattern.test(field)) session = field
    if (field.startsWith('bili_jct=') && publishTokenPattern.test(field.slice(9))) publishToken = field.slice(9)
  }
  if (!session) throw new AccountError('bili_missing_session')
  return { session, publishToken }
}

function maskedData(data: Record<string, unknown>): AccountSummary {
  const uid = typeof data.mid === 'number' && Number.isSafeInteger(data.mid) ? String(data.mid) : data.mid
  if (typeof uid !== 'string' || !/^[1-9]\d{0,19}$/.test(uid) || typeof data.uname !== 'string' || !data.uname.trim()) {
    throw new AccountError('bili_invalid_response')
  }
  const first = Array.from(data.uname.trim().replace(/[\p{C}\p{Z}]/gu, ''))[0] ?? ''
  return { maskedUid: uid.length > 4 ? '••••' + uid.slice(-4) : '••••', maskedName: first + '•••' }
}

function loadAccount({ filePath, cipher }: AccountDependencies): SavedAccount | null {
  let fd: number
  try { fd = openSync(filePath, 'r') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new AccountError('bili_storage_failed')
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size < 1 || stat.size > storageLimit) throw new AccountError('bili_storage_failed')
    if (!cipher.isAvailable()) throw new AccountError('bili_storage_unavailable')
    const fields = record(JSON.parse(cipher.decrypt(readFileSync(fd))))
    const account = record(fields.account)
    if (typeof fields.session !== 'string' || !sessionPattern.test(fields.session) ||
      typeof account.maskedUid !== 'string' || !/^••••\d{0,4}$/.test(account.maskedUid) ||
      typeof account.maskedName !== 'string' || !/^[^\p{C}\p{Z}]?•••$/u.test(account.maskedName)) {
      throw new AccountError('bili_storage_failed')
    }
    const publishToken = typeof fields.publishToken === 'string' && publishTokenPattern.test(fields.publishToken)
      ? fields.publishToken : undefined
    return { session: fields.session, account: { maskedUid: account.maskedUid, maskedName: account.maskedName },
      ...(publishToken ? { publishToken } : {}) }
  } catch (error) {
    const code = codeFor(error, 'bili_storage_failed')
    throw new AccountError(code === 'bili_invalid_response' ? 'bili_storage_failed' : code)
  } finally { closeSync(fd) }
}

function storeAccount({ filePath, cipher }: AccountDependencies, entry: SavedAccount) {
  if (!cipher.isAvailable()) throw new AccountError('bili_storage_unavailable')
  const temp = filePath + '.' + randomUUID() + '.tmp'
  try {
    const encrypted = cipher.encrypt(JSON.stringify(entry))
    if (!encrypted.length || encrypted.length > storageLimit) throw new AccountError('bili_storage_failed')
    mkdirSync(dirname(filePath), { recursive: true })
    const fd = openSync(temp, 'wx', 0o600)
    try {
      writeFileSync(fd, encrypted)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(temp, filePath)
  } catch {
    try { rmSync(temp, { force: true }) } catch { /* Only encrypted data was written. */ }
    throw new AccountError('bili_storage_failed')
  }
}

export function createBilibiliAccount(deps: AccountDependencies) {
  const fetchImpl: typeof fetch = deps.fetchImpl ?? ((...args) => globalThis.fetch(...args))
  const now = deps.now ?? Date.now
  const renderQr = deps.renderQr ?? renderAuthorQr
  let challenge: Challenge | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let lastBegin = -Infinity
  let starting = false
  let savedCheck: Promise<BilibiliAccountStatus> | undefined
  const publishing = new Set<AbortController>()

  function clearChallenge() {
    if (expiry) clearTimeout(expiry)
    if (challenge) {
      challenge.key = ''
      challenge.image = ''
      challenge.session = undefined
      challenge.publishToken = undefined
    }
    expiry = undefined
    challenge = undefined
  }

  function live(entry: Challenge) {
    return challenge === entry && now() < entry.expiresAt
  }

  function view(entry: Challenge): BilibiliAccountStatus {
    return {
      state: entry.state, challengeId: entry.id, expiresAt: entry.expiresAt,
      ...(entry.account ? { account: { ...entry.account } } : {}),
      ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
      ...(entry.allowPublishing && entry.publishToken ? { publishAuthorized: true } : {}),
    }
  }

  async function accountFor(session: string) {
    const { value } = await requestJson(fetchImpl, navUrl, session)
    if (value.code === -101) throw new AccountError('bili_session_expired')
    if (value.code !== 0) throw new AccountError(value.code === -412 ? 'bili_rate_limited' : 'bili_api')
    const data = record(value.data)
    if (data.isLogin !== true) throw new AccountError('bili_session_expired')
    return maskedData(data)
  }

  return {
    async begin(allowPublishing = false): Promise<BilibiliAccountStatus> {
      if (starting || now() - lastBegin < minBeginInterval) return fail('bili_rate_limited')
      try {
        if (!deps.cipher.isAvailable()) return fail('bili_storage_unavailable')
      } catch { return fail('bili_storage_unavailable') }
      clearChallenge()
      const attempt = ++revision
      starting = true
      lastBegin = now()
      try {
        const { value } = await requestJson(fetchImpl, beginUrl)
        if (attempt !== revision) return { state: 'disconnected' }
        if (value.code !== 0) throw new AccountError(value.code === -412 ? 'bili_rate_limited' : 'bili_api')
        const data = record(value.data)
        if (typeof data.qrcode_key !== 'string' || !/^[\w-]{1,120}$/.test(data.qrcode_key) ||
          typeof data.url !== 'string' || data.url.length > 240) throw new AccountError('bili_invalid_response')
        const url = new URL(data.url)
        const keys = url.searchParams.getAll('qrcode_key')
        if (qrDestinations.get(url.origin) !== url.pathname || url.username || url.password ||
          keys.length !== 1 || keys[0] !== data.qrcode_key) throw new AccountError('bili_invalid_response')
        const entry: Challenge = {
          id: randomUUID(), key: data.qrcode_key, image: renderQr(url.href),
          expiresAt: now() + lifetime, lastPoll: -Infinity, busy: false, state: 'waiting', allowPublishing,
        }
        challenge = entry
        expiry = setTimeout(() => { if (challenge === entry) clearChallenge() }, lifetime)
        expiry.unref()
        return { ...view(entry), qrImage: entry.image }
      } catch (error) {
        return attempt !== revision ? { state: 'disconnected' } : fail(codeFor(error, 'bili_invalid_qr'))
      } finally { starting = false }
    },

    async status(challengeId?: string): Promise<BilibiliAccountStatus> {
      if (challengeId === undefined) {
        try {
          const saved = loadAccount(deps)
          return saved ? { state: 'saved', account: saved.account,
            ...(saved.publishToken ? { publishAuthorized: true } : {}) } : { state: 'disconnected' }
        } catch (error) { return fail(codeFor(error, 'bili_storage_failed')) }
      }
      const entry = challenge
      if (!entry || entry.id !== challengeId || !live(entry)) {
        if (entry?.id === challengeId) clearChallenge()
        return { state: 'expired' }
      }
      if (entry.state === 'confirmed' || entry.busy || now() - entry.lastPoll < minPollInterval) return view(entry)
      entry.lastPoll = now()
      entry.busy = true
      try {
        if (!entry.session) {
          const poll = new URL('/x/passport-login/web/qrcode/poll', passport)
          poll.searchParams.set('source', 'main-fe-header')
          poll.searchParams.set('qrcode_key', entry.key)
          const { value, headers } = await requestJson(fetchImpl, poll.href)
          if (!live(entry)) return { state: 'expired' }
          if (value.code !== 0) throw new AccountError(value.code === -412 ? 'bili_rate_limited' : 'bili_api')
          const data = record(value.data)
          switch (data.code) {
            case 86101: entry.state = 'waiting'; break
            case 86090: entry.state = 'scanned'; break
            case 86038: clearChallenge(); return { state: 'expired' }
            case 0: {
              entry.state = 'scanned'
              const { session, publishToken } = accountCookies(headers)
              entry.session = session
              if (entry.allowPublishing) entry.publishToken = publishToken
              break
            }
            default: throw new AccountError('bili_api')
          }
        }
        if (entry.session) {
          const account = await accountFor(entry.session)
          if (!live(entry)) return { state: 'expired' }
          entry.account = account
          entry.state = 'confirmed'
        }
        entry.errorCode = undefined
      } catch (error) {
        if (!live(entry)) return { state: 'expired' }
        const code = codeFor(error, 'bili_network')
        if (code === 'bili_missing_session' || code === 'bili_session_expired') { clearChallenge(); return fail(code) }
        entry.errorCode = code
      } finally { entry.busy = false }
      return view(entry)
    },

    confirm(challengeId: string): BilibiliAccountStatus {
      const entry = challenge
      if (!entry || entry.id !== challengeId || !live(entry)) {
        if (entry?.id === challengeId) clearChallenge()
        return { state: 'expired' }
      }
      const { session, account, publishToken } = entry
      if (entry.state !== 'confirmed' || !session || !account) return fail('bili_confirmation_pending')
      try {
        storeAccount(deps, { session, account, ...(publishToken ? { publishToken } : {}) })
        for (const active of publishing) active.abort()
        ++revision
        clearChallenge()
        return { state: 'saved', account: { ...account }, ...(publishToken ? { publishAuthorized: true } : {}) }
      } catch (error) { return { ...view(entry), errorCode: codeFor(error, 'bili_storage_failed') } }
    },

    check(): Promise<BilibiliAccountStatus> {
      if (savedCheck) return savedCheck
      const attempt = revision
      savedCheck = (async (): Promise<BilibiliAccountStatus> => {
        try {
          const saved = loadAccount(deps)
          if (!saved) return { state: 'disconnected' }
          const account = await accountFor(saved.session)
          return attempt === revision ? { state: 'saved', account,
            ...(saved.publishToken ? { publishAuthorized: true } : {}) } : { state: 'disconnected' }
        } catch (error) {
          return attempt === revision ? fail(codeFor(error, 'bili_network')) : { state: 'disconnected' }
        }
      })().finally(() => { savedCheck = undefined })
      return savedCheck
    },

    async readSubtitles(input: BilibiliSubtitleInput, useAccount: boolean, signal: AbortSignal) {
      const saved = useAccount ? loadAccount(deps) : null
      if (useAccount && !saved) throw new AccountError('bili_account_not_connected')
      const at = revision
      const result = await readBilibiliSubtitles(input, saved?.session, { signal, fetchImpl })
      if (useAccount && at !== revision) throw new AccountError('bili_account_changed')
      return result
    },

    publishRevision() { return revision },

    revokePublishing() {
      if (challenge?.allowPublishing) clearChallenge()
      for (const active of publishing) active.abort()
      const saved = loadAccount(deps)
      if (saved?.publishToken) {
        storeAccount(deps, { session: saved.session, account: saved.account })
        ++revision
      }
    },

    async publish(input: Omit<AuthorBilibiliPublishInput, 'sourceUrl' | 'requestId'> & { bvid: string },
      outerSignal: AbortSignal): Promise<BilibiliPublicSendResult> {
      const mention = input.mention
      if (!bilibiliId.test(input.bvid) || !input.text.trim() || input.text.length > 500 ||
        input.rootId !== undefined && !replyIdPattern.test(input.rootId) ||
        input.parentId !== undefined && (!input.rootId || !replyIdPattern.test(input.parentId)) ||
        mention && (!replyIdPattern.test(mention.userId) || BigInt(mention.userId) > 9223372036854775807n ||
          !mention.name || mention.name.length > 30 || !input.text.startsWith('@' + mention.name + ' '))) {
        return { status: 'rejected', code: 'bili_invalid_public_reply' }
      }
      const saved = loadAccount(deps)
      if (!saved?.publishToken) return { status: 'rejected', code: 'bili_publish_authorization_required' }
      const abort = new AbortController()
      const signal = AbortSignal.any([abort.signal, outerSignal, AbortSignal.timeout(14_000)])
      publishing.add(abort)
      let sent = false
      try {
        const video = await identifyBilibiliHotCommentVideo({ bvid: input.bvid }, { fetchImpl, signal })
        signal.throwIfAborted()
        if (video.status !== 'ready') return { status: 'rejected', code: video.code ?? 'bili_video_unavailable' }
        const body = new URLSearchParams({ oid: String(video.aid), type: '1', message: input.text,
          root: input.rootId ?? '0', parent: input.parentId ?? input.rootId ?? '0', csrf: saved.publishToken })
        if (mention) body.set('at_name_to_mid', '{' + JSON.stringify(mention.name) + ':' + mention.userId + '}')
        const responsePending = fetchImpl('https://api.bilibili.com/x/v2/reply/add', {
          method: 'POST', redirect: 'error', signal, body,
          headers: { cookie: saved.session + '; bili_jct=' + saved.publishToken,
            origin: 'https://www.bilibili.com', referer: 'https://www.bilibili.com/video/' + input.bvid + '/',
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
        })
        sent = true
        const response = await responsePending
        if (!response.ok) {
          await response.body?.cancel().catch(() => {})
          return { status: 'unknown', code: 'bili_publish_http' }
        }
        const value = record(JSON.parse((await boundedBody(response, responseLimit, signal)).toString('utf8')))
        if (typeof value.code === 'number' && value.code !== 0) {
          return { status: 'rejected', code: value.code === -101 ? 'bili_session_expired' : 'bili_publish_rejected' }
        }
        const data = record(value.data)
        const externalId = data.rpid_str ?? (Number.isSafeInteger(data.rpid) ? String(data.rpid) : undefined)
        return value.code === 0 && typeof externalId === 'string' && replyIdPattern.test(externalId)
          ? { status: 'delivered', externalId } : { status: 'unknown', code: 'bili_publish_unknown_receipt' }
      } catch {
        return { status: sent ? 'unknown' : 'rejected', code: signal.aborted ? 'bili_publish_interrupted' : 'bili_publish_network' }
      } finally { publishing.delete(abort) }
    },

    disconnect(): BilibiliAccountStatus {
      ++revision
      clearChallenge()
      for (const active of publishing) active.abort()
      try {
        rmSync(deps.filePath, { force: true })
        return { state: 'disconnected' }
      } catch { return fail('bili_storage_failed') }
    },
  }
}

const accounts = new Map<string, ReturnType<typeof createBilibiliAccount>>()

export function authorBilibiliAccountFor(root = MOSHU_HOME) {
  const accountRoot = resolve(root)
  const existing = accounts.get(accountRoot)
  if (existing) return existing
  const account = createBilibiliAccount({
    filePath: join(root, 'author-bilibili.enc'),
    cipher: {
      isAvailable: () => safeStorage.isEncryptionAvailable() &&
        (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
      encrypt: plain => safeStorage.encryptString(plain),
      decrypt: encrypted => safeStorage.decryptString(encrypted),
    },
  })
  accounts.set(accountRoot, account)
  return account
}

export const authorBilibiliAccount = authorBilibiliAccountFor()
