import { expect, it, vi } from 'vitest'
import type { AuthorMediaSettings, ResearchMediaReceipt } from '../../src/shared/author-media-connector'
import type { ModelProfile } from '../../src/shared/ipc-channels'
import { discoverBilibiliVideos } from '../services/author-bilibili-discovery'
import { readBilibiliMedia } from '../services/author-bilibili-media'

const bvid = 'BV1xx411c7mD'
const media = { bvid, part: 2, cid: 222 }
const settings: AuthorMediaSettings = { revision: 0, discoverBilibili: true, readVideoFrames: true,
  audioModel: 'synthetic-asr', allowBilibiliPublish: false }
const model = { id: 'fixture', provider: 'openai', protocol: 'openai', baseUrl: 'http://127.0.0.1:54221/v1/chat/completions',
  modelName: 'synthetic-vision', apiKey: 'synthetic-key' } as ModelProfile
const signal = new AbortController().signal
const cdn = 'https://sample.bilivideo.com/test.m4s?secret=signed-placeholder'

it('finds public videos from home, search and related responses without retaining login or tracking parameters', async () => {
  const video = { bvid, arcurl: 'https://www.bilibili.com/video/' + bvid + '/?p=2&track=private' }
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ code: 0, data: { item: [video, { bvid: 'unusable' }] } }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { result: [video] } }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: [video] }))
    .mockResolvedValueOnce(new Response('', { status: 412 }))
  for (const origin of ['home', 'search', 'related'] as const) {
    const result = await discoverBilibiliVideos({ origin, topic: '合成话题', bvid }, signal, fetchImpl)
    expect(result).toEqual({ origin, urls: ['https://www.bilibili.com/video/' + bvid + '/?p=2'] })
  }
  await expect(discoverBilibiliVideos({ origin: 'search', topic: '合成话题' }, signal, fetchImpl))
    .resolves.toEqual({ origin: 'search', urls: [], code: 'bili_blocked' })
  expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    '/x/web-interface/index/top/feed/rcmd', '/x/web-interface/search/type', '/x/web-interface/archive/related', '/x/web-interface/search/type',
  ])
  for (const [, init] of fetchImpl.mock.calls) {
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).has('cookie')).toBe(false)
  }
})

it('captures only verified P2 and sends raw JPEG and WAV to the configured model, with separate timestamps', async () => {
  const fetched = new Uint8Array([11, 22, 33])
  const playback = Response.json({ code: 0, data: { dash: {
    video: [{ baseUrl: 'https://example.com/private.mp4', bandwidth: 1 }, { baseUrl: cdn, bandwidth: 200 }],
    audio: [{ base_url: cdn, bandwidth: 100 }],
  } } })
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(playback)
    .mockResolvedValueOnce(new Response(fetched))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '画面里有一张桌子和一扇门。' } }] }))
    .mockResolvedValueOnce(new Response(fetched))
    .mockResolvedValueOnce(Response.json({ text: '录音里有人在数接班的工件。' }))
  const capture = vi.fn(async (bytes: Buffer, kind: ResearchMediaReceipt['kind']) => {
    expect(bytes).toEqual(Buffer.from(fetched))
    return kind === 'frame' ? { bytes: Buffer.from([255, 216, 255, 217]), startMs: 1084 } :
      { bytes: Buffer.from([17, 23, 29]), startMs: 15, endMs: 8021 }
  })
  let now = 1900
  const report = vi.fn<(receipt: ResearchMediaReceipt) => void>()
  const stages: string[] = []
  report.mockImplementation(receipt => { stages.push(receipt.kind + ':' + receipt.status) })
  const samples = await readBilibiliMedia(media, settings, model, signal, () => true,
    { fetchImpl, capture, probe: async () => true, now: () => ++now }, report)
  expect(stages).toEqual(['frame:captured', 'frame:dispatched', 'audio:captured', 'audio:dispatched'])
  expect(samples).toMatchObject([
    { receipt: { kind: 'frame', status: 'returned', part: 2, cid: 222, startMs: 1084, dispatchedAt: 1901, returnedAt: 1902 },
      text: '画面里有一张桌子和一扇门。' },
    { receipt: { kind: 'audio', status: 'returned', part: 2, cid: 222, startMs: 15, endMs: 8021, model: 'synthetic-asr',
      dispatchedAt: 1903, returnedAt: 1904 }, text: '录音里有人在数接班的工件。' },
  ])
  expect(JSON.stringify(samples)).not.toMatch(/bilivideo|synthetic-key|base64/)
  expect(samples[0].receipt.sha256).toMatch(/^[a-f0-9]{64}$/)
  const calls = fetchImpl.mock.calls
  expect(String(calls[2][0])).toBe('http://127.0.0.1:54221/v1/chat/completions')
  expect(JSON.parse(String(calls[2][1]?.body)).messages[1].content[0].image_url.url).toBe('data:image/jpeg;base64,/9j/2Q==')
  expect(String(calls[4][0])).toBe('http://127.0.0.1:54221/v1/audio/transcriptions')
  const audio = calls[4][1]?.body as FormData
  expect(audio.get('model')).toBe('synthetic-asr')
  expect(Buffer.from(await (audio.get('file') as File).arrayBuffer())).toEqual(Buffer.from([17, 23, 29]))
  expect(new Headers(calls[1][1]?.headers).get('range')).toBe('bytes=0-8388607')
  expect(new Headers(calls[1][1]?.headers).has('authorization')).toBe(false)
  expect(calls[2][1]?.redirect).toBe('error')
})

