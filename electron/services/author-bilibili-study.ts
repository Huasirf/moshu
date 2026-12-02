import type { ResearchSourceReceipt } from '../../src/shared/author-research'
import type { BilibiliSubtitleCue, BilibiliSubtitleInput, BilibiliSubtitleResult } from './author-bilibili-subtitles'

interface VideoSelection {
  url: string
  input: BilibiliSubtitleInput & { part: number }
}

/** Only direct, public video URLs announced by the configured search service are eligible. */
export function selectBilibiliVideos(urls: string[]): VideoSelection[] {
  const videos = new Map<string, VideoSelection>()
  for (const raw of urls) {
    let url: URL
    try { url = new URL(raw) } catch { continue }
    if (!['https://www.bilibili.com', 'https://m.bilibili.com', 'https://bilibili.com'].includes(url.origin) ||
      url.username || url.password) continue
    const bvid = /^\/video\/(BV[a-zA-Z0-9]{10})\/?$/.exec(url.pathname)?.[1]
    const parts = url.searchParams.getAll('p')
    if (!bvid || parts.length > 1 || (parts.length && !/^[1-9][0-9]{0,3}$/.test(parts[0]))) continue
    const part = Number(parts[0] ?? '1')
    const canonical = `https://www.bilibili.com/video/${bvid}/${part === 1 ? '' : '?p=' + part}`
    if (!videos.has(canonical)) videos.set(canonical, { url: canonical, input: { bvid, part } })
  }
  return [...videos.values()]
}

const evidenceWindows = 6
const windowCharacters = 850
const windowCueCount = 8
const position = (ms: number) => {
  const seconds = Math.floor(ms / 1_000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.${String(ms % 1_000).padStart(3, '0')}`
}

export function describeVideoStudy(video: VideoSelection, result: BilibiliSubtitleResult | undefined, code?: string) {
  const valid = result?.bvid === video.input.bvid && result.part === video.input.part &&
    Number.isSafeInteger(result.cid) && (result.cid ?? 0) > 0 && /^[a-z0-9-]{1,40}$/i.test(result.language ?? '')
  const cues = valid && result.status !== 'unavailable' ? result.cues : []
  const fragments: { locator: string; text: string }[] = []
  let group: BilibiliSubtitleCue[] = []
  let length = 0
  const flush = () => {
    if (!group.length || fragments.length >= evidenceWindows) return
    const start = Math.min(...group.map(cue => cue.startMs))
    const end = Math.max(...group.map(cue => cue.endMs))
    fragments.push({
      locator: `字幕 · P${video.input.part} · CID ${result!.cid} · ${result!.language} · ${position(start)}–${position(end)}`,
      text: group.map(cue => cue.text).join('\n'),
    })
    group = []
    length = 0
  }
  let used = 0
  for (const cue of cues) {
    if (group.length && (group.length === windowCueCount || length + cue.text.length + 1 > windowCharacters)) flush()
    if (fragments.length === evidenceWindows) break
    group.push(cue)
    length += cue.text.length + 1
    used++
  }
  flush()
  const coverage = used && used === cues.length && result?.status === 'ready' ? 'ok' : 'partial'
  const receipt: ResearchSourceReceipt = {
    sourceUrl: video.url, coverage, locators: fragments.map(fragment => fragment.locator),
    ...(result?.title ? { title: result.title } : {}),
    subtitle: {
      bvid: video.input.bvid, part: video.input.part, cueCount: used, fetchedCueCount: cues.length,
      ...(result?.cid ? { cid: result.cid } : {}),
      ...(used ? { language: result?.language, kind: result?.kind,
        startMs: Math.min(...cues.slice(0, used).map(cue => cue.startMs)), endMs: Math.max(...cues.slice(0, used).map(cue => cue.endMs)) } : {}),
      ...(code || result?.code ? { code: code || result?.code } : {}),
    },
  }
  return { receipt, fragments }
}
