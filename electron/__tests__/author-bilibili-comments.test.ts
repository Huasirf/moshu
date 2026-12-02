import { describe, expect, it, vi } from 'vitest'
import { identifyBilibiliHotCommentVideo, readBilibiliDanmaku, readBilibiliHotComments } from '../services/author-bilibili-comments'

const input = { bvid: 'BV1xx411c7mD', part: 2, cid: 202 }

describe('public Bilibili danmaku', () => {
  it('uses a single anonymous request and returns only positions and bounded anonymous text', async () => {
    const entries = Array.from({ length: 20 }, (_, i) =>
      `<d p="${i}.125,1,25,16777215,1,0,author-hash,456">${i ? '下一句' : '先问&amp;再说&#xFF01;'}</d>`).join('')
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      '<?xml version="1.0" encoding="UTF-8"?><i><chatid>202</chatid>' + entries + '</i>',
      { headers: { 'content-type': 'text/xml' } },
    ))
    const result = await readBilibiliDanmaku(input, { fetchImpl })
    expect(fetchImpl).toHaveBeenCalledOnce()
    const [url, init] = fetchImpl.mock.calls[0]
    expect(String(url)).toBe('https://api.bilibili.com/x/v1/dm/list.so?oid=202')
    expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' })
    expect(new Headers(init?.headers).has('cookie')).toBe(false)
    expect(result).toMatchObject({ status: 'partial', fetchedCount: 20 })
    expect(result.entries).toHaveLength(8)
    expect(result.entries[0]).toEqual({ atMs: 125, text: '先问&再说！' })
    expect(JSON.stringify(result)).not.toContain('author-hash')
  })

  it('keeps empty, blocked, malformed and mismatched parts distinct', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('<i><chatid>202</chatid></i>'))
      .mockResolvedValueOnce(new Response('', { status: 412 }))
      .mockResolvedValueOnce(new Response('<!DOCTYPE i SYSTEM "https://example.com/external"><i></i>'))
      .mockResolvedValueOnce(new Response('<i><chatid>999</chatid></i>'))
      .mockResolvedValueOnce(new Response(' '.repeat(1_000_100)))
    await expect(readBilibiliDanmaku(input, { fetchImpl })).resolves.toMatchObject({ status: 'empty' })
    for (const code of ['bili_danmaku_blocked', 'bili_danmaku_invalid_response', 'bili_danmaku_part_changed', 'bili_danmaku_response_too_large']) {
      await expect(readBilibiliDanmaku(input, { fetchImpl })).resolves.toMatchObject({ status: 'unavailable', code, entries: [] })
    }
    const controller = new AbortController()
    controller.abort()
    await expect(readBilibiliDanmaku(input, { fetchImpl, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchImpl).toHaveBeenCalledTimes(5)
  })
})

describe('public Bilibili hot comments', () => {
  it('verifies the video ID and returns only bounded anonymous top-level popular comments', async () => {
    const identity = { bvid: input.bvid, aid: 101 }
    const reply = { oid: identity.aid, type: 1, root: 0, parent: 0, member: { uname: '示例作者', mid: 'internal-id' } }
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ code: 0, data: { ...identity, title: '交接片段', owner: { name: '作者账号' } } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { replies: [
        { ...reply, content: { message: '用递本子的动作收尾很自然。' } },
        { ...reply, content: { message: '@甲网友 刚刚看到' } },
        { ...reply, member: { uname: '第二位作者' }, content: { message: '示例作者自己说过。' } },
        { ...reply, parent: 9, content: { message: '隐藏的二级回复' } },
        { ...reply, oid: 7, content: { message: '另一个视频' } },
        { ...reply, content: { message: '先对照原件。'.repeat(30) } },
      ] } }))
    const metadata = await identifyBilibiliHotCommentVideo(identity, { fetchImpl })
    expect(metadata).toEqual({ status: 'ready', aid: 101, title: '交接片段' })
    const sample = await readBilibiliHotComments(identity, { fetchImpl })
    expect(sample).toMatchObject({ status: 'partial', fetchedCount: 6 })
    expect(sample.entries).toHaveLength(2)
    expect(sample.entries[0]).toBe('用递本子的动作收尾很自然。')
    expect(sample.entries[1]).toHaveLength(120)
    expect(JSON.stringify(sample)).not.toMatch(/示例作者|internal-id|甲网友|二级回复|另一个视频/)
    expect(String(fetchImpl.mock.calls[0][0])).toBe('https://api.bilibili.com/x/web-interface/view?bvid=' + input.bvid)
    expect(String(fetchImpl.mock.calls[1][0])).toBe('https://api.bilibili.com/x/v2/reply?type=1&oid=101&sort=2&pn=1&ps=8')
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' })
      expect(new Headers(init?.headers).has('cookie')).toBe(false)
    }
  })

  it('distinguishes mismatched metadata, anonymous blocking, malformed response and empty sample', async () => {
    const identity = { bvid: input.bvid, aid: 101 }
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ code: 0, data: { ...identity, bvid: 'BV2xx411c7mD' } }))
      .mockResolvedValueOnce(new Response('', { status: 412 }))
      .mockResolvedValueOnce(new Response('<html>Login</html>'))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { replies: null } }))
    await expect(identifyBilibiliHotCommentVideo(identity, { fetchImpl })).resolves.toEqual({
      status: 'unavailable', code: 'bili_hot_comments_video_identity_mismatch',
    })
    for (const code of ['bili_hot_comments_blocked', 'bili_hot_comments_invalid_response']) {
      await expect(readBilibiliHotComments(identity, { fetchImpl })).resolves.toMatchObject({ status: 'unavailable', code, entries: [] })
    }
    await expect(readBilibiliHotComments(identity, { fetchImpl })).resolves.toEqual({ status: 'empty', entries: [], fetchedCount: 0 })
  })
})