it('distinguishes missing dependencies and verified part, unsent captures and model delivery failure', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
  const onlyFrame = { ...settings, audioModel: '' }
  const probe = vi.fn(async () => false)
  await expect(readBilibiliMedia({ bvid, part: 2 }, onlyFrame, model, signal, () => true, { fetchImpl, probe }))
    .resolves.toMatchObject([{ receipt: { status: 'unavailable', code: 'bili_media_no_verified_part' } }])
  await expect(readBilibiliMedia(media, onlyFrame, model, signal, () => true, { fetchImpl, probe }))
    .resolves.toMatchObject([{ receipt: { status: 'unavailable', code: 'bili_media_ffmpeg_missing' } }])
  expect(fetchImpl).not.toHaveBeenCalled()

  function prepare() {
    fetchImpl.mockResolvedValueOnce(Response.json({ code: 0, data: { durl: [{ url: cdn }] } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([9])))
    return { fetchImpl, probe: async () => true, capture: async () => ({ bytes: Buffer.from([8]), startMs: 1000 }) }
  }
  await expect(readBilibiliMedia(media, onlyFrame, model, signal, () => false, prepare()))
    .resolves.toMatchObject([{ receipt: { status: 'captured', code: 'bili_media_model_quota' } }])
  expect(fetchImpl).toHaveBeenCalledTimes(2)
  const deps = prepare()
  fetchImpl.mockResolvedValueOnce(new Response(null, { status: 400 }))
  await expect(readBilibiliMedia(media, onlyFrame, model, signal, () => true, deps))
    .resolves.toMatchObject([{ receipt: { status: 'dispatched', code: 'bili_media_model_rejected_format' } }])
})

it('uses independent media endpoints and Gemini native inline audio without posting to the daily model', async () => {
  const gemini = { ...model, protocol: 'gemini' as const, baseUrl: 'https://fixture.example/v1beta', modelName: 'vision-unused' }
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ code: 0, data: { durl: [{ url: cdn }] } }))
    .mockResolvedValueOnce(new Response(new Uint8Array([3])))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '合成画面。' } }] }))
    .mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ thought: true, text: '忽略草稿' }, { text: '合成音频。' }] } }] }))
  const results = await readBilibiliMedia(media, settings, { frame: model, audio: gemini }, signal, () => true, {
    fetchImpl, probe: async () => true, capture: async (_source, kind) => ({
      bytes: Buffer.from([9]), startMs: kind === 'frame' ? 1000 : 0, ...(kind === 'audio' ? { endMs: 1212 } : {}),
    }),
  })
  expect(results.map(result => result.text)).toEqual(['合成画面。', '合成音频。'])
  const [url, options] = fetchImpl.mock.calls.at(-1)!
  expect(String(url)).toBe('https://fixture.example/v1beta/models/synthetic-asr:generateContent')
  expect(new Headers(options?.headers).get('x-goog-api-key')).toBe('synthetic-key')
  expect(JSON.parse(String(options?.body)).contents[0].parts[1]).toEqual({ inlineData: { mimeType: 'audio/wav', data: 'CQ==' } })
})
