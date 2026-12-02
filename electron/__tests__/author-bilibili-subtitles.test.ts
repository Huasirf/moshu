import { describe, expect, it, vi } from 'vitest'
import { readBilibiliSubtitles } from '../services/author-bilibili-subtitles'

const bvid = 'BV1GJ411x7h7'
const session = 'SESSDATA=fixture-session'
const parts = () => Response.json({ code: 0, data: [{ page: 2, cid: 42 }, { page: 1, cid: 12 }] })
const zh = { lan: 'zh-CN', type: 0, subtitle_url: '//i0.hdslb.com/bfs/subtitle/fixture.json' }
const ai = { lan: 'ai-zh', type: 1, subtitle_url_v2: '//subtitle.bilibili.com/bfs/ai_subtitle/prod/fixture.json' }
const tracks = (subtitles = [ai, zh]) => Response.json({ code: 0, data: { subtitle: { subtitles } } })
const cues = (body = [{ from: 1.125, to: 2, content: ' 有一个短句。 ' }]) => Response.json({ body })

function fetcher(...responses: Response[]) {
  const fetchImpl = vi.fn<typeof fetch>()
  for (const response of responses) fetchImpl.mockResolvedValueOnce(response)
  return fetchImpl
}

describe('Bilibili subtitle reader', () => {
  it('reads the requested part and only sends the session to the official track list', async () => {
    const fetchImpl = fetcher(parts(), tracks(), cues())
    const result = await readBilibiliSubtitles({ bvid, part: 2, cid: 42 }, session, { fetchImpl })
    expect(result).toEqual({ status: 'ready', bvid, part: 2, cid: 42, language: 'zh-CN', kind: 'manual',
      cues: [{ startMs: 1125, endMs: 2000, text: '有一个短句。' }] })
    expect(fetchImpl.mock.calls.map(([url, options]) => [String(url), new Headers(options?.headers).get('cookie'), options?.redirect])).toEqual([
      [`https://api.bilibili.com/x/player/pagelist?bvid=${bvid}`, null, 'error'],
      [`https://api.bilibili.com/x/player/v2?bvid=${bvid}&cid=42`, session, 'error'],
      ['https://i0.hdslb.com/bfs/subtitle/fixture.json', null, 'error'],
    ])
  })

  it('defaults to part 1 by its page number and supports explicit CID and language selections', async () => {
    expect(await readBilibiliSubtitles({ bvid }, undefined, { fetchImpl: fetcher(parts(), tracks(), cues()) }))
      .toMatchObject({ status: 'ready', part: 1, cid: 12 })
    expect(await readBilibiliSubtitles({ bvid, cid: 42, language: 'AI-ZH' }, session, { fetchImpl: fetcher(parts(), tracks(), cues()) }))
      .toMatchObject({ status: 'ready', part: 2, cid: 42, language: 'ai-zh', kind: 'ai' })
    const fetchImpl = fetcher(parts())
    expect(await readBilibiliSubtitles({ bvid, part: 2, cid: 12 }, session, { fetchImpl }))
      .toMatchObject({ status: 'unavailable', code: 'bili_subtitle_part_missing' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('distinguishes login requirements, access blocks, empty tracks, and missing languages', async () => {
    const login = Response.json({ code: 0, data: { need_login_subtitle: true, subtitle: { subtitles: [] } } })
    expect(await readBilibiliSubtitles({ bvid }, undefined, { fetchImpl: fetcher(parts(), login) }))
      .toMatchObject({ code: 'bili_subtitle_login_required', part: 1, cues: [] })
    expect(await readBilibiliSubtitles({ bvid }, session, { fetchImpl: fetcher(parts(), new Response(null, { status: 412 })) }))
      .toMatchObject({ code: 'bili_subtitle_blocked', cues: [] })
    expect(await readBilibiliSubtitles({ bvid }, session, { fetchImpl: fetcher(parts(), tracks([])) }))
      .toMatchObject({ code: 'bili_subtitle_no_track', cues: [] })
    expect(await readBilibiliSubtitles({ bvid, language: 'fr' }, session, { fetchImpl: fetcher(parts(), tracks()) }))
      .toMatchObject({ code: 'bili_subtitle_language_unavailable', cues: [] })
  })

  it('rejects external, insecure, and unrelated track URLs before fetching them', async () => {
    const unsafeTracks = [
      { ...zh, subtitle_url: 'https://aisubtitle.hdslb.com.example.com/bfs/subtitle/a.json' },
      { ...zh, subtitle_url: 'http://aisubtitle.hdslb.com/bfs/subtitle/a.json' },
      { ...zh, subtitle_url: 'https://aisubtitle.hdslb.com/other/a.json' },
    ]
    const fetchImpl = fetcher(parts(), tracks(unsafeTracks))
    expect(await readBilibiliSubtitles({ bvid }, session, { fetchImpl }))
      .toMatchObject({ status: 'unavailable', code: 'bili_subtitle_invalid_response' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('sends no request for malformed input or an already revoked permission', async () => {
    const fetchImpl = fetcher()
    expect(await readBilibiliSubtitles({ bvid }, 'SESSDATA=one; another=two', { fetchImpl }))
      .toMatchObject({ code: 'bili_subtitle_invalid_input' })
    await expect(readBilibiliSubtitles({ bvid }, session, { fetchImpl, signal: AbortSignal.abort(new Error('revoked')) }))
      .rejects.toThrow('revoked')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('returns measured coverage and skips malformed cues', async () => {
    const body = Array.from({ length: 40 }, (_, index) => ({ from: index, to: index + 0.5, content: '一'.repeat(180) }))
    const fetchImpl = fetcher(parts(), tracks(), cues([{ from: 2, to: 1, content: '倒序' }, ...body]))
    const result = await readBilibiliSubtitles({ bvid }, undefined, { fetchImpl })
    expect(result).toMatchObject({ status: 'partial', code: 'bili_subtitle_bounded' })
    expect(result.cues[0]?.startMs).toBe(0)
    expect(result.cues.reduce((length, cue) => length + cue.text.length, 0)).toBe(4_000)
  })

  it('reports DNS and response size failures without leaking endpoint details', async () => {
    const unavailable = vi.fn<typeof fetch>().mockRejectedValue(new Error('upstream details', { cause: { code: 'EAI_AGAIN' } }))
    expect(await readBilibiliSubtitles({ bvid }, session, { fetchImpl: unavailable }))
      .toEqual({ status: 'unavailable', bvid, cues: [], code: 'dns_failed' })
    const large = fetcher(parts(), tracks(), cues([{ from: 0, to: 1, content: 'x'.repeat(2_000_001) }]))
    expect(await readBilibiliSubtitles({ bvid }, session, { fetchImpl: large }))
      .toMatchObject({ code: 'bili_subtitle_response_too_large' })
  })
})
