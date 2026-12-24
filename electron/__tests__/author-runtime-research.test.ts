import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthorRuntimeService, defaultAuthorRuntime } from '../services/author-runtime-service'
import { AuthorResearchService, type AuthorResearchOptions } from '../services/author-research-service'
import { defaultAuthorAutonomy } from '../services/author-online-activity'
import { AuthorConversationRepository } from '../repositories/author-conversation-repository'
import { selectBilibiliVideos } from '../services/author-bilibili-study'
import type { BilibiliSubtitleInput, BilibiliSubtitleResult } from '../services/author-bilibili-subtitles'

const receipt = {
  ok: true,
  receipt: {
    version: 1, createdAt: '2025-01-01T00:00:00.000Z',
    sources: [{
      kind: 'web', source: 'https://example.com/', status: 'partial' as const,
      coverage: { read: ['heading'], unread: ['body'] }, evidence: [{ locator: 'title', text: 'Example' }],
      gaps: ['body'], error: null,
    }],
  },
}

const studyReceipt = {
  ...receipt, receipt: { ...receipt.receipt, sources: [{ ...receipt.receipt.sources[0],
    source: 'https://example.com/article?token=private', evidence: [
      { locator: 'title', text: 'Reading study fixture' },
      { locator: 'paragraph 2', text: 'A reported procedure distinguishes two roles.' },
    ],
  }] },
}
const validSummary = JSON.stringify({ findings: [{
  sourceId: 'source-1', quote: 'distinguishes two roles', observation: '来源报告了两种职责。', writingUse: '考虑谁先报告，以及谁作决定。',
}] })

