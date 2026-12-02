export interface BilibiliDanmakuInput {
  bvid: string
  part: number
  cid: number
}

export interface BilibiliDanmakuResult {
  status: 'partial' | 'empty' | 'unavailable'
  fetchedCount: number
  entries: Array<{ atMs: number; text: string }>
  code?: string
}

interface PublicBilibiliDependencies {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

const maximumBytes = 1_000_000
const maximumEntries = 8
const maximumTextPerEntry = 120
const bvidFormat = /^BV[A-Za-z0-9]{10}$/
const positiveInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

class PublicBilibiliError extends Error {
  constructor(readonly code: string) { super(code) }
}

function decode(text: string) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  return text.replace(/&(amp|lt|gt|quot|apos|#[0-9]{1,7}|#x[0-9a-f]{1,6});/gi, (_match, token: string) => {
    if (Object.hasOwn(entities, token)) return entities[token as keyof typeof entities]
    if (!token.startsWith('#')) return _match
    const point = token[1].toLowerCase() === 'x' ? Number.parseInt(token.slice(2), 16) : Number(token.slice(1))
    return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : ''
  })
}

function cleanExcerpt(text: string) {
  return Array.from(decode(text), character => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127 ? ' ' : character
  }).join('').trim().slice(0, maximumTextPerEntry).replace(/[\uD800-\uDBFF]$/, '')
}

function readFeed(xml: string, cid: number): BilibiliDanmakuResult {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || !/^\s*(?:<\?xml [^?]*\?>\s*)?<i(?:\s[^>]*)?>[\s\S]*<\/i>\s*$/u.test(xml)) {
    throw new PublicBilibiliError('bili_danmaku_invalid_response')
  }
  const declaredCid = /<chatid>(\d+)<\/chatid>/u.exec(xml)?.[1]
  if (declaredCid && Number(declaredCid) !== cid) throw new PublicBilibiliError('bili_danmaku_part_changed')
  const entries: BilibiliDanmakuResult['entries'] = []
  let fetchedCount = 0
  for (const [, metadata, body] of xml.matchAll(/<d\s+p="([^"]{1,240})"\s*>([^<]*)<\/d>/gu)) {
    fetchedCount++
    if (entries.length >= maximumEntries) continue
    const seconds = metadata.split(',', 1)[0]
    if (!/^\d{1,8}(?:\.\d{1,6})?$/.test(seconds)) continue
    const text = cleanExcerpt(body)
    if (text) entries.push({ atMs: Math.round(Number(seconds) * 1000), text })
  }
  if (!fetchedCount && /<d[\s>]/u.test(xml)) throw new PublicBilibiliError('bili_danmaku_invalid_response')
  if (!entries.length) return { status: 'empty', entries, fetchedCount, code: 'bili_danmaku_no_text' }
  return { status: 'partial', entries: entries.sort((a, b) => a.atMs - b.atMs), fetchedCount }
}

async function boundedText(body: ReadableStream<Uint8Array>, signal: AbortSignal, codePrefix: string) {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > maximumBytes) throw new PublicBilibiliError(codePrefix + '_response_too_large')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, received)) }
  catch { throw new PublicBilibiliError(codePrefix + '_invalid_response') }
}

/** Reads a bounded anonymous sample for a part already verified by the video reader. */
export async function readBilibiliDanmaku(input: BilibiliDanmakuInput, deps: PublicBilibiliDependencies = {}): Promise<BilibiliDanmakuResult> {
  const unavailable = (code: string): BilibiliDanmakuResult => ({ status: 'unavailable', fetchedCount: 0, entries: [], code })
  if (!input || !bvidFormat.test(input.bvid) || !positiveInteger(input.part) || !positiveInteger(input.cid)) {
    return unavailable('bili_danmaku_invalid_input')
  }
  const timeout = AbortSignal.timeout(10_000)
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout
  const url = new URL('https://api.bilibili.com/x/v1/dm/list.so')
  url.searchParams.set('oid', String(input.cid))
  try {
    signal.throwIfAborted()
    const response = await (deps.fetchImpl ?? fetch)(url, { signal, redirect: 'error', credentials: 'omit',
      headers: { accept: 'application/xml,text/xml', referer: 'https://www.bilibili.com/video/' + input.bvid + '/' },
    })
    const body = response.body
    if (!response.ok || !body) {
      await body?.cancel().catch(() => {})
      if (response.status === 401) return unavailable('bili_danmaku_login_required')
      if ([403, 412, 429].includes(response.status)) return unavailable('bili_danmaku_blocked')
      return unavailable('bili_danmaku_http')
    }
    if (Number(response.headers.get('content-length')) > maximumBytes) {
      await body.cancel().catch(() => {})
      return unavailable('bili_danmaku_response_too_large')
    }
    return readFeed(await boundedText(body, signal, 'bili_danmaku'), input.cid)
  } catch (error) {
    deps.signal?.throwIfAborted()
    const cause = error instanceof Error ? error.cause as { code?: string } | undefined : undefined
    return unavailable(timeout.aborted ? 'bili_danmaku_timeout' : error instanceof PublicBilibiliError ? error.code :
      cause?.code === 'ENOTFOUND' || cause?.code === 'EAI_AGAIN' ? 'dns_failed' : 'bili_danmaku_network')
  }
}

