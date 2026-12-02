export interface BilibiliSubtitleInput {
  bvid: string
  part?: number
  cid?: number
  language?: string
}

export interface BilibiliSubtitleCue {
  startMs: number
  endMs: number
  text: string
}

export interface BilibiliSubtitleResult {
  title?: string
  status: 'ready' | 'partial' | 'unavailable'
  bvid: string
  part?: number
  cid?: number
  language?: string
  kind?: 'manual' | 'ai' | 'unknown'
  cues: BilibiliSubtitleCue[]
  code?: string
}

interface SubtitleDependencies {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

const apiOrigin = 'https://api.bilibili.com'
const subtitleOrigins = new Set([
  'https://aisubtitle.hdslb.com', 'https://subtitle.bilibili.com', 'https://i0.hdslb.com',
  'https://i1.hdslb.com', 'https://i2.hdslb.com', 'https://s1.hdslb.com',
])
const bvidPattern = /^BV[0-9A-Za-z]{10}$/
const languagePattern = /^[a-z0-9]{1,8}(?:-[a-z0-9]{1,8}){0,3}$/i
const sessionPattern = /^SESSDATA=[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]{1,4096}$/
const preferredLanguages = ['zh-cn', 'zh-hans', 'zh', 'zh-tw', 'en', 'en-us', 'ai-zh', 'ai-en']
const maximumCues = 32
const maximumCueLength = 400
const maximumText = 4_000

class SubtitleError extends Error {
  constructor(readonly code: string) { super(code) }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SubtitleError('bili_subtitle_invalid_response')
  return value as Record<string, unknown>
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function milliseconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER / 1000
    ? Math.round(value * 1000) : null
}

function apiUrl(path: string, data: Record<string, string>) {
  const url = new URL(path, apiOrigin)
  url.search = new URLSearchParams(data).toString()
  return url
}

function trackUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 4096) return null
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value)
    return subtitleOrigins.has(url.origin) && !url.username && !url.password && !url.hash &&
      /^\/bfs\/(?:subtitle|ai_subtitle)\/[^/]/.test(url.pathname) ? url : null
  } catch { return null }
}

async function fetchJson(fetchImpl: typeof fetch, url: URL, referer: string, signal: AbortSignal, limit: number, session?: string) {
  signal.throwIfAborted()
  const response = await fetchImpl(url, {
    redirect: 'error', signal,
    headers: {
      accept: 'application/json', referer,
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ...(session ? { cookie: session } : {}),
    },
  })
  const body = response.body
  if (!response.ok || !body) {
    await body?.cancel().catch(() => {})
    if (response.status === 401) throw new SubtitleError('bili_subtitle_login_required')
    if ([403, 412, 429].includes(response.status)) throw new SubtitleError('bili_subtitle_blocked')
    throw new SubtitleError('bili_subtitle_http')
  }
  const reader = body.getReader()
  let received = 0
  const chunks: Uint8Array[] = []
  try {
    for (;;) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > limit) throw new SubtitleError('bili_subtitle_response_too_large')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  try { return object(JSON.parse(Buffer.concat(chunks, received).toString('utf8'))) }
  catch { throw new SubtitleError('bili_subtitle_invalid_response') }
}

function apiData(response: Record<string, unknown>) {
  if (response.code === 0) return response.data
  if (response.code === -101) throw new SubtitleError('bili_subtitle_login_required')
  if (response.code === -403 || response.code === -412 || response.code === -352) throw new SubtitleError('bili_subtitle_blocked')
  throw new SubtitleError('bili_subtitle_http')
}

function readCues(data: Record<string, unknown>) {
  if (!Array.isArray(data.body)) throw new SubtitleError('bili_subtitle_invalid_response')
  const cues: BilibiliSubtitleCue[] = []
  let totalLength = 0
  let bounded = false
  for (const entry of data.body) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const startMs = milliseconds(entry.from)
    const endMs = milliseconds(entry.to)
    const text = typeof entry.content === 'string' ? entry.content.replaceAll('\u0000', '').trim() : ''
    if (startMs === null || endMs === null || endMs <= startMs || !text) continue
    const remaining = Math.min(maximumCueLength, maximumText - totalLength)
    if (cues.length === maximumCues || remaining <= 0) { bounded = true; break }
    const clipped = text.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, '')
    bounded ||= clipped.length < text.length
    if (!clipped) break
    totalLength += clipped.length
    cues.push({ startMs, endMs, text: clipped })
  }
  if (!cues.length) throw new SubtitleError('bili_subtitle_no_cues')
  return { cues, bounded }
}