describe('author network and research', () => {
  let directory: string
  let db: Database.Database
  let runtime: AuthorRuntimeService
  let research: AuthorResearchService | undefined
  const { revision: _revision, ...defaults } = defaultAuthorRuntime
  const read = vi.fn(async () => receipt)
  const search = vi.fn(async () => ['https://example.com/', 'https://example.com/', 'http://example.com/'])
  const autonomousSchedule = {
    kind: 'autonomous' as const, topic: '自主试学', interests: ['写作节奏', '人物对白'], dailyTime: '09:00', enabled: true,
  }

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'moshu-runtime-test-'))
    db = new Database(':memory:')
    runtime = new AuthorRuntimeService(db, { configPath: join(directory, 'runtime.json'), read, search, searchConfigured: () => true })
    read.mockClear()
    search.mockClear()
  })

  afterEach(() => {
    research?.close()
    research = undefined
    runtime.close()
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  it('keeps the provided P2 media receipt, capture state and learning summary distinct', async () => {
    const sourceUrl = 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2'
    const saveFindings = vi.fn(() => ['media-reference'])
    const summarize = vi.fn<NonNullable<AuthorResearchOptions['summarize']>>(async ({ sources }) =>
      JSON.stringify({ findings: [{ sourceId: sources[0].sourceId, quote: '开始交接时有人先拿出工具箱',
        observation: '我喜欢工具箱提前提示了交接这件事。', category: 'favorite_plot' }] }))
    const readVideoMedia: NonNullable<AuthorResearchOptions['readVideoMedia']> = async (input, _signal, reserve, report) => {
      expect(input).toEqual({ bvid: 'BV1xx411c7mD', part: 2, cid: 202 })
      const evidence = { kind: 'frame' as const, part: 2, cid: 202, startMs: 1000, locator: '采样帧 · P2 · CID 202 · 1000 ms' }
      report({ ...evidence, status: 'captured' })
      expect(reserve('frame')).toBe(true)
      report({ ...evidence, status: 'dispatched', dispatchedAt: 100 })
      return [{ receipt: { ...evidence, status: 'returned', dispatchedAt: 100, returnedAt: 101, model: 'fixture-vision' },
        text: '镜头显示开始交接时有人先拿出工具箱。' }]
    }
    research = new AuthorResearchService(db, runtime, () => [], {
      summarize, saveFindings, enabledVideoMedia: () => ['frame'], readVideoMedia,
      readVideoSubtitles: async () => ({ status: 'unavailable', code: 'bili_subtitle_no_track', bvid: 'BV1xx411c7mD', part: 2, cid: 202, cues: [] }),
    })
    const result = research.studyVideo({ sourceUrl: sourceUrl + '&token=private', requestId: 'read-p2' })
    expect(result.status).toBe('started')
    await vi.waitFor(() => expect(research?.activityDetail(result.activityId!)?.status).toBe('completed'))
    expect(research.studyVideo({ sourceUrl, requestId: 'read-p2' })).toEqual(result)
    const detail = research.activityDetail(result.activityId!)!
    expect(detail.events.filter(event => event.type === 'source' && event.media)).toHaveLength(3)
    expect(research.visitsPage({ activityId: result.activityId }).items).toMatchObject([{
      url: sourceUrl, discovery: { origin: 'provided' },
      subtitle: { part: 2, cid: 202, code: 'bili_subtitle_no_track', cueCount: 0 },
      media: [{ part: 2, cid: 202, status: 'returned', dispatchedAt: 100, returnedAt: 101, model: 'fixture-vision' }],
      model: { inputs: [{ kind: 'bilibili_frame', fragmentCount: 1 }] },
    }])
    expect(summarize).toHaveBeenCalledOnce()
    expect(saveFindings).toHaveBeenCalledWith(expect.any(String), [expect.objectContaining({
      evidenceKind: 'bilibili_frame', sourceUrl, evidenceVerified: true, category: 'favorite_plot',
    })], result.activityId)
    expect(JSON.stringify(detail)).not.toContain('token=private')
  })

  it('honors config CAS, quota and read policy, with a redacted activity summary', async () => {
    expect(runtime.state().settings.webAccess).toBe('link_only')
    runtime.update({ expectedRevision: 0, settings: { ...defaults, dailyLimit: 1, sources: ['web'] } })
    expect(() => runtime.update({ expectedRevision: 0, settings: defaults })).toThrow('AUTHOR_RUNTIME_REVISION_CONFLICT')
    const signal = new AbortController().signal
    await expect(runtime.read('https://www.bilibili.com/video/BV1xx411c7mD', signal)).rejects.toThrow('AUTHOR_NETWORK_NOT_ALLOWED')
    await runtime.read('https://example.com/?token=private', signal)
    await expect(runtime.read('https://example.com/', signal)).rejects.toThrow('AUTHOR_NETWORK_QUOTA')
    expect(runtime.activity().map(row => row.status)).toEqual(['blocked', 'partial', 'blocked'])
    expect(JSON.stringify(runtime.activity())).not.toContain('private')
    expect(runtime.state().quotaUsed).toBe(1)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('runs bounded user-directed research, preserves partial coverage and uses schedule revisions', async () => {
    const save = vi.fn(() => ['ref-1'])
    research = new AuthorResearchService(db, runtime, save)
    expect(() => research?.start({ topic: 'weather' })).toThrow('AUTHOR_NETWORK_NOT_ALLOWED')
    runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
    research.saveSchedule({ topic: 'weather', dailyTime: '09:00', enabled: true })
    const [schedule] = research.list().schedules
    expect(schedule.nextAt).toBeTypeOf('number')
    expect(() => research?.saveSchedule({ ...schedule, expectedRevision: 0 })).toThrow('AUTHOR_RESEARCH_REVISION_CONFLICT')
    research.start({ scheduleId: schedule.id })
    await vi.waitFor(() => expect(research?.list().receipts[0].status).toBe('partial'))
    expect(research.list().receipts[0]).toMatchObject({ referenceIds: ['ref-1'], readCount: 1, unreadCount: 1 })
    expect(search).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledTimes(1)
    research.removeSchedule(schedule.id, schedule.revision)
    expect(research.list().schedules).toEqual([])
  })

  it('shares the local Bocha monthly budget between health checks and research', async () => {
    vi.stubEnv('BRAVE_SEARCH_API_KEY', undefined)
    vi.stubEnv('BOCHA_SEARCH_API_KEY', 'fixture-only')
    try {
      let now = Date.parse('2026-11-22T04:00:00Z')
      runtime.close()
      runtime = new AuthorRuntimeService(db, { configPath: join(directory, 'runtime.json'), search, now: () => now })
      db.prepare(`WITH RECURSIVE counts(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM counts WHERE n < 899)
        INSERT INTO author_runtime_activity (pluginId, action, status, at, host, quotaDay)
        SELECT 'search', 'search', 'ok', ?, 'api.bochaai.com', '2026-11-21' FROM counts`).run(now - 86_400_000)
      const signal = new AbortController().signal
      await runtime.search('fixed fixture', signal, 'check')
      expect(runtime.state().searchBudget).toEqual({ provider: 'bocha', used: 900, limit: 900 })
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'search' } })
      await expect(runtime.search('manual fixture', signal)).rejects.toThrow('AUTHOR_SEARCH_MONTHLY_QUOTA')
      expect(search).toHaveBeenCalledTimes(1)
      now = Date.parse('2026-11-30T16:00:00Z')
      expect(runtime.state().searchBudget?.used).toBe(0)
      await runtime.search('new month fixture', signal)
      expect(search).toHaveBeenCalledTimes(2)
    } finally { vi.unstubAllEnvs() }
  })

  it('runs a scheduled minute once and records an interruption on shutdown', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
      search.mockImplementationOnce(() => new Promise(resolve => {
        setTimeout(() => resolve([]), 70_000)
      }))
      research = new AuthorResearchService(db, runtime, () => [])
      research.saveSchedule({ topic: '天气资料', dailyTime: '09:00', enabled: true })
      expect(() => research?.saveSchedule({ topic: '营业时刻', dailyTime: '09:00', enabled: true })).toThrow('AUTHOR_RESEARCH_TIME_CONFLICT')
      await vi.advanceTimersByTimeAsync(16_000)
      expect(research.list().receipts[0]?.status).toBe('running')
      research.close()
      research = new AuthorResearchService(db, runtime, () => [])
      expect(research.list().receipts[0]?.status).toBe('interrupted')
      await vi.advanceTimersByTimeAsync(65_000)
      expect(research.list().receipts).toHaveLength(1)
      expect(search).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('researches one authorized interest per day, summarizes actual evidence, and keeps provenance and quota receipts', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
      const searchResults = ['https://www.bilibili.com/video/BV1xx411c7mD', 'https://example.com/article',
        'https://example.org/a', 'https://example.net/b', 'https://iana.org/c']
      search.mockResolvedValueOnce(searchResults).mockResolvedValueOnce(searchResults)
      for (let index = 0; index < 6; index++) read.mockResolvedValueOnce(studyReceipt)
      const save = vi.fn(() => ['study-candidate'])
      const summarize = vi.fn(async () => validSummary)
      const rawSave = vi.fn(() => ['raw-candidate'])
      research = new AuthorResearchService(db, runtime, rawSave, { summarize, saveFindings: save })
      expect(research.list().schedules).toEqual([])
      research.saveSchedule(autonomousSchedule)
      await vi.advanceTimersByTimeAsync(16_000)
      expect(search.mock.calls).toHaveLength(1)
      expect(search).toHaveBeenNthCalledWith(1, '写作节奏', expect.any(AbortSignal), expect.any(String))
      expect(read).toHaveBeenCalledTimes(3)
      expect(read).toHaveBeenNthCalledWith(1, { url: 'https://example.com/article' }, expect.any(Object))
      expect(summarize).toHaveBeenCalledWith({
        topic: '写作节奏',
        sources: [1, 2, 3].map(n => ({ sourceId: `source-${n}`, kind: 'web', coverage: 'partial',
          locator: 'paragraph 2', text: 'A reported procedure distinguishes two roles.' })),
      }, expect.any(AbortSignal))
      const [run] = research.list().receipts
      expect(run).toMatchObject({ kind: 'autonomous', status: 'partial', referenceIds: ['study-candidate'],
        findings: [{ sourceUrl: 'https://example.com/article', locator: 'paragraph 2', coverage: 'partial', evidenceVerified: true }] })
      expect(JSON.stringify(run)).not.toContain('token=private')
      expect(runtime.activity().map(item => item.researchRunId)).toEqual(Array(4).fill(run.id))
      expect(research.list().autonomousBudget).toEqual({ queriesToday: 1, queriesThisMonth: 1 })
      expect(research.start({ scheduleId: research.list().schedules[0].id })).toBeNull()
      expect(rawSave).not.toHaveBeenCalled()
      vi.setSystemTime(new Date('2026-07-03T00:59:50Z'))
      await vi.advanceTimersByTimeAsync(16_000)
      expect(search).toHaveBeenNthCalledWith(2, '人物对白', expect.any(AbortSignal), expect.any(String))
      expect(research.list().autonomousBudget).toEqual({ queriesToday: 1, queriesThisMonth: 2 })
    } finally { vi.useRealTimers() }
  })

  it('does not publish an unsupported citation or reuse a verified daily search slot', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T01:10:00Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
      read.mockResolvedValueOnce(studyReceipt)
      const save = vi.fn(() => ['unexpected'])
      const summarize = vi.fn(async () => validSummary.replace('source-1', 'source-99'))
      research = new AuthorResearchService(db, runtime, () => [], { summarize, saveFindings: save })
      research.saveSchedule(autonomousSchedule)
      const [schedule] = research.list().schedules
      research.start({ scheduleId: schedule.id })
      await vi.advanceTimersByTimeAsync(0)
      expect(research.list().receipts[0]).toMatchObject({ status: 'failed', code: 'AUTHOR_RESEARCH_INVALID_SUMMARY',
        readCount: 1, referenceIds: [] })
      expect(save).not.toHaveBeenCalled()
      research.removeSchedule(schedule.id, schedule.revision)
      research.saveSchedule(autonomousSchedule)
      research.start({ scheduleId: research.list().schedules[0].id })
      await vi.advanceTimersByTimeAsync(0)
      expect(research.list().receipts.some(run => run.status === 'skipped' && run.code === 'AUTHOR_AUTONOMOUS_DAILY_QUOTA')).toBe(true)
      expect(search).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('canonicalizes public BV parts and rejects redirects, non-video pages and malformed coordinates', () => {
    const bvid = 'BV1xx411c7mD'
    expect(selectBilibiliVideos([
      `https://m.bilibili.com/video/${bvid}/?spm_id_from=tracking&p=2`,
      `https://bilibili.com/video/${bvid}?p=2#unknown`,
      `https://www.bilibili.com/video/${bvid}?p=1`,
      `https://www.bilibili.com/video/${bvid}/`,
      `https://www.bilibili.com/video/${bvid}?p=0`,
      `https://www.bilibili.com/video/${bvid}?p=1&p=2`,
      `https://www.bilibili.com.evil.example/video/${bvid}/`,
      `https://space.bilibili.com/video/${bvid}/`,
      `https://www.bilibili.com@evil.example/video/${bvid}/`,
      `https://www.bilibili.com:8443/video/${bvid}/`,
      `https://www.bilibili.com/read/${bvid}/`,
      'https://b23.tv/abcdef',
    ])).toEqual([
      { url: `https://www.bilibili.com/video/${bvid}/?p=2`, input: { bvid, part: 2 } },
      { url: `https://www.bilibili.com/video/${bvid}/`, input: { bvid, part: 1 } },
    ])
  })

  it.each([false, true])('uses a single quota slot and only verified timed subtitles (account opt-in %s)', async useBilibiliAccount => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai', sources: ['bilibili'] } })
      const noTrack = 'BV1xx411c7mD'
      const hasTrack = 'BV1xx411c7mE'
      const cueText = '工具交接时先由新人复核表格。'
      const results = [
        `https://www.bilibili.com/video/${noTrack}/?spm_id_from=private`,
        `https://www.bilibili.com/video/${noTrack}`,
        'https://example.com/page',
        `https://m.bilibili.com/video/${hasTrack}/?p=2`,
        'https://www.bilibili.com/video/BV1xx411c7mF/',
      ]
      search.mockResolvedValueOnce(results).mockResolvedValueOnce(results.slice(0, 4))
      const readVideoSubtitles = vi.fn(async ({ bvid, part }: BilibiliSubtitleInput): Promise<BilibiliSubtitleResult> =>
        bvid === noTrack ? { status: 'unavailable', bvid, part, cid: 101, cues: [], code: 'bili_subtitle_no_track' } :
          { status: 'partial', bvid, part, cid: 202, language: 'ai-zh', kind: 'ai',
            cues: [{ startMs: 1_125, endMs: 2_700, text: cueText }], code: 'bili_subtitle_bounded' })
      const summarize = vi.fn(async () => JSON.stringify({ findings: [
        { sourceId: 'source-1', quote: '新人复核表格', observation: '字幕描述由新人复核。' },
        { sourceId: 'source-1', quote: '画面证明它是一张红色表格', observation: '伪造视觉信息。' },
      ] }))
      const saveFindings = vi.fn(() => ['candidate'])
      const saveOriginal = vi.fn(() => [])
      research = new AuthorResearchService(db, runtime, saveOriginal, { summarize, saveFindings, readVideoSubtitles })
      research.saveSchedule({ ...autonomousSchedule, medium: 'bilibili', useBilibiliAccount })
      await vi.advanceTimersByTimeAsync(16_000)
      expect(search).toHaveBeenCalledExactlyOnceWith('写作节奏 site:bilibili.com', expect.any(AbortSignal), expect.any(String))
      expect(readVideoSubtitles.mock.calls).toHaveLength(2)
      expect(readVideoSubtitles).toHaveBeenNthCalledWith(1, { bvid: noTrack, part: 1 }, useBilibiliAccount, expect.any(AbortSignal))
      expect(readVideoSubtitles).toHaveBeenNthCalledWith(2, { bvid: hasTrack, part: 2 }, useBilibiliAccount, expect.any(AbortSignal))
      expect(read).not.toHaveBeenCalled()
      expect(saveOriginal).not.toHaveBeenCalled()
      expect(summarize).toHaveBeenCalledExactlyOnceWith({ topic: '写作节奏', sources: [{
        sourceId: 'source-1', kind: 'bilibili_subtitle', coverage: 'partial', text: cueText,
        locator: '字幕 · P2 · CID 202 · ai-zh · 0:01.125–0:02.700',
      }] }, expect.any(AbortSignal))
      const [run] = research.list().receipts
      expect(run).toMatchObject({ medium: 'bilibili', status: 'partial', readCount: 1, unreadCount: 2, referenceIds: ['candidate'],
        sources: [
          { sourceUrl: `https://www.bilibili.com/video/${noTrack}/`, subtitle: { cid: 101, part: 1, cueCount: 0, code: 'bili_subtitle_no_track' } },
          { sourceUrl: `https://www.bilibili.com/video/${hasTrack}/?p=2`, subtitle: { cid: 202, part: 2,
            language: 'ai-zh', kind: 'ai', cueCount: 1, startMs: 1_125, endMs: 2_700 } },
        ],
        findings: [{ evidenceVerified: true, evidenceKind: 'bilibili_subtitle' }],
      })
      expect(JSON.stringify(run)).not.toMatch(/private|伪造视觉|工具交接时/)
      expect(saveFindings).toHaveBeenCalledOnce()
      expect(runtime.activity().map(item => [item.action, item.researchRunId]))
        .toEqual([['autonomous-subtitles', run.id], ['autonomous-subtitles', run.id], ['autonomous-search', run.id]])
      expect(research.list().autonomousBudget?.queriesToday).toBe(1)

      vi.setSystemTime(new Date('2026-07-03T00:59:50Z'))
      await vi.advanceTimersByTimeAsync(16_000)
      expect(research.list().receipts[0]).toMatchObject({ status: 'skipped', code: 'AUTHOR_RESEARCH_NO_NEW_VIDEO' })
      expect(readVideoSubtitles.mock.calls).toHaveLength(2)
      expect(research.list().autonomousBudget?.queriesThisMonth).toBe(2)
    } finally { vi.useRealTimers() }
  })

  it('requires video permission before charging search and skips when it is revoked', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai', sources: ['web'] } })
      const readVideoSubtitles = vi.fn()
      const summarize = vi.fn()
      research = new AuthorResearchService(db, runtime, () => [], { summarize, saveFindings: () => [], readVideoSubtitles })
      expect(() => research!.saveSchedule({ ...autonomousSchedule, useBilibiliAccount: true })).toThrow('AUTHOR_RESEARCH_INVALID_SCHEDULE')
      research.saveSchedule({ ...autonomousSchedule, medium: 'bilibili' })
      await vi.advanceTimersByTimeAsync(16_000)
      expect(research.list().receipts[0]).toMatchObject({ status: 'skipped', code: 'AUTHOR_RESEARCH_BILIBILI_DISABLED' })
      expect(search).not.toHaveBeenCalled()
      expect(readVideoSubtitles).not.toHaveBeenCalled()
      expect(summarize).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('cancels the pending summary when the opted-in account disconnects', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
      search.mockResolvedValueOnce(['https://www.bilibili.com/video/BV1xx411c7mD/'])
      const readVideoSubtitles = vi.fn(async ({ bvid, part }: BilibiliSubtitleInput): Promise<BilibiliSubtitleResult> =>
        ({ status: 'ready', bvid, part, cid: 12, language: 'zh', kind: 'manual',
          cues: [{ startMs: 500, endMs: 2000, text: '此处为字幕的真实证据。' }] }))
      let resolveSummary = (_text: string) => {}
      const summarize = vi.fn(() => new Promise<string>(resolve => { resolveSummary = resolve }))
      const saveFindings = vi.fn(() => ['candidate'])
      research = new AuthorResearchService(db, runtime, () => [], { summarize, saveFindings, readVideoSubtitles })
      research.saveSchedule({ ...autonomousSchedule, medium: 'bilibili', useBilibiliAccount: true })
      await vi.advanceTimersByTimeAsync(16_000)
      expect(summarize).toHaveBeenCalledOnce()
      research.accountDisconnected()
      resolveSummary(JSON.stringify({ findings: [{ sourceId: 'source-1', quote: '字幕的真实证据', observation: '已读证据' }] }))
      await vi.advanceTimersByTimeAsync(0)
      expect(research.list().receipts[0]).toMatchObject({ status: 'cancelled', code: 'bili_account_changed', referenceIds: [] })
      expect(saveFindings).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('alternates explicitly enabled video and web study while sharing the daily budget', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
      search.mockResolvedValueOnce(['https://www.bilibili.com/video/BV1xx411c7mD/']).mockResolvedValueOnce(['https://example.com/article'])
      read.mockResolvedValueOnce(studyReceipt)
      const readVideoSubtitles = vi.fn(async ({ bvid, part }: BilibiliSubtitleInput): Promise<BilibiliSubtitleResult> =>
        ({ status: 'ready', bvid, part, cid: 12, language: 'zh', kind: 'manual',
          cues: [{ startMs: 500, endMs: 2000, text: '此处为字幕的真实证据。' }] }))
      research = new AuthorResearchService(db, runtime, () => [], {
        summarize: async () => '{"findings":[]}', saveFindings: () => [], readVideoSubtitles,
      })
      research.saveSchedule({ ...autonomousSchedule, medium: 'alternate' })
      await vi.advanceTimersByTimeAsync(16_000)
      expect(research.list().receipts[0]).toMatchObject({ status: 'completed', medium: 'bilibili' })
      vi.setSystemTime(new Date('2026-07-03T00:59:50Z'))
      await vi.advanceTimersByTimeAsync(16_000)
      expect(research.list().receipts[0]).toMatchObject({ status: 'partial', medium: 'web' })
      expect(readVideoSubtitles).toHaveBeenCalledOnce()
      expect(read).toHaveBeenCalledOnce()
      expect(research.list().autonomousBudget).toEqual({ queriesToday: 1, queriesThisMonth: 2 })
    } finally { vi.useRealTimers() }
  })

  it.each([
    { observations: [{ sourceId: 'source-1', quote: 'distinguishes two roles', observation: '来源报告了两种职责。' }], saves: 1 },
    { observations: [], saves: 0 },
  ])('accepts leisure research without requiring a writing suggestion or a saved observation', async ({ observations, saves }) => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
      read.mockResolvedValueOnce(studyReceipt)
      const saveFindings = vi.fn(() => ['reading-note'])
      research = new AuthorResearchService(db, runtime, () => [], {
        summarize: async () => JSON.stringify({ findings: observations }),
        saveFindings,
      })
      research.saveSchedule(autonomousSchedule)
      await vi.advanceTimersByTimeAsync(16_000)
      const [run] = research.list().receipts
      expect(run).toMatchObject({ status: 'partial', code: null, readCount: 1, referenceIds: saves ? ['reading-note'] : [] })
      expect(run.findings).toHaveLength(saves)
      expect(run.findings[0]?.writingUse).toBeUndefined()
      expect(saveFindings).toHaveBeenCalledTimes(saves)
    } finally { vi.useRealTimers() }
  })

  it('allows a local study slot with web access off, leaves the foreground alone, and only handles one slot per day', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'off', timeZone: 'Asia/Shanghai' } })
      let busy = true
      const study = vi.fn(async () => true)
      research = new AuthorResearchService(db, runtime, () => [], { foregroundBusy: () => busy, localStudy: study })
      await vi.advanceTimersByTimeAsync(16_000)
      expect(study).not.toHaveBeenCalled()
      busy = false
      await vi.advanceTimersByTimeAsync(120_000)
      expect(study).toHaveBeenCalledTimes(1)
      expect(study).toHaveBeenCalledWith({ day: '2026-07-02', time: '09:01' }, expect.any(AbortSignal))
      expect(search).not.toHaveBeenCalled()
      expect(runtime.state().quotaUsed).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('aborts a running local study when the scheduler closes', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      let runningSignal: AbortSignal | undefined
      research = new AuthorResearchService(db, runtime, () => [], {
        localStudy: (_slot, signal) => {
          runningSignal = signal
          return new Promise(resolve => signal.addEventListener('abort', () => resolve(false), { once: true }))
        },
      })
      await vi.advanceTimersByTimeAsync(16_000)
      expect(runningSignal?.aborted).toBe(false)
      research.close()
      expect(runningSignal?.aborted).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('tolerates late lifecycle events after closing the scheduler and its database', () => {
    research = new AuthorResearchService(db, runtime, () => [])
    research.close()
    runtime.close()
    db.close()

    expect(research.lifecycle({ online: true, suspended: false })).toMatchObject({
      online: false, suspended: true, activeId: null, nextAt: null,
    })
    expect(research.lifecycle({ online: false, suspended: true })).toMatchObject({ online: false, suspended: true })
    expect(() => research?.close()).not.toThrow()
  })

  it.each(['resolve', 'reject'] as const)('leaves a free reading activity interrupted when its reader settles late (%s)', async outcome => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T01:00:00Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'off', timeZone: 'Asia/Shanghai' } })
      type ReadResult = { sourceId: string; title: string; ordinal: number }
      let resolveRead!: (result: ReadResult) => void
      let rejectRead!: (error: Error) => void
      const readResult = new Promise<ReadResult>((resolve, reject) => {
        resolveRead = resolve
        rejectRead = reject
      })
      const localStudy = vi.fn((_slot, _signal: AbortSignal) => readResult)
      research = new AuthorResearchService(db, runtime, () => [], { online: () => true, hasLocalStudy: () => true, localStudy })
      const { revision: _revision, ...policy } = defaultAuthorAutonomy
      research.updateAutonomy({ expectedRevision: 0, policy: { ...policy, enabled: true } })
      await vi.advanceTimersByTimeAsync(11 * 60_000)

      expect(localStudy).toHaveBeenCalledOnce()
      const signal = localStudy.mock.calls[0][1]
      const [activity] = research.activityPage({ kind: 'reading' }).items
      expect(activity).toMatchObject({ status: 'running' })
      research.close()
      expect(signal.aborted).toBe(true)
      expect(db.prepare('SELECT status, code FROM author_activity_runs WHERE id = ?').get(activity.id))
        .toEqual({ status: 'interrupted', code: 'interrupted' })
      runtime.close()
      db.close()

      if (outcome === 'resolve') resolveRead({ sourceId: 'book-1', title: '测试书', ordinal: 1 })
      else rejectRead(new Error('reader_finished_late'))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(localStudy).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it.each(['schedule', 'free'] as const)('discards a delayed research summary after closing (%s)', async trigger => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai',
        sources: ['web'] } })
      search.mockResolvedValueOnce(['https://example.com/article'])
      read.mockResolvedValueOnce(studyReceipt)
      let resolveSummary!: (summary: string) => void
      const summaryResult = new Promise<string>(resolve => { resolveSummary = resolve })
      const summarize = vi.fn((_input, _signal: AbortSignal) => summaryResult)
      const saveFindings = vi.fn(() => ['unexpected'])
      research = new AuthorResearchService(db, runtime, () => [], {
        interests: () => ['夜班交接'], summarize, saveFindings,
      })
      if (trigger === 'schedule') research.saveSchedule(autonomousSchedule)
      else {
        const { revision: _revision, ...policy } = defaultAuthorAutonomy
        research.updateAutonomy({ expectedRevision: 0, policy: { ...policy, enabled: true, watchBilibili: false } })
      }
      await vi.advanceTimersByTimeAsync(trigger === 'schedule' ? 16_000 : 11 * 60_000)

      expect(summarize).toHaveBeenCalledOnce()
      const signal = summarize.mock.calls[0][1]
      const [activity] = research.activityPage({ kind: 'web' }).items
      expect(activity).toMatchObject({ status: 'running', trigger })
      research.close()
      expect(signal.aborted).toBe(true)
      expect(db.prepare('SELECT status, code FROM author_activity_runs WHERE id = ?').get(activity.id))
        .toEqual({ status: 'interrupted', code: 'interrupted' })
      runtime.close()
      db.close()

      resolveSummary(validSummary)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(saveFindings).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('prioritizes a due web schedule and allows foreground research to stop local study', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
      let runningSignal: AbortSignal | undefined
      const study = vi.fn((_slot, signal: AbortSignal) => {
        runningSignal = signal
        return new Promise<boolean>(resolve => signal.addEventListener('abort', () => resolve(false), { once: true }))
      })
      research = new AuthorResearchService(db, runtime, () => [], { localStudy: study })
      research.saveSchedule({ topic: '预定的查询', dailyTime: '09:00', enabled: true })
      await vi.advanceTimersByTimeAsync(16_000)
      expect(search).toHaveBeenCalledTimes(1)
      expect(study).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(study).toHaveBeenCalledTimes(1)
      expect(runningSignal?.aborted).toBe(false)
      research.start({ topic: '临时查询' })
      expect(runningSignal?.aborted).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(search).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  it('drops an in-flight summary when its plan is paused', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T01:10:00Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
      read.mockResolvedValueOnce(studyReceipt)
      let release = (_value: string) => {}
      const summarize = vi.fn(() => new Promise<string>(resolve => { release = resolve }))
      const save = vi.fn(() => ['unexpected'])
      research = new AuthorResearchService(db, runtime, () => [], { summarize, saveFindings: save })
      research.saveSchedule(autonomousSchedule)
      const [schedule] = research.list().schedules
      research.start({ scheduleId: schedule.id })
      await vi.advanceTimersByTimeAsync(0)
      expect(summarize).toHaveBeenCalled()
      research.saveSchedule({ ...schedule, expectedRevision: schedule.revision, enabled: false })
      release(validSummary)
      await vi.advanceTimersByTimeAsync(0)
      expect(research.list().receipts[0]).toMatchObject({ status: 'cancelled', code: 'AUTHOR_RESEARCH_PLAN_CHANGED', referenceIds: [] })
      expect(save).not.toHaveBeenCalled()
      expect(() => research?.start({ scheduleId: schedule.id })).toThrow('AUTHOR_RESEARCH_PLAN_PAUSED')
    } finally { vi.useRealTimers() }
  })

  it('runs an enabled idle activity and records query, source coverage and saved evidence', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T01:00:00Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai',
        sources: ['web'] } })
      search.mockResolvedValueOnce(['https://example.com/article?token=private'])
      read.mockResolvedValueOnce(studyReceipt)
      const summarize = vi.fn(async () => validSummary)
      const save = vi.fn(() => ['memory-1'])
      research = new AuthorResearchService(db, runtime, () => [], {
        online: () => true, interests: () => ['夜班交接'], hasLocalStudy: () => false,
        summarize, saveFindings: save,
      })
      const { revision: _revision, ...policy } = defaultAuthorAutonomy
      research.updateAutonomy({ expectedRevision: 0, policy: { ...policy, enabled: true, searchWeb: true,
        watchBilibili: false, dailyTasks: 2, dailyModelCalls: 3 } })
      await vi.advanceTimersByTimeAsync(11 * 60_000)
      expect(search).toHaveBeenCalledOnce()
      expect(read).toHaveBeenCalledOnce()
      expect(summarize).toHaveBeenCalledOnce()
      expect(save).toHaveBeenCalledOnce()
      const [activity] = research.activityPage({ limit: 10 }).items
      expect(activity).toMatchObject({ kind: 'web', trigger: 'free', status: 'completed' })
      const events = research.activityDetail(activity.id)!.events
      expect(events.map(event => event.type)).toEqual(expect.arrayContaining(['decision', 'query', 'discovered', 'open', 'source', 'saved']))
      expect(JSON.stringify(events)).not.toContain('token=private')
      expect(research.autonomyState().used).toMatchObject({ tasks: 1, modelCalls: 1 })
    } finally { vi.useRealTimers() }
  })

  function enableChoiceRound(options: AuthorResearchOptions, limits: { dailyModelCalls?: number; searchWeb?: boolean } = {}) {
    vi.setSystemTime(new Date('2026-07-02T01:00:00Z'))
    runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai',
      sources: ['web'] } })
    const localStudy = vi.fn(async () => true)
    const reflect = vi.fn(async () => '我想多留意角色说话的节奏。')
    const summarize = vi.fn(async () => validSummary)
    research = new AuthorResearchService(db, runtime, () => [], {
      interests: () => ['接班对白', 'Cookie: fixture-secret', '纸船的结尾'],
      localStudy, reflect, summarize, saveFindings: () => ['fixture-note'], ...options,
    })
    const { revision: _revision, ...policy } = defaultAuthorAutonomy
    research.updateAutonomy({ expectedRevision: 0, policy: {
      ...policy, enabled: true, searchWeb: true, readBooks: true, watchBilibili: false, dailyTasks: 3, dailyModelCalls: 2, ...limits,
    } })
    return { localStudy, summarize, reflect, service: research }
  }

  it('lets the daily model choose between permitted sources and charges choice and reading separately', async () => {
    vi.useFakeTimers()
    try {
      const chooseActivity = vi.fn<NonNullable<AuthorResearchOptions['chooseActivity']>>(async () => '{"action":"web"}')
      const { service, localStudy, summarize } = enableChoiceRound({ chooseActivity })
      search.mockResolvedValueOnce(['https://example.com/article'])
      read.mockResolvedValueOnce(studyReceipt)
      await vi.advanceTimersByTimeAsync(11 * 60_000)
      expect(chooseActivity).toHaveBeenCalledWith({ choices: ['reading', 'web', 'reflection', 'rest'],
        interests: ['接班对白', '纸船的结尾'], topic: '接班对白' }, expect.any(AbortSignal))
      expect(chooseActivity).toHaveBeenCalledOnce()
      expect(localStudy).not.toHaveBeenCalled()
      expect(search).toHaveBeenCalledOnce()
      expect(summarize).toHaveBeenCalledOnce()
      expect(service.autonomyState().used).toMatchObject({ tasks: 1, modelCalls: 2, readingUnits: 0, videos: 0 })
      const [run] = service.activityPage({}).items
      expect(run).toMatchObject({ kind: 'web', trigger: 'free', status: 'completed' })
      const detail = service.activityDetail(run.id)!
      expect(detail.events.filter(event => event.type === 'decision').map(event => event.reason)).toEqual([
        '请求日常模型选择回合行动', '核心选择查网页', '按兴趣选择近期较少涉及的主题',
      ])
      expect(detail.events.filter(event => event.type === 'model').map(event => event.phase)).toEqual(['requested', 'returned'])
    } finally { vi.useRealTimers() }
  })

  it.each([
    ['manual', 'share', 'distinguishes two roles', true],
    ['free', 'share', 'distinguishes two roles', true],
    ['free', 'none', 'distinguishes two roles', false],
    ['manual', 'share', 'not present in the observed text', false],
  ])('lets a %s wake browse and validates optional outreach (%s, %s)', async (trigger, kind, quote, delivered) => {
    vi.useFakeTimers()
    try {
      const conversation = new AuthorConversationRepository(db, 'local-author')
      const saveFindings = vi.fn<NonNullable<AuthorResearchOptions['saveFindings']>>(() => ['fixture-note'])
      const chooseActivity = vi.fn(async () => '{"action":"web"}')
      const summarize = vi.fn<NonNullable<AuthorResearchOptions['summarize']>>(async () =>
        JSON.stringify({ findings: [{ ...JSON.parse(validSummary).findings[0], quote }],
          outreach: { kind, findingIndex: 0, text: '我读到了一处有意思的职责区分。' } }))
      const proactiveMessage = vi.fn<NonNullable<AuthorResearchOptions['proactiveMessage']>>(({
        activityId, text, topic, timeZone, evidence, referenceIds,
      }) => {
        return conversation.appendProactive({ activityId, text, topic, timeZone,
          evidence: [{ referenceId: referenceIds[0], locator: evidence?.locator }] },
        { enabled: true, dailyLimit: 2, quietHours: 6 })?.id
      })
      const proactiveMessageCommitted = vi.fn((eventId: string) => {
        expect(conversation.get(eventId)?.text).toBe('我读到了一处有意思的职责区分。')
      })
      const { service } = enableChoiceRound({ chooseActivity, hasLocalStudy: () => false, summarize,
        saveFindings, proactiveMessage, proactiveMessageCommitted })
      search.mockResolvedValueOnce(['https://example.com/article'])
      read.mockResolvedValueOnce(studyReceipt)
      if (trigger === 'manual') {
        const input = { requestId: 'manual-proactive', mode: 'available' as const }
        const wake = service.wake(input)
        expect(wake.status).toBe('started')
        expect(service.wake(input)).toEqual(wake)
      }
      await vi.advanceTimersByTimeAsync(trigger === 'manual' ? 0 : 11 * 60_000)
      const [activity] = service.activityPage({}).items
      expect(chooseActivity).toHaveBeenCalledOnce()
      expect(search).toHaveBeenCalledOnce()
      expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ proactive: true }), expect.any(AbortSignal))
      expect(saveFindings).toHaveBeenCalledWith(expect.any(String), expect.any(Array), activity.id, { suppressLegacyMail: true })
      expect(proactiveMessage).toHaveBeenCalledTimes(Number(delivered))
      expect(proactiveMessageCommitted).toHaveBeenCalledTimes(Number(delivered))
      const messages = conversation.page().events
      expect(messages).toHaveLength(Number(delivered))
      const detail = service.activityDetail(activity.id)!
      expect(detail).toMatchObject({ kind: 'web', trigger, status: 'completed' })
      expect(detail.events.filter(event => event.type === 'message')).toEqual(messages.map(({ id }) => expect.objectContaining({ id })))
    } finally { vi.useRealTimers() }
  })

  it.each(['allowed', 'exhausted', 'revoked'] as const)('offers non-network mail with the final model call only if deliverable (%s)', async policyState => {
    vi.useFakeTimers()
    try {
      const conversation = new AuthorConversationRepository(db, 'local-author')
      const currentPolicy = { enabled: true, dailyLimit: 1, quietHours: 0 }
      if (policyState === 'exhausted') {
        const prior = conversation.appendProactive({
          activityId: 'prior-mail', text: '之前的问候。', evidence: [], timeZone: 'Asia/Shanghai',
          at: Date.parse('2026-07-02T00:30:00Z'),
        }, currentPolicy)
        expect(prior?.id).toBeTruthy()
      }
      const chooseActivity = vi.fn<NonNullable<AuthorResearchOptions['chooseActivity']>>(async () => {
        if (policyState === 'exhausted') return '{"action":"rest"}'
        if (policyState === 'revoked') currentPolicy.enabled = false
        return '{"action":"mail","text":"今天想听你聊聊最近在写什么。"}'
      })
      const proactiveMessage = vi.fn<NonNullable<AuthorResearchOptions['proactiveMessage']>>((input) =>
        conversation.appendProactive({ ...input, evidence: [] }, currentPolicy)?.id)
      const proactiveMessageCommitted = vi.fn()
      const { service, summarize, reflect } = enableChoiceRound({
        chooseActivity, hasLocalStudy: () => false, proactiveMessage, proactiveMessageCommitted,
        canSendProactiveMessage: () => conversation.canAppendProactive('Asia/Shanghai', currentPolicy),
      }, { dailyModelCalls: 1 })
      const wake = service.wake({ requestId: 'mail-no-network' })
      expect(wake.status).toBe('started')
      await vi.advanceTimersByTimeAsync(0)
      expect(search).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
      expect(summarize).not.toHaveBeenCalled()
      expect(service.autonomyState().used).toMatchObject({ tasks: 1, modelCalls: 1 })
      const detail = service.activityDetail(wake.activityId!)!
      if (policyState === 'exhausted') {
        expect(chooseActivity).toHaveBeenCalledWith(expect.objectContaining({ choices: ['rest'] }), expect.any(AbortSignal))
        expect(detail).toMatchObject({ status: 'skipped', code: 'author_chose_rest' })
      } else {
        expect(chooseActivity).toHaveBeenCalledWith(expect.objectContaining({ choices: ['mail', 'rest'] }), expect.any(AbortSignal))
      }
      expect(reflect).not.toHaveBeenCalled()
      if (policyState === 'allowed') {
        expect(proactiveMessage).toHaveBeenCalledOnce()
        expect(proactiveMessageCommitted).toHaveBeenCalledOnce()
        expect(conversation.page().events).toMatchObject([{ activityId: wake.activityId, evidence: [] }])
        expect(detail).toMatchObject({ kind: 'mail', status: 'completed' })
      } else {
        expect(proactiveMessage).not.toHaveBeenCalled()
        expect(proactiveMessageCommitted).not.toHaveBeenCalled()
        expect(conversation.page().events.some(event => event.activityId === wake.activityId)).toBe(false)
        if (policyState === 'revoked') expect(detail).toMatchObject({ kind: 'mail', status: 'skipped', code: 'proactive_mail_unavailable' })
      }
    } finally { vi.useRealTimers() }
  })

  it('does not browse when the model picks an unavailable action outside the activity window', async () => {
    vi.useFakeTimers()
    try {
      const chooseActivity = vi.fn(async () => '{"action":"web"}')
      const proactiveMessage = vi.fn()
      const { service, localStudy, reflect } = enableChoiceRound({ chooseActivity, hasLocalStudy: () => false, proactiveMessage })
      vi.setSystemTime(new Date('2026-07-02T17:00:00Z'))
      const wake = service.wake({ requestId: 'outside-manual-proactive', outsideWindow: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(chooseActivity).toHaveBeenCalledWith(expect.objectContaining({ choices: ['reflection', 'rest'] }), expect.any(AbortSignal))
      expect(localStudy).not.toHaveBeenCalled()
      expect(reflect).not.toHaveBeenCalled()
      expect(search).not.toHaveBeenCalled()
      expect(proactiveMessage).not.toHaveBeenCalled()
      expect(service.activityDetail(wake.activityId!)).toMatchObject({ status: 'skipped', code: 'activity_choice_unavailable' })
    } finally { vi.useRealTimers() }
  })

  it('records a chosen rest without visiting sources, using reading quotas, or immediately trying again', async () => {
    vi.useFakeTimers()
    try {
      const chooseActivity = vi.fn(async () => '{"action":"rest"}')
      const { service, localStudy, summarize, reflect } = enableChoiceRound({ chooseActivity })
      await vi.advanceTimersByTimeAsync(11 * 60_000)
      const [run] = service.activityPage({}).items
      expect(run).toMatchObject({ title: '休息', trigger: 'free', status: 'skipped', code: 'author_chose_rest' })
      expect(service.activityDetail(run.id)?.events.map(event => event.type)).toEqual(['decision', 'decision'])
      expect(service.visitsPage({ activityId: run.id }).items).toEqual([])
      expect(service.autonomyState().used).toEqual({ tasks: 1, modelCalls: 1, readingUnits: 0, videos: 0 })
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(chooseActivity).toHaveBeenCalledOnce()
      expect(search).not.toHaveBeenCalled()
      expect(localStudy).not.toHaveBeenCalled()
      expect(summarize).not.toHaveBeenCalled()
      expect(reflect).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it.each([
    ['unavailable action', async (): Promise<string> => '{"action":"bilibili"}', '模型未返回可用行动，沿用原有活动顺序'],
    ['model failure', async (): Promise<string> => { throw new Error('fixture network error') }, '模型选择失败，沿用原有活动顺序'],
  ] as const)('falls back only once after a choice fails (%s)', async (_label, reply, reason) => {
    vi.useFakeTimers()
    try {
      const chooseActivity = vi.fn(reply)
      const { service, localStudy } = enableChoiceRound({ chooseActivity })
      await vi.advanceTimersByTimeAsync(11 * 60_000)
      expect(chooseActivity).toHaveBeenCalledOnce()
      expect(localStudy).toHaveBeenCalledOnce()
      expect(search).not.toHaveBeenCalled()
      const [run] = service.activityPage({}).items
      expect(run).toMatchObject({ kind: 'reading', status: 'completed' })
      expect(service.activityDetail(run.id)?.events).toContainEqual(expect.objectContaining({ type: 'decision', reason }))
      expect(service.autonomyState().used).toMatchObject({ tasks: 1, modelCalls: 2, readingUnits: 1 })
    } finally { vi.useRealTimers() }
  })

  it.each([{ dailyModelCalls: 1 }, { searchWeb: false }])('keeps the single available study path without calling a selector (%o)', async limits => {
    vi.useFakeTimers()
    try {
      const chooseActivity = vi.fn(async () => '{"action":"rest"}')
      const { service, localStudy } = enableChoiceRound({ chooseActivity }, limits)
      await vi.advanceTimersByTimeAsync(11 * 60_000)
      expect(chooseActivity).not.toHaveBeenCalled()
      expect(localStudy).toHaveBeenCalledOnce()
      expect(service.autonomyState().used).toMatchObject({ tasks: 1, modelCalls: 1, readingUnits: 1 })
    } finally { vi.useRealTimers() }
  })

  it('cancels selector work for foreground writing and ignores a late choice', async () => {
    vi.useFakeTimers()
    try {
      let resolve = (_value: string) => {}
      let receivedSignal: AbortSignal | undefined
      const chooseActivity = vi.fn<NonNullable<AuthorResearchOptions['chooseActivity']>>((_input, signal) => {
        receivedSignal = signal
        return new Promise(done => { resolve = done })
      })
      const { service, localStudy } = enableChoiceRound({ chooseActivity })
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      const id = service.autonomyState().activeId!
      expect(id).toBeTruthy()
      expect(service.wake({ requestId: 'manual-while-choosing', mode: 'reflection' })).toMatchObject({ status: 'busy' })
      service.foregroundStarted()
      await vi.advanceTimersByTimeAsync(0)
      expect(receivedSignal?.aborted).toBe(true)
      expect(service.activityDetail(id)).toMatchObject({ status: 'cancelled', code: 'AUTHOR_RESEARCH_FOREGROUND_BUSY' })
      expect(service.autonomyState().activeId).toBeNull()
      resolve('{"action":"web"}')
      service.foregroundFinished()
      await vi.advanceTimersByTimeAsync(2 * 60_000)
      expect(localStudy).not.toHaveBeenCalled()
      expect(search).not.toHaveBeenCalled()
      expect(chooseActivity).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('uses a manual reflection outside activity hours and preserves the model receipt without visiting sources', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-26T00:00:00Z'))
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'off', timeZone: 'Asia/Shanghai',
        windowStart: '15:00', windowEnd: '17:00' } })
      const reflect = vi.fn(async () => '我想把一段解释留给人物自己完成。')
      research = new AuthorResearchService(db, runtime, () => [], { reflect, summarizerModel: () => 'fixture-daily' })
      const wake = research.wake({ requestId: 'reflection-fixture', outsideWindow: true })
      expect(wake).toMatchObject({ status: 'started', activityId: expect.any(String) })
      await vi.advanceTimersByTimeAsync(100)
      expect(reflect).toHaveBeenCalledOnce()
      expect(search).not.toHaveBeenCalled()
      expect(research.activityDetail(wake.activityId!)).toMatchObject({ kind: 'reflection', status: 'completed',
        events: expect.arrayContaining([{ type: 'reflection', text: '我想把一段解释留给人物自己完成。', model: 'fixture-daily',
          at: expect.any(Number), seq: expect.any(Number) }]) })
      expect(research.autonomyState().used).toMatchObject({ tasks: 1, modelCalls: 1 })
      expect(research.visitsPage({ activityId: wake.activityId }).items).toHaveLength(0)
      expect(research.wake({ requestId: 'reflection-fixture' })).toEqual(wake)
      expect(research.wake({ requestId: 'reflection-due', trigger: 'schedule', outsideWindow: true })).toMatchObject({
        status: 'unavailable', code: 'AUTHOR_RESEARCH_OUTSIDE_WINDOW',
      })
    } finally { vi.useRealTimers() }
  })

  it('wakes once, reads a configured Bilibili part and shows exact model receipt and active note', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-26T09:00:00Z'))
      const url = 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2'
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'link_only', timeZone: 'Asia/Shanghai',
        sources: ['bilibili'] } })
      const cue = { startMs: 2100, endMs: 3700, text: '她翻过签收簿，露出漏签的一格。' }
      const video = vi.fn(async (): Promise<BilibiliSubtitleResult> => ({
        bvid: 'BV1xx411c7mD', part: 2, cid: 202, title: '交接片段', status: 'ready', language: 'zh-CN', cues: [cue],
      }))
      const response = JSON.stringify({ findings: [{ sourceId: 'source-1', quote: '露出漏签的一格',
        observation: '她让对方先自己发现漏签。', question: '来不及时是否该直接提醒？' }] })
      const summarize = vi.fn(async () => response)
      const save = vi.fn(() => ['ref-1'])
      const readVideoDanmaku = vi.fn()
      let referenceStatus = 'active'
      research = new AuthorResearchService(db, runtime, () => [], {
        summarize, summarizerModel: () => 'fixture-deepseek', saveFindings: save, readVideoSubtitles: video, readVideoDanmaku,
        reference: () => ({ title: '喜欢的处理', source: url, status: referenceStatus, abstract: '让人物自己发现漏签。' }),
      })
      const { revision: _revision, ...policy } = defaultAuthorAutonomy
      research.updateAutonomy({ expectedRevision: 0, policy: { ...policy, videoQueue: [url] } })
      const input = { requestId: 'fixture-wake-1' }
      const wake = research.wake(input)
      expect(wake).toMatchObject({ status: 'started', activityId: expect.any(String) })
      expect(research.wake(input)).toEqual(wake)
      await vi.advanceTimersByTimeAsync(100)
      expect(video).toHaveBeenCalledOnce()
      expect(readVideoDanmaku).not.toHaveBeenCalled()
      expect(search).not.toHaveBeenCalled()
      expect(save).toHaveBeenCalledWith(expect.any(String), [expect.objectContaining({
        sourceUrl: url, evidenceVerified: true, question: '来不及时是否该直接提醒？',
      })], wake.activityId)
      expect(research.activityDetail(wake.activityId!)?.status).toBe('completed')
      const [visit] = research.visitsPage({ activityId: wake.activityId }).items
      expect(visit).toMatchObject({ url, title: '交接片段', coverage: 'ok',
        subtitle: { part: 2, cid: 202, cueCount: 1, fetchedCueCount: 1 },
        model: { name: 'fixture-deepseek', requestedAt: expect.any(Number), returnedAt: expect.any(Number), fragmentCount: 1 },
        notes: [{ id: 'ref-1', text: '让人物自己发现漏签。' }],
      })
      referenceStatus = 'rejected'
      expect(research.visitsPage().items[0].notes).toHaveLength(0)
      expect(research.wake({ requestId: 'fixture-wake-2' }).status).toBe('unavailable')
      expect(video).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  it('can study a bounded anonymous danmaku sample even when the verified part has no subtitle track', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-26T09:00:00Z'))
      const url = 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2'
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'link_only', timeZone: 'Asia/Shanghai',
        sources: ['bilibili'] } })
      const readVideoSubtitles = vi.fn(async (): Promise<BilibiliSubtitleResult> =>
        ({ bvid: 'BV1xx411c7mD', part: 2, cid: 202, title: '交接片段', status: 'unavailable', cues: [],
          code: 'bili_subtitle_no_track' }))
      const readVideoDanmaku = vi.fn(async () => ({ status: 'partial' as const, fetchedCount: 16, entries: [
        { atMs: 2100, text: '好一个欲言又止' },
        { atMs: 2200, text: '联系 stranger@example.com' },
      ] }))
      const summarize = vi.fn(async () => JSON.stringify({ findings: [{ sourceId: 'source-1', quote: '好一个欲言又止',
        observation: '有人用“欲言又止”描述看到的情绪。', writingUse: '这份弹幕能证明场景发生过。' }] }))
      const saveFindings = vi.fn<NonNullable<AuthorResearchOptions['saveFindings']>>(() => [])
      research = new AuthorResearchService(db, runtime, () => [], {
        summarize, readVideoSubtitles, readVideoDanmaku, saveFindings,
      })
      const { revision: _revision, ...policy } = defaultAuthorAutonomy
      research.updateAutonomy({ expectedRevision: 0, policy: { ...policy, readDanmaku: true, videoQueue: [url] } })
      const wake = research.wake({ requestId: 'danmaku-fixture' })
      await vi.advanceTimersByTimeAsync(100)
      expect(readVideoDanmaku).toHaveBeenCalledWith({ bvid: 'BV1xx411c7mD', part: 2, cid: 202 }, expect.any(AbortSignal))
      expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ sources: [expect.objectContaining({
        kind: 'bilibili_danmaku', text: '好一个欲言又止',
      })] }), expect.any(AbortSignal))
      const findings = saveFindings.mock.calls[0]?.[1]
      expect(findings).toEqual([expect.objectContaining({ evidenceKind: 'bilibili_danmaku', observation: expect.stringMatching(/^弹幕观感/) })])
      expect(findings?.[0]).not.toHaveProperty('writingUse')
      const [visit] = research.visitsPage({ activityId: wake.activityId }).items
      expect(visit).toMatchObject({
        url, title: '交接片段', subtitle: { part: 2, cueCount: 0, code: 'bili_subtitle_no_track' },
        danmaku: { status: 'partial', cid: 202, fetchedCount: 16, retainedCount: 1, startMs: 2100, endMs: 2100 },
        model: { returnedAt: expect.any(Number), inputs: [{ kind: 'bilibili_danmaku', fragmentCount: 1,
          excerpts: [{ text: '好一个欲言又止', locator: expect.stringContaining('0:02.100') }] }] },
      })
      expect(JSON.stringify(visit)).not.toContain('example.com')
      expect(runtime.activity().map(row => row.action)).toEqual(['autonomous-danmaku', 'autonomous-subtitles'])
    } finally { vi.useRealTimers() }
  })

  it('accounts for public hot comment metadata and sample separately and never treats them as video facts', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-26T09:00:00Z'))
      const url = 'https://www.bilibili.com/video/BV1xx411c7mD/?p=2'
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'link_only', timeZone: 'Asia/Shanghai',
        dailyLimit: 4, sources: ['bilibili'] } })
      const readVideoSubtitles = vi.fn(async (): Promise<BilibiliSubtitleResult> =>
        ({ bvid: 'BV1xx411c7mD', part: 2, status: 'unavailable', cues: [], code: 'bili_subtitle_no_track' }))
      const identifyHotCommentVideo = vi.fn(async () => ({ status: 'ready' as const, aid: 101, title: '交接片段' }))
      const readVideoHotComments = vi.fn(async () => ({ status: 'partial' as const, fetchedCount: 3, entries: ['交班这段有意思。'] }))
      const readVideoDanmaku = vi.fn()
      const summarize = vi.fn(async () => JSON.stringify({ findings: [{ sourceId: 'source-1', quote: '交班这段有意思',
        observation: '观众用“有意思”表达观感。', writingUse: '据此断言情节发生。' }] }))
      const saveFindings = vi.fn<NonNullable<AuthorResearchOptions['saveFindings']>>(() => [])
      research = new AuthorResearchService(db, runtime, () => [], {
        summarize, readVideoSubtitles, readVideoDanmaku, identifyHotCommentVideo, readVideoHotComments, saveFindings,
      })
      const { revision: _revision, ...policy } = defaultAuthorAutonomy
      research.updateAutonomy({ expectedRevision: 0, policy: { ...policy, readHotComments: true, videoQueue: [url] } })
      const wake = research.wake({ requestId: 'hot-comment-fixture' })
      await vi.advanceTimersByTimeAsync(100)
      expect(readVideoDanmaku).not.toHaveBeenCalled()
      expect(identifyHotCommentVideo).toHaveBeenCalledWith({ bvid: 'BV1xx411c7mD' }, expect.any(AbortSignal))
      expect(readVideoHotComments).toHaveBeenCalledWith({ bvid: 'BV1xx411c7mD', aid: 101 }, expect.any(AbortSignal))
      expect(runtime.activity().map(row => row.action)).toEqual([
        'autonomous-hot-comments-sample', 'autonomous-hot-comments-identity', 'autonomous-subtitles',
      ])
      expect(runtime.state().quotaUsed).toBe(3)
      const finding = saveFindings.mock.calls[0]?.[1][0]
      expect(finding).toMatchObject({ evidenceKind: 'bilibili_hot_comment', observation: expect.stringMatching(/^热评观感/),
        locator: expect.stringContaining('全视频'), coverage: 'partial' })
      expect(finding).not.toHaveProperty('writingUse')
      const [visit] = research.visitsPage({ activityId: wake.activityId }).items
      expect(visit).toMatchObject({
        url, title: '交接片段', subtitle: { cueCount: 0 }, hotComments: { status: 'partial', fetchedCount: 3, retainedCount: 1 },
        model: { returnedAt: expect.any(Number), inputs: [{ kind: 'bilibili_hot_comment', fragmentCount: 1,
          excerpts: [{ text: '交班这段有意思。', locator: '公开热评 · 全视频 · #1' }] }] },
      })
      expect(visit.danmaku).toBeUndefined()
    } finally { vi.useRealTimers() }
  })

  it('preserves legacy fixed plans and does not use quota without a configured summarizer', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-07-02T00:59:50Z'))
      db.exec(`CREATE TABLE author_research_schedules (
        id TEXT PRIMARY KEY, topic TEXT NOT NULL, dailyTime TEXT NOT NULL, enabled INTEGER NOT NULL, revision INTEGER NOT NULL
      ); INSERT INTO author_research_schedules VALUES ('legacy', '旧计划', '10:00', 1, 2)`)
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'scheduled', timeZone: 'Asia/Shanghai' } })
      research = new AuthorResearchService(db, runtime, () => [])
      expect(research.list().schedules[0]).toMatchObject({ id: 'legacy', enabled: true, revision: 2, kind: 'fixed', interests: [] })
      research.saveSchedule(autonomousSchedule)
      await vi.advanceTimersByTimeAsync(16_000)
      expect(research.list().receipts[0]).toMatchObject({ status: 'skipped', code: 'AUTHOR_MODEL_NOT_CONFIGURED' })
      expect(search).not.toHaveBeenCalled()
      expect(runtime.state().quotaUsed).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('lets an explicit provider override the default preference for Bocha', async () => {
    vi.stubEnv('BRAVE_SEARCH_API_KEY', 'fixture-brave')
    vi.stubEnv('BOCHA_SEARCH_API_KEY', 'fixture-bocha')
    try {
      runtime.update({ expectedRevision: 0, settings: { ...defaults, webAccess: 'search' } })
      const signal = new AbortController().signal
      await runtime.search('test', signal)
      expect(search).toHaveBeenLastCalledWith('test', expect.any(AbortSignal), 'bocha')
      runtime.update({ expectedRevision: 1, settings: { ...defaults, webAccess: 'search', searchProvider: 'brave' } })
      await runtime.search('test', signal)
      expect(search).toHaveBeenLastCalledWith('test', expect.any(AbortSignal), 'brave')
      expect(runtime.state().searchBudget).toBeUndefined()
    } finally { vi.unstubAllEnvs() }
  })
})