export type BilibiliHotCommentVideo = { status: 'ready'; aid: number; title?: string } | { status: 'unavailable'; code: string }

export interface BilibiliHotCommentsInput {
  bvid: string
  aid: number
}

export interface BilibiliHotCommentsResult {
  status: 'partial' | 'empty' | 'unavailable'
  fetchedCount: number
  entries: string[]
  positions?: Array<{ replyId: string; rootId?: string } | null>
  nestedCode?: string
  code?: string
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

const hotCommentCode = 'bili_hot_comments'
const hotCommentFailure = (suffix: string) => new PublicBilibiliError(hotCommentCode + '_' + suffix)

async function publicCommentRequest(path: string, params: Record<string, string>, bvid: string, deps: PublicBilibiliDependencies) {
  const url = new URL(path, 'https://api.bilibili.com')
  url.search = new URLSearchParams(params).toString()
  const timeout = AbortSignal.timeout(10_000)
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout
  try {
    signal.throwIfAborted()
    const response = await (deps.fetchImpl ?? fetch)(url, { signal, redirect: 'error', credentials: 'omit',
      headers: { accept: 'application/json', referer: 'https://www.bilibili.com/video/' + bvid + '/' },
    })
    const body = response.body
    if (!response.ok || !body) {
      await body?.cancel().catch(() => {})
      if (response.status === 401) throw hotCommentFailure('login_required')
      if ([403, 412, 429].includes(response.status)) throw hotCommentFailure('blocked')
      throw hotCommentFailure('http')
    }
    if (Number(response.headers.get('content-length')) > maximumBytes) {
      await body.cancel().catch(() => {})
      throw hotCommentFailure('response_too_large')
    }
    const json = object(JSON.parse(await boundedText(body, signal, hotCommentCode)))
    if (json?.code === -101) throw hotCommentFailure('login_required')
    if (json?.code === -403 || json?.code === -412 || json?.code === -352) throw hotCommentFailure('blocked')
    if (json?.code !== 0) throw hotCommentFailure('invalid_response')
    const data = object(json.data)
    if (!data) throw hotCommentFailure('invalid_response')
    return { data }
  } catch (error) {
    deps.signal?.throwIfAborted()
    const cause = error instanceof Error ? error.cause as { code?: string } | undefined : undefined
    return { code: timeout.aborted ? hotCommentCode + '_timeout' : error instanceof PublicBilibiliError ? error.code :
      error instanceof SyntaxError ? hotCommentCode + '_invalid_response' :
      cause?.code === 'ENOTFOUND' || cause?.code === 'EAI_AGAIN' ? 'dns_failed' : hotCommentCode + '_network' }
  }
}

export async function identifyBilibiliHotCommentVideo(input: { bvid: string },
  deps: PublicBilibiliDependencies = {}): Promise<BilibiliHotCommentVideo> {
  const bvid = input?.bvid
  if (typeof bvid !== 'string' || !bvidFormat.test(bvid)) return { status: 'unavailable', code: hotCommentCode + '_invalid_input' }
  const { data, code } = await publicCommentRequest('/x/web-interface/view', { bvid }, bvid, deps)
  if (!data) return { status: 'unavailable', code }
  if (data.bvid !== bvid || !positiveInteger(data.aid)) {
    return { status: 'unavailable', code: hotCommentCode + '_video_identity_mismatch' }
  }
  return { status: 'ready', aid: data.aid, ...(typeof data.title === 'string' ? { title: data.title.trim().slice(0, 180) } : {}) }
}

const identityText = (value: string) => value.normalize('NFKC').trim().toLowerCase()
const publicReplyId = (value: unknown) => {
  const id = typeof value === 'string' ? value : positiveInteger(value) ? String(value) : ''
  return /^[1-9]\d{0,19}$/.test(id) ? id : undefined
}

function sanitizeComment(value: string, names: ReadonlySet<string>) {
  const probe = identityText(decode(value))
  if (/@|https?:\/\/|\b(?:uid|mid)\s*:?\s*\d+|\d{7,}/u.test(probe)) return ''
  for (const name of names) if (probe.includes(name)) return ''
  return cleanExcerpt(value)
}

/** Popular, top-level replies are scoped to the video, even when the visit links to a particular part. */
export async function readBilibiliHotComments(input: BilibiliHotCommentsInput, deps: PublicBilibiliDependencies = {}): Promise<BilibiliHotCommentsResult> {
  const unavailable = (code: string): BilibiliHotCommentsResult => ({ status: 'unavailable', fetchedCount: 0, entries: [], code })
  if (!input || typeof input.bvid !== 'string' || !bvidFormat.test(input.bvid) || !positiveInteger(input.aid)) {
    return unavailable(hotCommentCode + '_invalid_input')
  }
  const { data, code } = await publicCommentRequest('/x/v2/reply', {
    type: '1', oid: String(input.aid), sort: '2', pn: '1', ps: String(maximumEntries),
  }, input.bvid, deps)
  if (!data) return unavailable(code)
  if (data.replies === null) return { status: 'empty', fetchedCount: 0, entries: [] }
  if (!Array.isArray(data.replies)) return unavailable(hotCommentCode + '_invalid_response')
  const replies = data.replies.slice(0, maximumEntries).map(object)
  const names = new Set(replies.flatMap(reply => {
    const name = object(reply?.member)?.uname
    return typeof name === 'string' && name.trim() ? [identityText(name)] : []
  }))
  const entries: string[] = []
  const positions: NonNullable<BilibiliHotCommentsResult['positions']> = []
  let nestedRoot: string | undefined
  for (const reply of replies) {
    if (!reply || reply.oid !== input.aid || reply.type !== 1 || reply.root !== 0 || reply.parent !== 0 || reply.invisible === true) continue
    const content = object(reply.content)
    const text = typeof content?.message === 'string' ? sanitizeComment(content.message, names) : ''
    if (text) {
      const replyId = publicReplyId(reply.rpid_str ?? reply.rpid)
      if (replyId && positiveInteger(reply.rcount)) nestedRoot ??= replyId
      entries.push(text)
      positions.push(replyId ? { replyId } : null)
    }
  }
  let fetchedCount = data.replies.length
  let nestedCode: string | undefined
  if (nestedRoot && entries.length < maximumEntries) {
    const wrapped = await publicCommentRequest('/x/v2/reply/reply', {
      type: '1', oid: String(input.aid), root: nestedRoot, pn: '1', ps: '3',
    }, input.bvid, deps)
    if (Array.isArray(wrapped.data?.replies)) {
      const nested = wrapped.data.replies.slice(0, 3).map(object)
      fetchedCount += wrapped.data.replies.length
      for (const reply of nested) {
        const name = object(reply?.member)?.uname
        if (typeof name === 'string' && name.trim()) names.add(identityText(name))
      }
      for (const reply of nested) {
        if (entries.length >= maximumEntries) break
        if (!reply || reply.oid !== input.aid || reply.type !== 1 || reply.invisible === true ||
          publicReplyId(reply.root_str ?? reply.root) !== nestedRoot) continue
        const replyId = publicReplyId(reply.rpid_str ?? reply.rpid)
        const message = object(reply.content)?.message
        const text = typeof message === 'string' ? sanitizeComment(message, names) : ''
        if (replyId && text) {
          positions.push({ replyId, rootId: nestedRoot })
          entries.push(text)
        }
      }
    } else nestedCode = wrapped.code ?? 'bili_hot_comments_nested_unavailable'
  }
  return entries.length ? { status: 'partial', fetchedCount, entries,
    ...(positions.some(Boolean) ? { positions } : {}), ...(nestedCode ? { nestedCode } : {}) } :
    { status: 'empty', fetchedCount, entries, ...(fetchedCount ? { code: hotCommentCode + '_no_public_excerpt' } : {}) }
}