export async function readBilibiliSubtitles(input: BilibiliSubtitleInput, session?: string, deps: SubtitleDependencies = {}): Promise<BilibiliSubtitleResult> {
  const bvid = typeof input?.bvid === 'string' && bvidPattern.test(input.bvid) ? input.bvid : ''
  const result: BilibiliSubtitleResult = { status: 'unavailable', bvid, cues: [] }
  if (!bvid || (input.part !== undefined && !positiveInteger(input.part)) ||
    (input.cid !== undefined && !positiveInteger(input.cid)) ||
    (input.language !== undefined && (typeof input.language !== 'string' || !languagePattern.test(input.language))) ||
    (session !== undefined && (typeof session !== 'string' || !sessionPattern.test(session)))) {
    return { ...result, code: 'bili_subtitle_invalid_input' }
  }
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch
  const timeout = AbortSignal.timeout(12_000)
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout
  const referer = `https://www.bilibili.com/video/${bvid}/`
  try {
    const parts = apiData(await fetchJson(fetchImpl, apiUrl('/x/player/pagelist', { bvid }), referer, signal, 512_000))
    if (!Array.isArray(parts)) throw new SubtitleError('bili_subtitle_invalid_response')
    const part = input.part ?? (input.cid === undefined ? 1 : undefined)
    const selected = parts.find(entry => entry && positiveInteger(entry.page) && positiveInteger(entry.cid) &&
      (part === undefined || entry.page === part) && (input.cid === undefined || entry.cid === input.cid))
    if (!selected) throw new SubtitleError('bili_subtitle_part_missing')
    result.part = selected.page
    result.cid = selected.cid
    if (typeof selected.part === 'string' && selected.part.trim()) result.title = selected.part.trim().slice(0, 180)

    const details = object(apiData(await fetchJson(fetchImpl, apiUrl('/x/player/v2', { bvid, cid: String(selected.cid) }),
      referer, signal, 512_000, session)))
    const list = details.subtitle == null ? [] : object(details.subtitle).subtitles
    if (list != null && !Array.isArray(list)) throw new SubtitleError('bili_subtitle_invalid_response')
    if (!list?.length) {
      throw new SubtitleError(details.need_login_subtitle === true ? 'bili_subtitle_login_required' : 'bili_subtitle_no_track')
    }
    const language = input.language?.toLowerCase()
    const eligible = list.filter(track => track && typeof track.lan === 'string' && languagePattern.test(track.lan) &&
      (!language || track.lan.toLowerCase() === language))
    if (!eligible.length) throw new SubtitleError(language ? 'bili_subtitle_language_unavailable' : 'bili_subtitle_invalid_response')
    const rank = (name: string) => {
      const position = preferredLanguages.indexOf(name.toLowerCase())
      return position >= 0 ? position : preferredLanguages.length
    }
    const track = eligible.sort((a, b) => rank(a.lan) - rank(b.lan))
      .map(candidate => ({ candidate, url: trackUrl(candidate.subtitle_url) ?? trackUrl(candidate.subtitle_url_v2) }))
      .find(candidate => candidate.url !== null)
    if (!track?.url) throw new SubtitleError('bili_subtitle_invalid_response')
    result.language = track.candidate.lan
    result.kind = /^ai-/i.test(track.candidate.lan) || track.candidate.type === 1 ? 'ai'
      : track.candidate.type === 0 ? 'manual' : 'unknown'
    const read = readCues(await fetchJson(fetchImpl, track.url, referer, signal, 2_000_000))
    return { ...result, status: read.bounded ? 'partial' : 'ready', cues: read.cues,
      ...(read.bounded ? { code: 'bili_subtitle_bounded' } : {}) }
  } catch (error) {
    deps.signal?.throwIfAborted()
    const cause = error instanceof Error ? error.cause as { code?: string } | undefined : undefined
    const code = timeout.aborted ? 'bili_subtitle_timeout' : error instanceof SubtitleError ? error.code
      : cause?.code === 'ENOTFOUND' || cause?.code === 'EAI_AGAIN' ? 'dns_failed' : 'bili_subtitle_network'
    return { ...result, code }
  }
}
