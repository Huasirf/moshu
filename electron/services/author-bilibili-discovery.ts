import type { VideoDiscoveryInput, VideoDiscoveryResult } from '../../src/shared/author-media-connector'
import { selectBilibiliVideos } from './author-bilibili-study'

export const bilibiliApi = 'https://api.bilibili.com'
export const bilibiliReferer = 'https://www.bilibili.com/'
export const bilibiliUserAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
export const bilibiliId = /^BV[0-9A-Za-z]{10}$/

export function biliObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export async function boundedBody(response: Response, maxBytes: number, signal: AbortSignal) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('media_empty_response')
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, bytes)
      bytes += value.byteLength
      if (bytes > maxBytes) throw new Error('media_response_too_large')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function publicBilibiliData(
  path: string, params: Record<string, string>, signal: AbortSignal, fetchImpl = globalThis.fetch,
) {
  const url = new URL(path, bilibiliApi)
  url.search = new URLSearchParams(params).toString()
  const response = await fetchImpl(url, {
    redirect: 'error', signal, headers: { accept: 'application/json', referer: bilibiliReferer, 'user-agent': bilibiliUserAgent },
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if ([403, 412, 429].includes(response.status)) throw new Error('bili_blocked')
    throw new Error(response.status === 401 ? 'bili_login_required' : 'bili_http')
  }
  let decoded: Record<string, unknown>
  try { decoded = biliObject(JSON.parse((await boundedBody(response, 750_000, signal)).toString('utf8'))) }
  catch { signal.throwIfAborted(); throw new Error('bili_invalid_response') }
  if (decoded.code === 0) return decoded.data
  if (decoded.code === -101) throw new Error('bili_login_required')
  if (decoded.code === -403 || decoded.code === -412 || decoded.code === -352) throw new Error('bili_blocked')
  throw new Error('bili_api_changed')
}

export async function discoverBilibiliVideos(
  input: VideoDiscoveryInput, outerSignal: AbortSignal, fetchImpl = globalThis.fetch,
): Promise<VideoDiscoveryResult> {
  const { origin } = input
  const signal = AbortSignal.any([outerSignal, AbortSignal.timeout(6_000)])
  try {
    let results: unknown
    switch (origin) {
      case 'home':
        results = biliObject(await publicBilibiliData('/x/web-interface/index/top/feed/rcmd',
          { fresh_type: '3', ps: '10' }, signal, fetchImpl)).item
        break
      case 'related':
        if (!input.bvid || !bilibiliId.test(input.bvid)) throw new Error('bili_invalid_video')
        results = await publicBilibiliData('/x/web-interface/archive/related', { bvid: input.bvid }, signal, fetchImpl)
        break
      case 'search': {
        const topic = input.topic?.trim()
        if (!topic || topic.length > 180 || /[\p{Cc}\p{Cf}]/u.test(topic)) throw new Error('bili_invalid_topic')
        results = biliObject(await publicBilibiliData('/x/web-interface/search/type',
          { search_type: 'video', keyword: topic, page: '1' }, signal, fetchImpl)).result
        break
      }
      default: throw new Error('bili_invalid_discovery')
    }
    if (!Array.isArray(results)) throw new Error('bili_discovery_unavailable')
    const urls = selectBilibiliVideos(results.slice(0, 20).flatMap(value => {
      const entry = biliObject(value)
      if (typeof entry.bvid !== 'string' || !bilibiliId.test(entry.bvid)) return []
      const direct = selectBilibiliVideos([typeof entry.arcurl === 'string' ? entry.arcurl : String(entry.uri ?? '')])[0]
      return [direct?.input.bvid === entry.bvid ? direct.url : `https://www.bilibili.com/video/${entry.bvid}/`]
    })).slice(0, 8).map(entry => entry.url)
    return { origin, urls, ...(urls.length ? {} : { code: 'bili_no_public_results' }) }
  } catch (error) {
    outerSignal.throwIfAborted()
    const code = signal.aborted ? 'bili_discovery_timeout' :
      error instanceof Error && /^bili_[a-z_]+$/.test(error.message) ? error.message : 'bili_discovery_network'
    return { origin, urls: [], code }
  }
}
