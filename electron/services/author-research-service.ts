import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  AUTONOMOUS_RESEARCH_LIMITS, type AuthorResearchState, type ResearchFinding, type ResearchKind,
  type ResearchDanmakuReceipt, type ResearchHotCommentsReceipt, type ResearchMedium, type ResearchModelInput, type ResearchReceipt,
  type ResearchSchedule, type ResearchScheduleDraft, type ResearchSourceReceipt,
} from '../../src/shared/author-research'
import { sourceForHost, type AuthorRuntimeService } from './author-runtime-service'
import { validatePublicHttpsUrl } from '../../author-core/reading.mjs'
import { describeVideoStudy, selectBilibiliVideos } from './author-bilibili-study'
import type { BilibiliSubtitleInput, BilibiliSubtitleResult } from './author-bilibili-subtitles'
import type {
  BilibiliDanmakuInput, BilibiliDanmakuResult, BilibiliHotCommentVideo, BilibiliHotCommentsInput, BilibiliHotCommentsResult,
} from './author-bilibili-comments'
import { activityUrl, AuthorOnlineActivity, authorActivityInterval, checkPublicActivityQuery, publicText } from './author-online-activity'
import type {
  AuthorActivityDetail, AuthorActivityEventDraft, AuthorActivityPage, AuthorActivityQuery, AuthorAutonomyPatch,
  AuthorAutonomyState, AuthorFreeActivityAction, AuthorFreeActivityChoiceInput,
} from '../../src/shared/author-research'
import type { AuthorVisitQuery, AuthorWakeInput, AuthorWakeResult } from '../../src/shared/author-life'
import type { ExperienceNote } from '../../src/shared/author-experience'
import { readCraftPractice } from './author-reading-craft'
import type { AuthorManualVideoStudy, ResearchMediaReceipt, VideoDiscoveryInput, VideoDiscoveryResult } from '../../src/shared/author-media-connector'
import type { BilibiliMediaInput, BilibiliMediaResult } from './author-bilibili-media'

type ReadResult = Awaited<ReturnType<AuthorRuntimeService['read']>>
type RunMedium = Exclude<ResearchMedium, 'alternate'>
type ScheduleRow = Omit<ResearchSchedule, 'enabled' | 'nextAt' | 'interests' | 'useBilibiliAccount'> & {
  enabled: number; interests: string; useBilibiliAccount: number
}
type ReceiptRow = Omit<ResearchReceipt, 'referenceIds' | 'findings' | 'sources'> & {
  refs: string
  findings: string
  sources: string
}
type StudySource = {
  sourceId: string
  kind: string
  coverage: 'ok' | 'partial'
  locator: string
  text: string
}
type ObservedSource = StudySource & { sourceUrl: string; visitUrl?: string }
type PublicVideoSample = {
  kind: 'bilibili_danmaku' | 'bilibili_hot_comment' | 'bilibili_frame' | 'bilibili_audio'
  receipt: ResearchSourceReceipt
  fragments: Array<{ locator: string; text: string }>
}
type SelectedVideo = ReturnType<typeof selectBilibiliVideos>[number]
type FreeStudyAction = Exclude<AuthorFreeActivityAction, 'rest' | 'mail'>
type FreeActivityFallback = FreeStudyAction | 'rest'
type FreeActivityChoice = { action: 'mail'; text: string } | { action: FreeActivityFallback }

export interface AuthorResearchOptions {
  canSummarize?: () => boolean
  summarizerModel?: () => string | null | undefined
  summarize?: (input: { topic: string; sources: StudySource[]; proactive?: true }, signal: AbortSignal) => Promise<string>
  reflect?: (input: { topic: string }, signal: AbortSignal) => Promise<string>
  chooseActivity?: (input: AuthorFreeActivityChoiceInput, signal: AbortSignal) => Promise<string>
  saveFindings?: (topic: string, findings: ResearchFinding[], activityId?: string,
    delivery?: { suppressLegacyMail: true }) => string[]
  canSendProactiveMessage?: () => boolean
  proactiveMessage?: (input: {
    activityId: string; topic: string; timeZone: string; text: string; evidence?: ResearchFinding; referenceIds: string[]
  }) => string | undefined
  proactiveMessageCommitted?: (eventId: string) => void
  reference?: (id: string) => { title: string; source?: string; abstract: string; locator?: string; status: string } | null | undefined
  readingNote?: (id: string) => ExperienceNote | undefined
  readVideoSubtitles?: (input: BilibiliSubtitleInput, useAccount: boolean, signal: AbortSignal) => Promise<BilibiliSubtitleResult>
  readVideoDanmaku?: (input: BilibiliDanmakuInput, signal: AbortSignal) => Promise<BilibiliDanmakuResult>
  identifyHotCommentVideo?: (input: { bvid: string }, signal: AbortSignal) => Promise<BilibiliHotCommentVideo>
  readVideoHotComments?: (input: BilibiliHotCommentsInput, signal: AbortSignal) => Promise<BilibiliHotCommentsResult>
  canDiscoverVideos?: () => boolean
  discoverVideos?: (input: VideoDiscoveryInput, signal: AbortSignal) => Promise<VideoDiscoveryResult>
  enabledVideoMedia?: () => ResearchMediaReceipt['kind'][]
  readVideoMedia?: (input: BilibiliMediaInput, signal: AbortSignal, reserve: (kind: ResearchMediaReceipt['kind']) => boolean,
    report: (receipt: ResearchMediaReceipt) => void) => Promise<BilibiliMediaResult[]>
  foregroundBusy?: () => boolean
  /** Starts a configured local study slot and deduplicates its durable receipt. */
  localStudy?: (slot: { day: string; time: string; activityId?: string; free?: boolean; outsideWindow?: boolean }, signal: AbortSignal) =>
    Promise<boolean | null | { sourceId?: string; title?: string; ordinal?: number; chapterTitle?: string; locator?: string; [key: string]: unknown }>
  online?: () => boolean
  hasExtra?: (resource: 'search' | 'video' | 'reading' | 'model', day: string, target?: string) => boolean
  consumeExtra?: (resource: 'search' | 'video' | 'reading' | 'model', day: string, target?: string, operationId?: string, at?: number) => boolean
  interests?: () => string[]
  hasLocalStudy?: () => boolean
  resourceNeeded?: (input: { resource: 'search' | 'video' | 'reading' | 'model'; topic: string; target?: string; activityId?: string }) => void
  proposeWork?: (topic: string, activityId: string) => boolean
}
const hhmm = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const researchMedia: ResearchMedium[] = ['web', 'bilibili', 'alternate']
const retryVideoAfterMs = 7 * 86_400_000
const stepKey = (prefix: string, key: string) => prefix + ':' + createHash('sha256').update(key).digest('hex')
const windowIncludes = (time: string, start: string, end: string) => start <= end
  ? time >= start && time <= end
  : time >= start || time <= end
const hasControlCharacter = (text: string) => Array.from(text).some(character => {
  const code = character.charCodeAt(0)
  return code < 32 || code === 127
})
const isBilibiliEvidence = (kind: string): kind is NonNullable<ResearchFinding['evidenceKind']> =>
  kind === 'bilibili_subtitle' || kind === 'bilibili_danmaku' || kind === 'bilibili_hot_comment' ||
  kind === 'bilibili_frame' || kind === 'bilibili_audio'
const isAudienceEvidence = (kind?: string) => kind === 'bilibili_danmaku' || kind === 'bilibili_hot_comment'
const freeActionLabels: Record<AuthorFreeActivityAction, string> = {
  reading: '读书', bilibili: '看视频', web: '查网页', reflection: '反思', writing: '写一段样章', mail: '写给你的消息', rest: '休息',
}

function proactiveText(value: unknown) {
  return typeof value === 'string' && value.length <= 700 &&
    !hasControlCharacter(value) && !/(?:https?|file):\/\//iu.test(value) ? publicText(value, 700) : ''
}

function parseFreeActivityChoice(text: string, choices: AuthorFreeActivityAction[]): FreeActivityChoice | undefined {
  if (typeof text !== 'string' || text.length > 1200) return undefined
  try {
    const value: unknown = JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''))
    if (!value || typeof value !== 'object' || !('action' in value)) return undefined
    const action = choices.find(choice => choice === value.action)
    if (action === 'mail' && 'text' in value && Object.keys(value).length === 2) {
      const message = proactiveText(value.text)
      return message ? { action, text: message } : undefined
    }
    return action && action !== 'mail' && Object.keys(value).length === 1 ? { action } : undefined
  } catch { return undefined }
}

function timeSlot(at: number, timeZone: string) {
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' })
  const parts = formatter.formatToParts(at)
  const get = (type: string) => parts.find(part => part.type === type)?.value
  return { day: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` }
}

function nextTime(at: number, dailyTime: string, timeZone: string, consumedDay?: string) {
  const start = Math.floor(at / 60_000) * 60_000 + 60_000
  const local = timeSlot(at, timeZone)
  const localMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3))
  const firstOffset = (localMinutes(dailyTime) - localMinutes(local.time) + 1439) % 1440
  for (const delta of [-60, -30, 0, 30, 60, 1380, 1410, 1440, 1470, 1500]) {
    const candidate = start + (firstOffset + delta) * 60_000
    if (candidate < start) continue
    const slot = timeSlot(candidate, timeZone)
    if (slot.time === dailyTime && slot.day !== consumedDay) return candidate
  }
  return null
}

function cleanTopic(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 180 ||
    Array.from(value).some(character => character.charCodeAt(0) < 32)) {
    throw new Error('AUTHOR_RESEARCH_INVALID_TOPIC')
  }
  return value.trim()
}

function cleanInterests(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > AUTONOMOUS_RESEARCH_LIMITS.interests) {
    throw new Error('AUTHOR_RESEARCH_INVALID_INTERESTS')
  }
  return [...new Set(value.map(item => cleanTopic(item).normalize('NFC')))]
}

function sourceUrl(raw: string) {
  const url = validatePublicHttpsUrl(raw)
  const identityParams = [...url.searchParams].filter(([key, value]) =>
    ['id', 'article', 'doc', 'page'].includes(key) && /^[a-zA-Z0-9_-]{1,64}$/.test(value))
  url.hash = ''
  url.search = ''
  for (const [key, value] of identityParams) url.searchParams.append(key, value)
  return url.href
}

function readSummary(text: string, allEvidence: ObservedSource[]) {
  let parsed: { findings?: unknown; outreach?: { kind?: unknown; findingIndex?: unknown; text?: unknown } }
  try { parsed = JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, '')) }
  catch { throw new Error('AUTHOR_RESEARCH_INVALID_SUMMARY') }
  if (!Array.isArray(parsed?.findings) || parsed.findings.length > 3) {
    throw new Error('AUTHOR_RESEARCH_INVALID_SUMMARY')
  }
  let outreach: { text: string; evidence: ResearchFinding } | undefined
  const findings = parsed.findings.flatMap((item, index): ResearchFinding[] => {
    const source = allEvidence.find(entry => entry.sourceId === item?.sourceId)
    const observation: unknown = item?.observation
    const writingUse: unknown = item?.writingUse ?? ''
    if (!source || typeof observation !== 'string' || typeof writingUse !== 'string' ||
      !observation.trim() || observation.length > 240 || writingUse.length > 140 ||
      Array.from(observation + writingUse).some(character => {
        const code = character.charCodeAt(0)
        return code < 32 && character !== '\n' && character !== '\t'
      })) {
      throw new Error('AUTHOR_RESEARCH_INVALID_SUMMARY')
    }
    const { sourceId, sourceUrl, locator, coverage } = source
    const quote = typeof item.quote === 'string' ? item.quote.trim() : ''
    const evidenceKind = isBilibiliEvidence(source.kind) ? source.kind : undefined
    const audience = isAudienceEvidence(evidenceKind)
    const evidenceVerified = quote.length >= (evidenceKind ? 4 : 8) && quote.length <= 120 && source.text.includes(quote)
    if (evidenceKind && !evidenceVerified) return []
    const recordedObservation = audience ? publicText(observation, 230) : observation.trim()
    if (!recordedObservation) return []
    const question = typeof item.question === 'string' ? item.question.trim() : ''
    const groundedQuestion = evidenceVerified && question.length <= 140 && /[？?]$/u.test(question) &&
      !hasControlCharacter(question) ? question : undefined
    const next = typeof item.reportNext === 'string' ? item.reportNext.trim() : ''
    const reportNext = evidenceVerified && !groundedQuestion && next && next.length <= 140 &&
      !hasControlCharacter(next) ? next : undefined
    const category = item.category
    const categorized = evidenceVerified && (
      category === 'expression' || (!audience && (category === 'favorite_plot' || category === 'technique'))
    )
    const craft = evidenceVerified && !audience && item.uncertain !== true && !/^(?:猜测|推测|可能)/u.test(recordedObservation)
      ? readCraftPractice(item.craft, [source.text]) : undefined
    const quoteOffset = craft ? source.text.indexOf(quote) : -1
    const lineStart = quoteOffset < 0 ? undefined : (source.text.slice(0, quoteOffset).match(/\n/g)?.length ?? 0) + 1
    const craftEvidence = craft && lineStart !== undefined ? {
      ordinal: 1, chapterTitle: '', start: quoteOffset, end: quoteOffset + quote.length,
      startLine: lineStart, endLine: lineStart + (quote.match(/\n/g)?.length ?? 0), quote,
    } : undefined
    const finding: ResearchFinding = { sourceId, sourceUrl, locator, coverage,
      observation: audience ? (evidenceKind === 'bilibili_danmaku' ? '弹幕观感：' : '热评观感：') + recordedObservation :
        recordedObservation, evidenceVerified,
      ...(evidenceKind ? { evidenceKind } : {}),
      ...(categorized ? { category } : {}),
      ...(craft ? { craft, craftQuote: quote } : {}),
      ...(craftEvidence ? { craftEvidence } : {}),
      ...(groundedQuestion ? { question: groundedQuestion } : {}),
      ...(reportNext ? { reportNext } : {}),
      ...(!audience && writingUse.trim() ? { writingUse: writingUse.trim() } : {}) }
    const selection = parsed.outreach
    if (evidenceVerified && selection?.kind === 'share' && selection.findingIndex === index) {
      const message = proactiveText(selection.text)
      if (message) outreach = { text: message, evidence: finding }
    }
    return [finding]
  })
  return { findings, outreach }
}

export class AuthorResearchService {
  private active?: {
    id: string
    controller: AbortController
    scheduleId: string | null
    policyRevision: number
    usesBilibiliAccount: boolean
    autonomyRevision?: number
  }
  private readonly timer: ReturnType<typeof setInterval>
  private lastMinute = Math.floor(Date.now() / 60_000)
  private localStudyController?: AbortController
  private freeActivityId?: string
  private localStudyDay?: string
  private closed = false
  private online = true
  private suspended = false
  private foreground = false
  private readonly activityStore: AuthorOnlineActivity

  constructor(
    private readonly db: Database.Database,
    private readonly runtime: AuthorRuntimeService,
    private readonly saveReceipt: (result: ReadResult) => string[],
    private readonly options: AuthorResearchOptions = {},
  ) {
    this.activityStore = new AuthorOnlineActivity(db)
    db.exec(`CREATE TABLE IF NOT EXISTS author_research_schedules (
      id TEXT PRIMARY KEY, topic TEXT NOT NULL, dailyTime TEXT NOT NULL,
      enabled INTEGER NOT NULL, revision INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'fixed',
      interests TEXT NOT NULL DEFAULT '[]', medium TEXT NOT NULL DEFAULT 'web', useBilibiliAccount INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS author_research_runs (
      id TEXT PRIMARY KEY, scheduleId TEXT, slot TEXT, topic TEXT NOT NULL, status TEXT NOT NULL,
      at INTEGER NOT NULL, readCount INTEGER NOT NULL DEFAULT 0, unreadCount INTEGER NOT NULL DEFAULT 0,
      refs TEXT NOT NULL DEFAULT '[]', code TEXT, kind TEXT NOT NULL DEFAULT 'fixed',
      findings TEXT NOT NULL DEFAULT '[]', sources TEXT NOT NULL DEFAULT '[]', medium TEXT NOT NULL DEFAULT 'web', UNIQUE(scheduleId, slot)
    );
    UPDATE author_research_runs SET status = 'interrupted', code = 'interrupted' WHERE status = 'running';`)
    const tables = [
      ['author_research_schedules', { kind: "TEXT NOT NULL DEFAULT 'fixed'", interests: "TEXT NOT NULL DEFAULT '[]'",
        medium: "TEXT NOT NULL DEFAULT 'web'", useBilibiliAccount: 'INTEGER NOT NULL DEFAULT 0' }],
      ['author_research_runs', { kind: "TEXT NOT NULL DEFAULT 'fixed'", findings: "TEXT NOT NULL DEFAULT '[]'",
        sources: "TEXT NOT NULL DEFAULT '[]'", medium: "TEXT NOT NULL DEFAULT 'web'" }],
    ] as const
    for (const [table, definitions] of tables) {
      const columns = new Set((db.pragma(`table_info(${table})`) as Array<{ name: string }>).map(column => column.name))
      for (const [name, definition] of Object.entries(definitions)) {
        if (!columns.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
      }
    }
    this.activityStore.interrupt()
    this.activityStore.prune(Date.now())
    this.timer = setInterval(() => this.tick(), 15_000)
    this.timer.unref()
  }

  autonomyState(): AuthorAutonomyState {
    if (this.closed) {
      const settings = this.runtime.settings()
      const { day } = timeSlot(Date.now(), settings.timeZone)
      return {
        policy: this.activityStore.settings().policy, online: false, suspended: true,
        activeId: null, nextAt: null, day,
        used: { tasks: 0, readingUnits: 0, videos: 0, modelCalls: 0 },
        searchBudget: { queriesToday: 0, queriesThisMonth: 0 },
      }
    }
    const now = Date.now()
    const settings = this.runtime.settings()
    const { day } = timeSlot(now, settings.timeZone)
    const store = this.activityStore.settings()
    const used = this.activityStore.used(day)
    return {
      policy: store.policy,
      online: this.online && Boolean(this.options.online?.() ?? true),
      suspended: this.suspended,
      activeId: this.active?.id ?? this.freeActivityId ?? null,
      nextAt: store.nextAt,
      day,
      used,
      searchBudget: this.runtime.autonomousBudget(settings),
    }
  }

  updateAutonomy(input: AuthorAutonomyPatch) {
    if (this.closed) throw new Error('AUTHOR_RESEARCH_CLOSED')
    this.activityStore.update(input, Date.now())
    if (this.freeActivityId) {
      this.localStudyController?.abort(new Error('AUTHOR_RESEARCH_POLICY_CHANGED'))
      if (this.active?.id === this.freeActivityId) this.active.controller.abort(new Error('AUTHOR_RESEARCH_POLICY_CHANGED'))
    }
    if (this.active?.autonomyRevision !== undefined) this.active.controller.abort(new Error('AUTHOR_RESEARCH_POLICY_CHANGED'))
    this.tick()
    return this.autonomyState()
  }

  activityPage(input?: AuthorActivityQuery): AuthorActivityPage {
    return this.activityStore.page(input)
  }

  activityDetail(id: string): AuthorActivityDetail | null {
    return this.activityStore.detail(id)
  }

  visitsPage(input?: AuthorVisitQuery) {
    return this.activityStore.visits(input, this.options.reference, this.options.readingNote)
  }

  redactReadingSource(sourceId: string) {
    this.activityStore.redactReadingSource(sourceId)
  }

  wake(input: AuthorWakeInput): AuthorWakeResult {
    if (!input || typeof input.requestId !== 'string' || !/^[\w.:-]{1,160}$/.test(input.requestId)) {
      throw new Error('AUTHOR_WAKE_INVALID_REQUEST')
    }
    const id = stepKey('wake', input.requestId)
    if (this.activityStore.detail(id)) return { status: 'started', activityId: id }
    const settings = this.runtime.settings()
    return this.tryFreeActivity(timeSlot(Date.now(), settings.timeZone), id, input)
  }

  private async summarize(id: string, topic: string, observed: ObservedSource[], signal: AbortSignal, proactive = false) {
    const grouped = new Map<string, ObservedSource[]>()
    for (const item of observed) {
      const url = item.visitUrl ?? item.sourceUrl
      grouped.set(url, [...(grouped.get(url) ?? []), item])
    }
    const name = this.options.summarizerModel?.() ?? undefined
    const record = (phase: 'requested' | 'returned') => {
      for (const [url, fragments] of grouped) {
        const perKind = new Map<ResearchModelInput['kind'], ObservedSource[]>()
        for (const fragment of fragments) {
          const kind = isBilibiliEvidence(fragment.kind) ? fragment.kind : 'web'
          perKind.set(kind, [...(perKind.get(kind) ?? []), fragment])
        }
        const inputs: ResearchModelInput[] = [...perKind].map(([kind, items]) => ({
          kind, locators: items.map(item => item.locator), fragmentCount: items.length,
          ...((isAudienceEvidence(kind) || kind === 'bilibili_frame' || kind === 'bilibili_audio') && phase === 'requested' ? {
            excerpts: items.map(({ locator, text }) => ({ locator, text })),
          } : {}),
        }))
        this.activityStore.append(id, stepKey('model-' + phase, url), { type: 'model', phase, name, url,
          locators: fragments.map(fragment => fragment.locator), fragmentCount: fragments.length, inputs })
      }
    }
    signal.throwIfAborted()
    record('requested')
    const reply = await this.options.summarize!({
      topic,
      sources: observed.map(({ sourceUrl: _url, visitUrl: _visit, ...item }) => item),
      ...(proactive ? { proactive: true } : {}),
    }, signal)
    signal.throwIfAborted()
    record('returned')
    return reply
  }

  private async findVideoLinks(id: string, topic: string, settings: ReturnType<AuthorRuntimeService['settings']>,
    signal: AbortSignal, fallback: () => Promise<string[]>, check: () => void) {
    if (this.options.canDiscoverVideos?.() && this.options.discoverVideos) {
      const recent = this.db.prepare(`SELECT json_extract(content, '$.url')
        FROM author_activity_events WHERE json_extract(content, '$.type') = 'source'
        AND json_extract(content, '$.subtitle.bvid') IS NOT NULL ORDER BY at DESC LIMIT 1`).pluck().get()
      const prior = typeof recent === 'string' ? selectBilibiliVideos([recent])[0] : undefined
      const attempts: VideoDiscoveryInput[] = [{ origin: 'search', topic: checkPublicActivityQuery(topic) },
        ...(prior ? [{ origin: 'related' as const, bvid: prior.input.bvid }] : []), { origin: 'home' }]
      for (const input of attempts) {
        let result: VideoDiscoveryResult
        try {
          result = await this.runtime.discoverBilibiliVideos(input.origin, signal, settings,
            active => this.options.discoverVideos!(input, active), id)
        } catch (error) {
          result = { origin: input.origin, urls: [], code: error instanceof Error ? error.message : 'bili_discovery_failed' }
        }
        check()
        if (result.code) this.activityStore.append(id, 'discovery-' + input.origin, { type: 'decision',
          reason: `B 站${input.origin === 'home' ? '首页' : input.origin === 'related' ? '相关视频' : '站内搜索'} · ${result.code}` })
        const urls = selectBilibiliVideos(result.urls).filter(video => !this.seenVideo(video.url)).map(video => video.url)
        for (const url of urls.slice(0, 8)) this.activityStore.append(id, stepKey('found', url), {
          type: 'discovered', url, origin: input.origin, ...(input.origin === 'related' ? { fromUrl: prior?.url } : {}),
        })
        if (urls.length) return urls
      }
    }
    return fallback()
  }

  private discoverPageLinks(id: string, page: string, links: string[] | undefined, urls: string[], maximum: number) {
    for (const raw of links ?? []) {
      const url = activityUrl(raw)
      if (!url || url === page) continue
      this.activityStore.append(id, stepKey('found', url), { type: 'discovered', url, origin: 'page', fromUrl: page })
      if (urls.length < maximum && !urls.some(value => activityUrl(value) === url) && sourceForHost(new URL(url).hostname) === 'web') {
        urls.push(url)
      }
    }
  }

  private async readMediaSamples(id: string, video: SelectedVideo, subtitle: BilibiliSubtitleResult | undefined,
    settings: ReturnType<AuthorRuntimeService['settings']>, signal: AbortSignal, day: string, dailyModelCalls: number, check: () => void) {
    const kinds = this.options.enabledVideoMedia?.() ?? []
    if (!kinds.length || !this.options.readVideoMedia) return []
    const cid = subtitle?.part === video.input.part && subtitle.bvid === video.input.bvid ? subtitle.cid : undefined
    const report = (receipt: ResearchMediaReceipt) => {
      this.activityStore.append(id, stepKey('media', [video.url, receipt.kind, receipt.status, receipt.code].join(':')), {
        type: 'source', url: video.url, title: subtitle?.title, coverage: receipt.status === 'unavailable' ? 'failed' : 'partial',
        locators: receipt.locator ? [receipt.locator] : [], media: receipt, code: receipt.code,
      })
    }
    let results: BilibiliMediaResult[]
    try {
      results = await this.runtime.readBilibiliMedia(signal, settings, active =>
        this.options.readVideoMedia!({ ...video.input, cid }, active, kind => {
          check()
          // Keep a model call available for the source-based learning summary.
          return this.reserveAutonomy(id + ':media:' + kind + ':' + video.url, 'modelCalls', day,
            Date.now(), dailyModelCalls - 1)
        }, report), id)
    } catch (error) {
      const code = error instanceof Error && /^[\w]{1,80}$/.test(error.message) ? error.message : 'bili_media_failed'
      results = kinds.map(kind => ({ receipt: { kind, status: 'unavailable', part: video.input.part, cid, code } }))
    }
    for (const item of results) report(item.receipt)
    check()
    return results.map(({ receipt: media, text }): PublicVideoSample => ({
      kind: media.kind === 'frame' ? 'bilibili_frame' : 'bilibili_audio',
      receipt: { sourceUrl: video.url, title: subtitle?.title, coverage: 'partial', media, locators: media.locator ? [media.locator] : [] },
      fragments: text && media.locator && media.status === 'returned' ? [{ text, locator: media.locator }] : [],
    }))
  }

  private reserveAutonomy(operationId: string, resource: 'readingUnits' | 'modelCalls' | 'videos', day: string, at: number,
    limit: number, target?: string) {
    const budgetResource = resource === 'readingUnits' ? 'reading' : resource === 'videos' ? 'video' : 'model'
    return this.activityStore.reserve(operationId, resource, day, at, limit, () =>
      Boolean(this.options.consumeExtra?.(budgetResource, day, target, operationId, at)))
  }

  private async readDanmaku(id: string, video: SelectedVideo, subtitle: BilibiliSubtitleResult | undefined,
    settings: ReturnType<AuthorRuntimeService['settings']>, signal: AbortSignal, check: () => void): Promise<PublicVideoSample> {
    check()
    const part = video.input.part
    const verified = subtitle?.bvid === video.input.bvid && subtitle.part === part &&
      Number.isSafeInteger(subtitle.cid) && (subtitle.cid ?? 0) > 0
    let code: string | undefined = verified ? undefined : 'bili_danmaku_no_verified_part'
    let result: BilibiliDanmakuResult | undefined
    if (verified) {
      try {
        result = await this.runtime.readBilibiliDanmaku(signal, settings, active =>
          this.options.readVideoDanmaku!({ bvid: video.input.bvid, part, cid: subtitle!.cid! }, active), id)
      } catch (error) {
        code = error instanceof Error && /^[\w]{1,80}$/.test(error.message) ? error.message : 'bili_danmaku_network'
      }
      check()
    }
    const entries = (result?.entries ?? []).flatMap(entry => {
      const text = publicText(entry.text, 120)
      return text ? [{ atMs: entry.atMs, text }] : []
    })
    const danmaku: ResearchDanmakuReceipt = {
      status: entries.length ? 'partial' : result?.status === 'empty' || result?.status === 'partial' ? 'empty' : 'unavailable',
      part, ...(verified ? { cid: subtitle!.cid } : {}), fetchedCount: result?.fetchedCount ?? 0,
      retainedCount: entries.length,
      ...(entries.length ? { startMs: entries[0].atMs, endMs: entries.at(-1)!.atMs } : {}),
      code: result?.code ?? code ?? (!entries.length ? 'bili_danmaku_no_public_excerpt' : undefined),
    }
    const fragments = entries.map(({ atMs, text }, index) => {
      const seconds = Math.floor(atMs / 1000)
      const at = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + '.' + String(atMs % 1000).padStart(3, '0')
      return { locator: `公开弹幕 · P${part} · CID ${danmaku.cid} · ${at} · #${index + 1}`, text }
    })
    const receipt: ResearchSourceReceipt = { sourceUrl: video.url, title: subtitle?.title, coverage: 'partial',
      locators: fragments.map(fragment => fragment.locator), danmaku }
    this.activityStore.append(id, stepKey('danmaku', video.url), {
      type: 'source', url: video.url, title: subtitle?.title, coverage: danmaku.status === 'unavailable' ? 'failed' : 'partial',
      locators: receipt.locators, danmaku, code: danmaku.code,
    })
    return { kind: 'bilibili_danmaku', receipt, fragments }
  }

  private async readHotComments(id: string, video: SelectedVideo, settings: ReturnType<AuthorRuntimeService['settings']>,
    signal: AbortSignal, check: () => void): Promise<PublicVideoSample> {
    const { bvid } = video.input
    let title: string | undefined
    let result: BilibiliHotCommentsResult
    check()
    try {
      const identity = await this.runtime.readBilibiliHotComments(signal, settings, active =>
        this.options.identifyHotCommentVideo!({ bvid }, active), id, 'identity')
      check()
      if (identity.status === 'ready') {
        title = publicText(identity.title, 180)
        result = await this.runtime.readBilibiliHotComments(signal, settings, active =>
          this.options.readVideoHotComments!({ bvid, aid: identity.aid }, active), id, 'sample')
      } else result = { status: 'unavailable', fetchedCount: 0, entries: [], code: identity.code }
    } catch (error) {
      result = { status: 'unavailable', fetchedCount: 0, entries: [],
        code: error instanceof Error && /^[\w]{1,80}$/.test(error.message) ? error.message : 'bili_hot_comments_network' }
    }
    check()
    const comments: NonNullable<ResearchHotCommentsReceipt['comments']> = []
    const fragments = result.entries.flatMap((raw, index) => {
      const text = publicText(raw, 120)
      if (!text) return []
      const position = result.positions?.[index]
      const locator = position?.rootId ? '公开回复 · 评论 ' + position.rootId + ' · 回复 ' + position.replyId :
        position ? '公开热评 · 评论 ' + position.replyId : '公开热评 · 全视频 · #' + (index + 1)
      if (position) comments.push({ locator, ...position })
      return [{ locator, text }]
    })
    const hotComments: ResearchHotCommentsReceipt = {
      status: fragments.length ? 'partial' : result.status === 'unavailable' ? 'unavailable' : 'empty',
      fetchedCount: result.fetchedCount, retainedCount: fragments.length,
      code: result.code ?? (!fragments.length && result.fetchedCount ? 'bili_hot_comments_no_public_excerpt' : undefined),
      ...(comments.length ? { comments } : {}), ...(result.nestedCode ? { nestedCode: result.nestedCode } : {}),
    }
    const receipt: ResearchSourceReceipt = { sourceUrl: video.url, title, coverage: 'partial',
      locators: fragments.map(fragment => fragment.locator), hotComments }
    this.activityStore.append(id, stepKey('hot-comments', video.url), {
      type: 'source', url: video.url, title, coverage: hotComments.status === 'unavailable' ? 'failed' : 'partial',
      locators: receipt.locators, hotComments, code: hotComments.code,
    })
    return { kind: 'bilibili_hot_comment', receipt, fragments }
  }

  private async readPublicVideoSamples(id: string, video: SelectedVideo, subtitle: BilibiliSubtitleResult | undefined,
    settings: ReturnType<AuthorRuntimeService['settings']>, policy: AuthorAutonomyState['policy'],
    signal: AbortSignal, check: () => void) {
    const samples: PublicVideoSample[] = []
    if (policy.readDanmaku && this.options.readVideoDanmaku) samples.push(await this.readDanmaku(id, video, subtitle, settings, signal, check))
    if (policy.readHotComments && this.options.identifyHotCommentVideo && this.options.readVideoHotComments) {
      samples.push(await this.readHotComments(id, video, settings, signal, check))
    }
    return samples
  }

  activityEvent(activityId: string, stepKey: string, event: AuthorActivityEventDraft) {
    return this.activityStore.append(activityId, stepKey, event)
  }

  lifecycle(input: { online?: boolean; suspended?: boolean }) {
    if (this.closed) return this.autonomyState()
    if (typeof input.online === 'boolean') this.online = input.online
    if (typeof input.suspended === 'boolean') this.suspended = input.suspended
    if (!this.online || this.suspended) {
      this.active?.controller.abort(new Error('AUTHOR_AUTONOMY_OFFLINE'))
      this.localStudyController?.abort(new Error('AUTHOR_AUTONOMY_OFFLINE'))
    } else this.tick()
    return this.autonomyState()
  }

  foregroundStarted() {
    this.foreground = true
    this.active?.controller.abort(new Error('AUTHOR_RESEARCH_FOREGROUND_BUSY'))
    this.localStudyController?.abort(new Error('AUTHOR_RESEARCH_FOREGROUND_BUSY'))
  }

  foregroundFinished() {
    this.foreground = false
  }

  list(): AuthorResearchState {
    const settings = this.runtime.settings()
    const now = Date.now()
    const { day } = timeSlot(now, settings.timeZone)
    const consumed = new Set(this.db.prepare('SELECT scheduleId FROM author_research_runs WHERE slot = ?').pluck().all(day))
    const schedules = (this.db.prepare('SELECT * FROM author_research_schedules ORDER BY rowid DESC').all() as ScheduleRow[])
      .map(({ enabled, interests, useBilibiliAccount, ...row }) => ({
        ...row, enabled: !!enabled, interests: JSON.parse(interests) as string[], useBilibiliAccount: useBilibiliAccount === 1,
        nextAt: enabled && settings.webAccess === 'scheduled' &&
          windowIncludes(row.dailyTime, settings.windowStart, settings.windowEnd)
          ? nextTime(now, row.dailyTime, settings.timeZone, consumed.has(row.id) ? day : undefined) : null,
      }))
    const receipts = (this.db.prepare('SELECT * FROM author_research_runs ORDER BY at DESC, rowid DESC LIMIT 50').all() as ReceiptRow[])
      .map(({ refs, findings, sources, ...row }) => ({
        ...row, referenceIds: JSON.parse(refs) as string[], findings: JSON.parse(findings) as ResearchFinding[],
        sources: JSON.parse(sources) as ResearchSourceReceipt[],
      }))
    const { webAccess, timeZone, windowStart, windowEnd, sources } = settings
    return { settings: { webAccess, timeZone, windowStart, windowEnd, sources }, schedules, receipts,
      autonomousBudget: this.runtime.autonomousBudget(settings) }
  }

  saveSchedule(input: ResearchScheduleDraft) {
    if (!input || typeof input.dailyTime !== 'string' || !hhmm.test(input.dailyTime) || typeof input.enabled !== 'boolean' ||
      (input.kind !== undefined && input.kind !== 'fixed' && input.kind !== 'autonomous') ||
      (input.medium !== undefined && (!researchMedia.includes(input.medium) || input.kind !== 'autonomous' && input.medium !== 'web')) ||
      (input.useBilibiliAccount !== undefined && (typeof input.useBilibiliAccount !== 'boolean' ||
        input.useBilibiliAccount && (input.kind !== 'autonomous' || !input.medium || input.medium === 'web'))) ||
      (input.id !== undefined && (typeof input.id !== 'string' || !Number.isSafeInteger(input.expectedRevision)))) {
      throw new Error('AUTHOR_RESEARCH_INVALID_SCHEDULE')
    }
    const topic = cleanTopic(input.topic)
    const kind = input.kind ?? 'fixed'
    const medium = input.medium ?? 'web'
    const useBilibiliAccount = input.useBilibiliAccount === true ? 1 : 0
    const interests = kind === 'autonomous' ? cleanInterests(input.interests) : []
    const settings = this.runtime.settings()
    if (input.enabled && (settings.webAccess !== 'scheduled' ||
      !windowIncludes(input.dailyTime, settings.windowStart, settings.windowEnd))) throw new Error('AUTHOR_RESEARCH_OUTSIDE_WINDOW')
    if (input.enabled && this.db.prepare('SELECT id FROM author_research_schedules WHERE dailyTime = ? AND enabled = 1 AND id <> ?')
      .get(input.dailyTime, input.id ?? '')) throw new Error('AUTHOR_RESEARCH_TIME_CONFLICT')
    if (kind === 'autonomous' && this.db.prepare("SELECT id FROM author_research_schedules WHERE kind = 'autonomous' AND id <> ?")
      .get(input.id ?? '')) throw new Error('AUTHOR_RESEARCH_AUTONOMOUS_LIMIT')
    if (input.id) {
      const result = this.db.prepare(`UPDATE author_research_schedules SET topic = ?, dailyTime = ?,
        enabled = ?, kind = ?, interests = ?, medium = ?, useBilibiliAccount = ?, revision = revision + 1 WHERE id = ? AND revision = ?`)
        .run(topic, input.dailyTime, Number(input.enabled), kind, JSON.stringify(interests), medium, useBilibiliAccount, input.id, input.expectedRevision)
      if (!result.changes) throw new Error('AUTHOR_RESEARCH_REVISION_CONFLICT')
      if (this.active?.scheduleId === input.id) this.active.controller.abort(new Error('AUTHOR_RESEARCH_PLAN_CHANGED'))
    } else {
      const { count } = this.db.prepare('SELECT count(*) AS count FROM author_research_schedules').get() as { count: number }
      if (count >= 24) throw new Error('AUTHOR_RESEARCH_SCHEDULE_LIMIT')
      this.db.prepare(`INSERT INTO author_research_schedules (id, topic, dailyTime, enabled, revision, kind, interests, medium, useBilibiliAccount)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`)
        .run(randomUUID(), topic, input.dailyTime, Number(input.enabled), kind, JSON.stringify(interests), medium, useBilibiliAccount)
    }
  }

  removeSchedule(id: string, expectedRevision: number) {
    if (typeof id !== 'string' || !Number.isSafeInteger(expectedRevision)) throw new Error('AUTHOR_RESEARCH_INVALID_SCHEDULE')
    if (!this.db.prepare('DELETE FROM author_research_schedules WHERE id = ? AND revision = ?').run(id, expectedRevision).changes) {
      throw new Error('AUTHOR_RESEARCH_REVISION_CONFLICT')
    }
    if (this.active?.scheduleId === id) this.active.controller.abort(new Error('AUTHOR_RESEARCH_PLAN_CHANGED'))
  }

  start(input: { topic?: string; scheduleId?: string }) {
    if (input?.scheduleId !== undefined && typeof input.scheduleId !== 'string') throw new Error('AUTHOR_RESEARCH_INVALID_SCHEDULE')
    const schedule = input?.scheduleId ? this.db.prepare('SELECT * FROM author_research_schedules WHERE id = ?')
      .get(input.scheduleId) as ScheduleRow | undefined : undefined
    if (input?.scheduleId && !schedule) throw new Error('AUTHOR_RESEARCH_NOT_FOUND')
    if (schedule?.kind === 'autonomous') {
      if (!schedule.enabled) throw new Error('AUTHOR_RESEARCH_PLAN_PAUSED')
      const settings = this.runtime.settings()
      const { day, time } = timeSlot(Date.now(), settings.timeZone)
      if (settings.webAccess !== 'scheduled') throw new Error('AUTHOR_NETWORK_NOT_ALLOWED')
      if (!windowIncludes(time, settings.windowStart, settings.windowEnd)) throw new Error('AUTHOR_RESEARCH_OUTSIDE_WINDOW')
      if (this.options.foregroundBusy?.()) throw new Error('AUTHOR_RESEARCH_FOREGROUND_BUSY')
      return this.run(this.pickInterest(schedule), schedule.id, day, schedule.kind, this.pickMedium(schedule), schedule.useBilibiliAccount === 1)
    }
    return this.run(cleanTopic(schedule?.topic ?? input?.topic), schedule?.id ?? null, null)
  }

  private pickInterest(schedule: ScheduleRow) {
    const interests = JSON.parse(schedule.interests) as string[]
    const recent = this.db.prepare(`SELECT topic, MAX(at) AS lastAt FROM author_research_runs
      WHERE kind = 'autonomous' AND scheduleId = ? AND EXISTS (
        SELECT 1 FROM author_runtime_activity activity WHERE activity.researchRunId = author_research_runs.id
          AND activity.action IN ('autonomous-search', 'discover-search', 'discover-home', 'discover-related') AND activity.quotaDay IS NOT NULL
      ) GROUP BY topic`)
      .all(schedule.id) as Array<{ topic: string; lastAt: number }>
    const seen = new Map(recent.map(row => [row.topic, row.lastAt]))
    return interests.reduce((first, item) => (seen.get(item) ?? -1) < (seen.get(first) ?? -1) ? item : first)
  }

  private pickMedium(schedule: ScheduleRow): RunMedium {
    if (schedule.medium !== 'alternate') return schedule.medium === 'bilibili' ? 'bilibili' : 'web'
    const { sources } = this.runtime.settings()
    if (!sources.includes('bilibili')) return 'web'
    if (!sources.includes('web')) return 'bilibili'
    const latest = this.db.prepare(`SELECT medium FROM author_research_runs r WHERE r.scheduleId = ? AND EXISTS (
      SELECT 1 FROM author_runtime_activity a WHERE a.researchRunId = r.id
        AND a.action IN ('autonomous-search', 'discover-search', 'discover-home', 'discover-related') AND a.quotaDay IS NOT NULL
      ) ORDER BY r.at DESC, r.rowid DESC LIMIT 1`).pluck().get(schedule.id)
    return latest === 'bilibili' ? 'web' : 'bilibili'
  }

  private seenVideo(url: string) {
    const retryAfter = Date.now() - retryVideoAfterMs
    return Boolean(this.db.prepare(`SELECT 1 FROM author_research_runs r, json_each(r.sources) s
      WHERE r.medium = 'bilibili' AND json_extract(s.value, '$.sourceUrl') = ?
      AND (json_extract(s.value, '$.subtitle.cueCount') > 0 OR json_extract(s.value, '$.danmaku.retainedCount') > 0
        OR json_extract(s.value, '$.hotComments.retainedCount') > 0 OR r.at >= ?)
      UNION ALL
      SELECT 1 FROM author_activity_events e
      WHERE json_extract(e.content, '$.type') = 'source' AND json_extract(e.content, '$.url') = ?
        AND (json_extract(e.content, '$.subtitle.cueCount') > 0 OR json_extract(e.content, '$.danmaku.retainedCount') > 0
          OR json_extract(e.content, '$.hotComments.retainedCount') > 0 OR e.at >= ?)
      LIMIT 1`).get(url, retryAfter, url, retryAfter))
  }

  private run(topic: string, scheduleId: string | null, slot: string | null,
    kind: ResearchKind = 'fixed', medium: RunMedium = 'web', useBilibiliAccount = false) {
    if (this.active || this.closed) throw new Error('AUTHOR_RESEARCH_BUSY')
    const settings = this.runtime.settings()
    const scheduled = slot !== null
    const autonomous = kind === 'autonomous'
    const readSettings = autonomous ? { ...settings, sources: settings.sources.filter(source => source === 'web') } : settings
    if (settings.webAccess !== 'search' && settings.webAccess !== 'scheduled') throw new Error('AUTHOR_NETWORK_NOT_ALLOWED')
    if (scheduled && settings.webAccess !== 'scheduled') throw new Error('AUTHOR_NETWORK_NOT_ALLOWED')
    const id = randomUUID()
    const trigger = slot ? 'schedule' : 'manual'
    const activityKind = medium === 'bilibili' ? 'bilibili' : 'web'
    const autonomy = this.activityStore.settings().policy
    const usageDay = slot ?? timeSlot(Date.now(), settings.timeZone).day
    const began = this.db.transaction(() => {
      const at = Date.now()
      const result = this.db.prepare(`INSERT OR IGNORE INTO author_research_runs
        (id, scheduleId, slot, topic, status, at, kind, medium) VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`)
        .run(id, scheduleId, slot, topic, at, kind, medium)
      if (!result.changes) return 'duplicate'
      this.activityStore.begin({ id, at, kind: activityKind, trigger, title: topic })
      this.activityStore.append(id, 'decision', { type: 'decision', reason: '研究主题：' + topic })
      if (slot) this.activityStore.defer(at + authorActivityInterval)
      if (autonomous && scheduled && !this.activityStore.reserve(id + ':task', 'tasks', usageDay, at, autonomy.dailyTasks)) {
        this.db.prepare("UPDATE author_research_runs SET status = 'skipped', code = 'daily_task_quota' WHERE id = ?").run(id)
        this.activityStore.finish(id, 'skipped', 'daily_task_quota', at)
        return 'skipped'
      }
      return 'started'
    }).immediate()
    if (began !== 'started') return began === 'duplicate' ? null : id
    this.localStudyController?.abort(new Error('AUTHOR_RESEARCH_FOREGROUND_BUSY'))
    const controller = new AbortController()
    this.active = { id, controller, scheduleId, policyRevision: settings.revision,
      usesBilibiliAccount: medium === 'bilibili' && useBilibiliAccount,
      ...(medium === 'bilibili' ? { autonomyRevision: autonomy.revision } : {}) }
    const timeout = AbortSignal.timeout(settings.timeoutSeconds * 1000)
    const signal = AbortSignal.any([controller.signal, timeout])
    const refs = new Set<string>()
    let read = 0
    let unread = 0
    const readSources: ResearchSourceReceipt[] = []
    const observed: ObservedSource[] = []
    const finish = (status: ResearchReceipt['status'], code: string | null, findings: ResearchFinding[] = []) => {
      if (this.closed) return
      this.db.prepare(`UPDATE author_research_runs SET status = ?, code = ?, refs = ?, readCount = ?, unreadCount = ?,
        findings = ?, sources = ? WHERE id = ?`).run(
        status, code, JSON.stringify([...refs]), read, unread, JSON.stringify(findings), JSON.stringify(readSources), id)
      this.activityStore.finish(id, status, code, Date.now())
    }
    const checkPolicy = () => {
      signal.throwIfAborted()
      const current = this.runtime.settings()
      if (current.revision !== settings.revision || current.webAccess !== settings.webAccess) {
        controller.abort(new Error('AUTHOR_RESEARCH_POLICY_CHANGED'))
      } else if (medium === 'bilibili' && this.activityStore.settings().policy.revision !== autonomy.revision) {
        controller.abort(new Error('AUTHOR_RESEARCH_POLICY_CHANGED'))
      } else if (scheduled && !windowIncludes(timeSlot(Date.now(), current.timeZone).time, current.windowStart, current.windowEnd)) {
        controller.abort(new Error('AUTHOR_RESEARCH_OUTSIDE_WINDOW'))
      } else if (scheduled && this.options.foregroundBusy?.()) {
        controller.abort(new Error('AUTHOR_RESEARCH_FOREGROUND_BUSY'))
      }
      signal.throwIfAborted()
    }
    const work = async () => {
      try {
        checkPolicy()
        if (autonomous && (!this.options.summarize || !this.options.saveFindings || this.options.canSummarize?.() === false)) {
          finish('skipped', 'AUTHOR_MODEL_NOT_CONFIGURED')
          return
        }
        if (autonomous && !(medium === 'bilibili' ? settings.sources.includes('bilibili') : readSettings.sources.length)) {
          finish('skipped', medium === 'bilibili' ? 'AUTHOR_RESEARCH_BILIBILI_DISABLED' : 'AUTHOR_RESEARCH_WEB_DISABLED')
          return
        }
        if (medium === 'bilibili' && !this.options.readVideoSubtitles) {
          finish('skipped', 'AUTHOR_RESEARCH_BILIBILI_UNAVAILABLE')
          return
        }
        const query = medium === 'bilibili' ? topic + ' site:bilibili.com' : topic
        const sendSearch = () => this.runtime.search(query, signal,
          autonomous ? 'autonomous-search' : 'search', settings, id, {
            ...(autonomous ? {
              extraSearch: ({ day: quotaDay }) => Boolean(this.options.hasExtra?.('search', quotaDay, topic)),
              reserveExtra: ({ day: quotaDay, at }) => Boolean(this.options.consumeExtra?.('search', quotaDay, topic, id + ':search', at)),
            } : {}),
            onSearchSent: provider => this.activityStore.append(id, 'query', { type: 'query', query, provider }),
          })
        const resultLinks = medium === 'bilibili' ? await this.findVideoLinks(id, topic, settings, signal, sendSearch, checkPolicy) :
          await sendSearch()
        if (medium === 'bilibili') {
          const videos = selectBilibiliVideos(resultLinks).filter(video => !this.seenVideo(video.url)).slice(0, Math.min(2, settings.maxSources))
          if (!videos.length) {
            finish('skipped', 'AUTHOR_RESEARCH_NO_NEW_VIDEO')
            return
          }
          for (const video of videos) {
            checkPolicy()
            const usageId = id + ':video:' + video.url
            if (!this.reserveAutonomy(usageId, 'videos', usageDay, Date.now(), autonomy.dailyVideos, video.url)) {
              this.options.resourceNeeded?.({ resource: 'video', topic, target: video.url, activityId: id })
              this.activityStore.append(id, 'video-quota:' + video.url, { type: 'decision', reason: '等待视频额度申请' })
              break
            }
            this.activityStore.append(id, stepKey('found', video.url), { type: 'discovered', url: video.url, origin: 'search' })
            this.activityStore.append(id, 'video-open:' + video.url, { type: 'open', url: video.url })
            let study: ReturnType<typeof describeVideoStudy>
            let subtitle: BilibiliSubtitleResult | undefined
            try {
              subtitle = await this.runtime.readBilibiliSubtitles(signal, useBilibiliAccount,
                activeSignal => this.options.readVideoSubtitles!(video.input, useBilibiliAccount, activeSignal), id)
              checkPolicy()
              study = describeVideoStudy(video, subtitle)
            } catch (error) {
              checkPolicy()
              const code = error instanceof Error && /^[a-z0-9_]{1,80}$/i.test(error.message) ? error.message : 'bili_subtitle_network'
              study = describeVideoStudy(video, undefined, code)
            }
            readSources.push(study.receipt)
            this.activityStore.append(id, 'video-source:' + video.url, {
              type: 'source', url: video.url, coverage: study.receipt.coverage,
              locators: study.receipt.locators, subtitle: study.receipt.subtitle,
              code: study.receipt.subtitle?.code, title: study.receipt.title,
            })
            const samples = autonomy.watchBilibili
              ? await this.readPublicVideoSamples(id, video, subtitle, settings, autonomy, signal, checkPolicy)
              : []
            samples.push(...await this.readMediaSamples(id, video, subtitle, settings, signal, usageDay, autonomy.dailyModelCalls, checkPolicy))
            readSources.push(...samples.map(sample => sample.receipt))
            if (study.receipt.coverage === 'partial') unread++
            if (!study.fragments.length && !samples.some(sample => sample.fragments.length)) {
              if (['bili_account_not_connected', 'bili_account_changed'].includes(study.receipt.subtitle?.code ?? '')) break
              continue
            }
            read++
            for (const fragment of study.fragments) observed.push({
              sourceId: `source-${observed.length + 1}`, sourceUrl: video.url, coverage: study.receipt.coverage,
              kind: 'bilibili_subtitle', ...fragment,
            })
            for (const sample of samples) for (const fragment of sample.fragments) observed.push({
              sourceId: `source-${observed.length + 1}`, sourceUrl: video.url, coverage: 'partial',
              kind: sample.kind, ...fragment,
            })
            break
          }
        } else {
          const maximum = autonomous ? Math.min(settings.maxSources, AUTONOMOUS_RESEARCH_LIMITS.sourcesPerRun) : settings.maxSources
          const urls = [...new Set(resultLinks)].filter(url => {
            try { return readSettings.sources.includes(sourceForHost(validatePublicHttpsUrl(url).hostname)) }
            catch { return false }
          }).slice(0, maximum)
          for (const url of urls) {
            checkPolicy()
            unread++
            const visitUrl = activityUrl(url)
            this.activityStore.append(id, stepKey('found', visitUrl), { type: 'discovered', url, origin: 'search' })
            this.activityStore.append(id, stepKey('open', visitUrl), { type: 'open', url })
            try {
              const evidence = await this.runtime.read(url, signal, autonomous ? 'autonomous-read' : 'research', readSettings, id)
              checkPolicy()
              for (const source of evidence.receipt.sources) {
                if (autonomous) this.discoverPageLinks(id, visitUrl, source.links, urls, maximum)
                const fragments = source.evidence.filter(item => item.text.trim()).slice(0, 4)
                const publicUrl = sourceUrl(source.source)
                this.activityStore.append(id, stepKey('source', visitUrl + ' ' + publicUrl + ' ' + source.kind), {
                  type: 'source', url: publicUrl, visitUrl, coverage: source.status,
                  title: fragments.find(item => item.locator === 'title')?.text,
                  locators: fragments.map(item => item.locator.slice(0, 180)),
                })
                if (autonomous && fragments.length && source.status !== 'failed') {
                  readSources.push({ sourceUrl: publicUrl, coverage: source.status, locators: fragments.map(item => item.locator.slice(0, 180)) })
                  for (const item of fragments.filter(item => item.locator !== 'title').slice(0, 2)) {
                    if (observed.length >= AUTONOMOUS_RESEARCH_LIMITS.sourcesPerRun * 2) break
                    observed.push({
                      sourceId: `source-${observed.length + 1}`, sourceUrl: publicUrl, visitUrl, coverage: source.status,
                      kind: source.kind.slice(0, 40), locator: item.locator.slice(0, 180), text: item.text.trim().slice(0, 850),
                    })
                  }
                }
              }
              if (!evidence.ok) continue
              if (!autonomous) for (const ref of this.saveReceipt(evidence)) refs.add(ref)
              read++
              if (evidence.receipt.sources.every(source => source.status === 'ok')) unread--
            } catch {
              signal.throwIfAborted()
              this.activityStore.append(id, stepKey('read-error', visitUrl), { type: 'source', url: visitUrl, coverage: 'failed', locators: [] })
            }
          }
        }
        if (!autonomous) {
          this.activityStore.append(id, 'saved', { type: 'saved', ids: [...refs] })
          finish(read ? unread ? 'partial' : 'completed' : 'failed', read ? null : 'no_evidence')
          return
        }
        if (!observed.length) {
          const videoCode = readSources.find(source =>
            source.subtitle?.code === 'bili_account_not_connected' || source.subtitle?.code === 'bili_account_changed')?.subtitle?.code
          finish('failed', medium === 'bilibili' ? videoCode ?? 'AUTHOR_RESEARCH_NO_VIDEO_SUBTITLES' : 'no_evidence')
          return
        }
        checkPolicy()
        if (autonomous && !this.reserveAutonomy(id + ':summary', 'modelCalls', usageDay, Date.now(), autonomy.dailyModelCalls)) {
          finish('skipped', 'AUTHOR_AUTONOMOUS_MODEL_QUOTA')
          return
        }
        const text = await this.summarize(id, topic, observed, signal)
        checkPolicy()
        const { findings } = readSummary(text, observed)
        this.db.transaction(() => {
          if (findings.length) {
            for (const ref of this.options.saveFindings!(topic, findings, id)) refs.add(ref)
          }
          this.activityStore.append(id, 'saved', { type: 'saved', ids: [...refs], skipped: Math.max(0, observed.length - findings.length) })
          finish(unread ? 'partial' : 'completed', null, findings)
        }).immediate()
      } catch (error) {
        const code = error instanceof Error && /^[a-z0-9_]{1,80}$/i.test(error.message) ? error.message : 'research_failed'
        if (autonomous && code === 'AUTHOR_AUTONOMOUS_DAILY_QUOTA') {
          this.options.resourceNeeded?.({ resource: 'search', topic, activityId: id })
        }
        const skipped = code === 'AUTHOR_RESEARCH_FOREGROUND_BUSY' || code === 'AUTHOR_RESEARCH_OUTSIDE_WINDOW' ||
          code === 'AUTHOR_AUTONOMOUS_DAILY_QUOTA' || code === 'AUTHOR_AUTONOMOUS_MONTHLY_QUOTA'
        finish(skipped && !read ? 'skipped' : controller.signal.aborted ? 'cancelled' : 'failed', timeout.aborted ? 'timeout' : code)
      } finally { this.active = undefined }
    }
    void work()
    return id
  }

  stop(id: string) {
    if (this.active?.id === id) this.active.controller.abort()
    if (this.freeActivityId === id) this.localStudyController?.abort()
  }

  accountDisconnected() {
    if (this.active?.usesBilibiliAccount) this.active.controller.abort(new Error('bili_account_changed'))
  }

  configurationChanged() {
    this.localStudyController?.abort(new Error('AUTHOR_RESEARCH_POLICY_CHANGED'))
    if (this.active && this.runtime.settings().revision !== this.active.policyRevision) {
      this.active.controller.abort(new Error('AUTHOR_RESEARCH_POLICY_CHANGED'))
    }
  }

  private tick() {
    const now = Date.now()
    const minute = Math.floor(now / 60_000)
    if (minute <= this.lastMinute) return
    this.lastMinute = minute
    if (this.closed || this.suspended || !this.online || this.options.online?.() === false) return
    const settings = this.runtime.settings()
    const { day, time } = timeSlot(now, settings.timeZone)
    const inWindow = windowIncludes(time, settings.windowStart, settings.windowEnd)
    const due = settings.webAccess === 'scheduled'
      ? this.db.prepare(`SELECT s.* FROM author_research_schedules s WHERE s.enabled = 1 AND s.dailyTime <= ?
        AND NOT EXISTS (SELECT 1 FROM author_research_runs r WHERE r.scheduleId = s.id AND r.slot = ?)
        ORDER BY s.dailyTime, s.rowid`).all(time, day) as ScheduleRow[]
      : []
    for (const row of due) {
      if (!windowIncludes(row.dailyTime, settings.windowStart, settings.windowEnd)) continue
      const topic = row.kind === 'autonomous' ? this.pickInterest(row) : row.topic
      const medium = row.kind === 'autonomous' ? this.pickMedium(row) : 'web'
      if (!inWindow || settings.windowStart > settings.windowEnd && time >= settings.windowStart && row.dailyTime <= settings.windowEnd) {
        const id = randomUUID()
        const code = 'AUTHOR_RESEARCH_OUTSIDE_WINDOW'
        const change = this.db.prepare(`INSERT OR IGNORE INTO author_research_runs
          (id, scheduleId, slot, topic, status, at, code, kind, medium) VALUES (?, ?, ?, ?, 'skipped', ?, ?, ?, ?)`)
          .run(id, row.id, day, topic, now, code, row.kind, medium)
        if (change.changes) {
          this.activityStore.begin({ id, at: now, kind: medium === 'bilibili' ? 'bilibili' : 'web', trigger: 'schedule', title: topic })
          this.activityStore.finish(id, 'skipped', code, now)
        }
      } else if (!this.active && !this.localStudyController && !this.foreground && !this.options.foregroundBusy?.()) {
        this.run(topic, row.id, day, row.kind, medium, row.useBilibiliAccount === 1)
      }
    }
    if (!due.length) {
      if (this.activityStore.settings().policy.enabled) this.tryFreeActivity({ day, time })
      else this.tryLocalStudy({ day, time })
    }
  }

  private tryLocalStudy(slot: { day: string; time: string }) {
    const study = this.options.localStudy
    if (!study || this.active || this.localStudyController || this.localStudyDay === slot.day ||
      this.options.foregroundBusy?.()) return
    const controller = new AbortController()
    this.localStudyController = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])
    const work = async () => {
      try {
        if (await study(slot, signal) && !signal.aborted) this.localStudyDay = slot.day
      } catch {
        // The local study service records its task failures and interrupted reads.
      } finally {
        this.localStudyController = undefined
      }
    }
    void work()
  }

  private tryFreeActivity(slot: { day: string; time: string }, wakeId?: string, wake?: AuthorWakeInput): AuthorWakeResult {
    const { policy, nextAt } = this.activityStore.settings()
    const now = Date.now()
    const used = this.activityStore.used(slot.day)
    if (this.closed || !this.online || this.suspended || this.options.online?.() === false) {
      return { status: 'unavailable', code: 'AUTHOR_AUTONOMY_OFFLINE' }
    }
    if (this.active || this.localStudyController || this.foreground || this.options.foregroundBusy?.()) {
      return { status: 'busy', code: 'AUTHOR_RESEARCH_FOREGROUND_BUSY' }
    }
    if (!wakeId && (!policy.enabled || !nextAt || now < nextAt)) return { status: 'unavailable', code: 'not_due' }
    if (used.tasks >= policy.dailyTasks) return { status: 'unavailable', code: 'daily_task_quota' }

    const interests = (this.options.interests?.() ?? []).filter(item => typeof item === 'string' && item.trim()).slice(0, 8)
    const settings = this.runtime.settings()
    const inWindow = windowIncludes(slot.time, settings.windowStart, settings.windowEnd)
    const outsideWindow = wake?.trigger !== 'schedule' && wake?.outsideWindow === true
    if (!inWindow && !outsideWindow) {
      if (!wakeId) this.activityStore.defer(now + authorActivityInterval)
      return { status: 'unavailable', code: 'AUTHOR_RESEARCH_OUTSIDE_WINDOW' }
    }
    if (this.options.canSummarize?.() === false) {
      if (!wakeId) this.activityStore.defer(now + authorActivityInterval)
      return { status: 'unavailable', code: 'AUTHOR_MODEL_NOT_CONFIGURED' }
    }
    const queue = policy.videoQueue.filter(url => !this.seenVideo(url))
    const canRead = policy.readBooks && (this.options.hasLocalStudy?.() ?? Boolean(this.options.localStudy)) &&
      (used.readingUnits < policy.dailyReadingUnits || Boolean(this.options.hasExtra?.('reading', slot.day))) &&
      (used.modelCalls < policy.dailyModelCalls || Boolean(this.options.hasExtra?.('model', slot.day)))
    const canSummarize = Boolean(this.options.summarize) &&
      (used.modelCalls < policy.dailyModelCalls || Boolean(this.options.hasExtra?.('model', slot.day)))
    const canSearch = inWindow && canSummarize && settings.webAccess === 'scheduled' && interests.length > 0
    const videoAllowed = inWindow && canSummarize && policy.watchBilibili && settings.sources.includes('bilibili') &&
      (settings.webAccess === 'scheduled' || settings.webAccess === 'link_only') && Boolean(this.options.readVideoSubtitles)
    const queuedVideo = videoAllowed ? queue.find(url =>
      used.videos < policy.dailyVideos || this.options.hasExtra?.('video', slot.day, url)) : undefined
    const canVideo = videoAllowed && (canSearch || settings.webAccess === 'scheduled' && this.options.canDiscoverVideos?.()) &&
      used.videos < policy.dailyVideos
    const canWeb = canSearch && policy.searchWeb && settings.sources.includes('web')
    const canReflect = Boolean(this.options.reflect) &&
      (used.modelCalls < policy.dailyModelCalls || Boolean(this.options.hasExtra?.('model', slot.day)))
    const eligibleSources: Array<Exclude<FreeStudyAction, 'reflection'>> = []
    if (canRead) eligibleSources.push('reading')
    if (canVideo || queuedVideo) eligibleSources.push('bilibili')
    if (canWeb) eligibleSources.push('web')
    let source = wake?.mode === 'reflection' ? undefined : eligibleSources[0]
    if (source && eligibleSources.length > 1) {
      const recent = this.activityStore.page({ limit: 48 }).items
      const recency = (kind: typeof source) => recent.find(item => item.kind === kind)?.at ?? 0
      source = eligibleSources.reduce((oldest, candidate) => recency(candidate) < recency(oldest) ? candidate : oldest,
        queuedVideo ? 'bilibili' : source)
    }
    const topic = wake?.topic ?? this.pickFreeInterest(interests)
    const activityId = wakeId ?? randomUUID()
    const proactiveChoice = Boolean(this.options.proactiveMessage && this.options.chooseActivity &&
      wake?.trigger !== 'schedule' && wake?.mode !== 'reflection')
    const canMail = proactiveChoice && this.options.canSendProactiveMessage?.() === true
    const modelCallsRemaining = policy.dailyModelCalls - used.modelCalls
    const localFallback = canRead ? 'reading' : canReflect ? 'reflection' : null
    const choices: AuthorFreeActivityAction[] = this.options.chooseActivity &&
      (proactiveChoice || !wakeId && eligibleSources.length > 1) && modelCallsRemaining >= 2
      ? this.availableFreeChoices(eligibleSources, canReflect, queuedVideo, settings, proactiveChoice, canMail)
      : proactiveChoice && modelCallsRemaining === 1 ? (canMail ? ['mail', 'rest'] : ['rest']) : []
    const choosing = choices.length > 0
    const kind = choosing ? 'reflection' : proactiveChoice ? localFallback : source ?? (canReflect ? 'reflection' : null)
    if (!kind) {
      if (!wakeId) this.activityStore.defer(now + authorActivityInterval)
      return { status: 'unavailable', code: 'no_eligible_source' }
    }
    if (!this.db.transaction(() => {
      if (!this.activityStore.reserve(activityId + ':task', 'tasks', slot.day, now, policy.dailyTasks)) return false
      this.activityStore.begin({ id: activityId, at: now, kind,
        trigger: wakeId ? wake?.trigger ?? 'manual' : 'free', title: choosing ? '选择本轮活动' : kind === 'reading' ? '自主续读' : topic })
      if (policy.enabled) this.activityStore.defer(now + authorActivityInterval)
      return true
    }).immediate()) return { status: 'unavailable', code: 'daily_task_quota' }
    const started: AuthorWakeResult = { status: 'started', activityId }
    this.freeActivityId = activityId
    if (choosing) {
      const preferred = source ?? 'reflection'
      const firstStudyAction = choices.find((action): action is FreeStudyAction => action !== 'mail' && action !== 'rest')
      const legacyFallback = choices.includes(preferred) ? preferred : firstStudyAction ?? 'rest'
      const fallback = proactiveChoice ? 'rest' : legacyFallback
      this.chooseFreeActivity(activityId, slot, fallback, queuedVideo, settings, policy, {
        choices, topic: publicText(topic, 180) || '日常生活观察',
        interests: [...new Set(interests.map(item => publicText(item, 120)).filter(Boolean))],
      }, topic, outsideWindow)
    } else {
      this.runFreeActivity(activityId, slot, kind, topic, policy, queuedVideo, outsideWindow)
    }
    return started
  }

  private availableFreeChoices(
    sources: Array<Exclude<FreeStudyAction, 'reflection'>>, canReflect: boolean, queuedVideo: string | undefined,
    settings: ReturnType<AuthorRuntimeService['settings']>, proactive: boolean, canMail: boolean,
  ): AuthorFreeActivityAction[] {
    const { queriesToday, queriesThisMonth } = this.runtime.autonomousBudget(settings)
    const canSearch = queriesToday < AUTONOMOUS_RESEARCH_LIMITS.queriesPerDay &&
      queriesThisMonth < AUTONOMOUS_RESEARCH_LIMITS.queriesPerMonth && !this.runtime.researchAvailability(settings).blocked
    const canReadNetwork = this.runtime.state().quotaUsed < settings.dailyLimit
    const choices: AuthorFreeActivityAction[] = sources.filter(source => {
      if (source === 'reading') return Boolean(this.options.localStudy)
      if (source === 'web') return canSearch
      return canReadNetwork && (Boolean(queuedVideo) || canSearch ||
        settings.webAccess === 'scheduled' && Boolean(this.options.canDiscoverVideos?.()))
    })
    if (!proactive && choices.length < 2) return []
    if (canReflect) choices.push('reflection')
    if (this.options.proposeWork && canReflect) choices.push('writing')
    if (canMail) choices.push('mail')
    if (!choices.length) return []
    choices.push('rest')
    return choices
  }

  private chooseFreeActivity(
    id: string, slot: { day: string; time: string }, fallback: FreeActivityFallback, queuedVideo: string | undefined,
    settings: ReturnType<AuthorRuntimeService['settings']>, policy: AuthorAutonomyState['policy'],
    input: AuthorFreeActivityChoiceInput, topic: string, outsideWindow: boolean,
  ) {
    const controller = new AbortController()
    this.active = { id, controller, scheduleId: null, policyRevision: settings.revision, usesBilibiliAccount: false,
      autonomyRevision: policy.revision }
    const timeout = AbortSignal.timeout(Math.min(15_000, settings.timeoutSeconds * 1000))
    const signal = AbortSignal.any([controller.signal, timeout])
    const decide = (key: string, reason: string) => this.activityStore.append(id, key, { type: 'decision', reason })
    const codeForStop = () => {
      if (controller.signal.aborted) return controller.signal.reason instanceof Error ? controller.signal.reason.message : 'cancelled'
      if (!this.online || this.suspended || this.options.online?.() === false) return 'AUTHOR_AUTONOMY_OFFLINE'
      if (this.foreground || this.options.foregroundBusy?.()) return 'AUTHOR_RESEARCH_FOREGROUND_BUSY'
      const current = timeSlot(Date.now(), settings.timeZone)
      if (current.day !== slot.day || this.runtime.settings().revision !== settings.revision ||
        this.activityStore.settings().policy.revision !== policy.revision) return 'AUTHOR_RESEARCH_POLICY_CHANGED'
      return outsideWindow || windowIncludes(current.time, settings.windowStart, settings.windowEnd)
        ? null : 'AUTHOR_RESEARCH_OUTSIDE_WINDOW'
    }
    const work = async () => {
      let stop = codeForStop()
      let choice: FreeActivityChoice | undefined
      const fallbackLabel = this.options.proactiveMessage
        ? fallback === 'rest' ? '结束本轮' : '仅执行本地活动'
        : '沿用原有活动顺序'
      let fallbackReason = '没有可用的选择，' + fallbackLabel
      const operation = id + ':choose-model'
      const reserveForWork = input.choices.some(action => action !== 'mail' && action !== 'rest')
      if (!stop && this.reserveAutonomy(operation, 'modelCalls', slot.day, Date.now(), policy.dailyModelCalls - Number(reserveForWork))) {
        let dispatched = false
        let abort: (() => void) | undefined
        const interrupted = new Promise<never>((_, reject) => {
          abort = () => reject(signal.reason)
          signal.addEventListener('abort', abort, { once: true })
        })
        try {
          const response = await Promise.race([interrupted, Promise.resolve().then(() => {
            signal.throwIfAborted()
            const model = publicText(this.options.summarizerModel?.(), 100)
            decide('activity-choice-request', '请求' + (model ? '模型 ' + model : '日常模型') + '选择回合行动')
            dispatched = true
            return this.options.chooseActivity!(input, signal)
          })])
          choice = parseFreeActivityChoice(response, input.choices)
          if (!choice) fallbackReason = '模型未返回可用行动，' + fallbackLabel
        } catch {
          fallbackReason = (timeout.aborted ? '模型选择超时，' : '模型选择失败，') + fallbackLabel
        } finally {
          if (abort) signal.removeEventListener('abort', abort)
          if (!dispatched) this.activityStore.release(operation)
        }
        stop = codeForStop()
      }
      if (this.closed || this.active?.id !== id) return
      this.active = undefined
      if (stop) {
        this.activityStore.finish(id, 'cancelled', stop, Date.now())
        this.freeActivityId = undefined
        return
      }
      if (choice) decide('activity-choice-result', '核心选择' + freeActionLabels[choice.action])
      else decide('activity-choice-result', fallbackReason)
      if (choice?.action === 'mail') {
        this.relabelFreeActivity(id, 'mail', '主动来信')
        const messageId = this.db.transaction(() => {
          const messageId = this.options.canSendProactiveMessage?.() ? this.options.proactiveMessage?.({
            activityId: id, text: choice.text, topic: input.topic, timeZone: settings.timeZone, referenceIds: [],
          }) : undefined
          if (messageId) this.activityStore.append(id, 'message:' + messageId, { type: 'message', id: messageId })
          this.activityStore.finish(id, messageId ? 'completed' : 'skipped', messageId ? null : 'proactive_mail_unavailable', Date.now())
          return messageId
        }).immediate()
        this.freeActivityId = undefined
        if (messageId) this.options.proactiveMessageCommitted?.(messageId)
        return
      }
      const action = choice?.action ?? fallback
      if (action === 'rest') {
        this.relabelFreeActivity(id, 'reflection', '休息')
        this.activityStore.finish(id, 'skipped', choice ? 'author_chose_rest' : 'activity_choice_unavailable', Date.now())
        this.freeActivityId = undefined
        return
      }
      this.relabelFreeActivity(id, action, action === 'reading' ? '自主续读' : topic)
      this.runFreeActivity(id, timeSlot(Date.now(), settings.timeZone), action, topic, policy, queuedVideo, outsideWindow)
    }
    void work().catch(() => {
      if (this.closed || this.active && this.active.id !== id) return
      this.activityStore.finish(id, 'failed', 'activity_choice_failed', Date.now())
      if (this.active?.id === id) this.active = undefined
      if (this.freeActivityId === id) this.freeActivityId = undefined
    })
  }

  private relabelFreeActivity(id: string, kind: FreeStudyAction | 'mail', title: string) {
    this.db.prepare("UPDATE author_activity_runs SET kind = ?, title = ? WHERE id = ? AND status = 'running'")
      .run(kind, publicText(title, 180) || '已隐藏活动主题', id)
  }

  private runFreeActivity(activityId: string, slot: { day: string; time: string }, kind: FreeStudyAction, topic: string,
    policy: AuthorAutonomyState['policy'], queuedVideo: string | undefined, outsideWindow: boolean) {
    this.activityStore.append(activityId, 'decision', { type: 'decision',
      reason: kind === 'reflection' ? '用日常模型完成一次不联网的反思' :
        kind === 'reading' ? '续读已授权书籍' : kind === 'bilibili' && queuedVideo ? '读取待看视频的字幕' : '按兴趣选择近期较少涉及的主题' })
    if (kind === 'reflection') {
      this.runReflection(activityId, topic, slot.day)
      return
    }
    if (kind === 'writing') {
      const proposed = this.options.proposeWork?.(topic, activityId) ?? false
      this.activityStore.append(activityId, 'message:' + activityId, { type: 'message', id: activityId })
      this.activityStore.finish(activityId, proposed ? 'completed' : 'skipped', proposed ? null : 'proposal_exists', Date.now())
      this.freeActivityId = undefined
      return
    }

    if (kind === 'reading') {
      const now = Date.now()
      const readOperation = activityId + ':reading'
      const modelOperation = activityId + ':reading-model'
      const modelUnavailable = new Error('AUTHOR_READING_MODEL_QUOTA')
      let quota: 'ready' | 'reading' | 'model'
      try {
        quota = this.db.transaction(() => {
          if (!this.reserveAutonomy(readOperation, 'readingUnits', slot.day, now, policy.dailyReadingUnits)) return 'reading'
          if (!this.reserveAutonomy(modelOperation, 'modelCalls', slot.day, now, policy.dailyModelCalls)) throw modelUnavailable
          return 'ready'
        }).immediate()
      } catch (error) {
        if (error !== modelUnavailable) throw error
        quota = 'model'
      }
      if (quota !== 'ready') {
        this.options.resourceNeeded?.({ resource: quota === 'reading' ? 'reading' : 'model', topic, activityId })
        this.activityStore.finish(activityId, 'skipped', quota === 'reading' ? 'reading_quota' : 'model_quota', now)
        this.freeActivityId = undefined
        return
      }
      const controller = new AbortController()
      this.localStudyController = controller
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])
      void this.options.localStudy!({ ...slot, activityId, free: true, outsideWindow }, signal).then(result => {
        if (!result || typeof result === 'object' && result.readCount === 0 || signal.aborted) {
          this.activityStore.finish(activityId, signal.aborted ? 'cancelled' : 'skipped', 'no_reading', Date.now())
          return
        }
        const details = result as { sourceId?: string; title?: string; ordinal?: number; chapterTitle?: string;
          startLine?: number; endLine?: number; noteIds?: string[] }
        if (details.sourceId && details.title && details.ordinal) {
          const locator = details.startLine ? 'L' + details.startLine + '-' + (details.endLine ?? details.startLine) : undefined
          this.activityStore.append(activityId, 'reading', { type: 'reading', sourceId: details.sourceId, title: details.title,
            ordinal: details.ordinal, chapterTitle: details.chapterTitle, locator, noteIds: details.noteIds })
        }
        this.activityStore.finish(activityId, 'completed', null, Date.now())
      }).catch(() => this.activityStore.finish(activityId, signal.aborted ? 'cancelled' : 'failed',
        signal.aborted ? 'cancelled' : 'reading_failed', Date.now())).finally(() => {
        this.localStudyController = undefined
        this.freeActivityId = undefined
      })
      return
    }
    this.runFreeResearch(activityId, topic, kind, policy.useBilibiliAccount, kind === 'bilibili' ? queuedVideo : undefined, slot.day)
  }

  private runReflection(activityId: string, topic: string, day: string) {
    const policy = this.activityStore.settings().policy
    const settings = this.runtime.settings()
    if (!this.reserveAutonomy(activityId + ':reflection-model', 'modelCalls', day, Date.now(), policy.dailyModelCalls)) {
      this.options.resourceNeeded?.({ resource: 'model', topic, activityId })
      this.activityStore.finish(activityId, 'skipped', 'daily_model_quota', Date.now())
      this.freeActivityId = undefined
      return
    }
    const controller = new AbortController()
    this.active = { id: activityId, controller, scheduleId: null, policyRevision: settings.revision,
      usesBilibiliAccount: false, autonomyRevision: policy.revision }
    const timeout = AbortSignal.timeout(settings.timeoutSeconds * 1000)
    const signal = AbortSignal.any([controller.signal, timeout])
    const model = this.options.summarizerModel?.() ?? undefined
    void Promise.resolve().then(() => {
      if (signal.aborted) {
        this.activityStore.release(activityId + ':reflection-model')
        signal.throwIfAborted()
      }
      return this.options.reflect!({ topic }, signal)
    }).then(text => {
      signal.throwIfAborted()
      const thought = text.trim().replace(/\s+/gu, ' ')
      if (!thought || thought.length > 250) throw new Error('AUTHOR_REFLECTION_INVALID_RESULT')
      this.activityStore.append(activityId, 'reflection', { type: 'reflection', text: thought, model })
      this.activityStore.finish(activityId, 'completed', null, Date.now())
    }).catch(() => this.activityStore.finish(activityId, controller.signal.aborted ? 'cancelled' : 'failed',
      timeout.aborted ? 'timeout' : controller.signal.aborted ? 'cancelled' : 'reflection_failed', Date.now())).finally(() => {
      if (this.active?.id === activityId) this.active = undefined
      if (this.freeActivityId === activityId) this.freeActivityId = undefined
    })
  }

  private pickFreeInterest(interests: string[]) {
    const values = interests.map(item => item.normalize('NFC').trim()).filter(item => item && item.length <= 180)
    if (!values.length) return '日常生活观察'
    const recent = this.activityStore.page({ limit: 48 }).items.filter(item => item.trigger === 'free')
    const count = new Map(values.map(value => [value, recent.filter(item => item.title === value).length]))
    return values.reduce((first, item) => (count.get(item) ?? 0) < (count.get(first) ?? 0) ? item : first)
  }

  studyVideo(input: AuthorManualVideoStudy): AuthorWakeResult {
    if (!input || typeof input.sourceUrl !== 'string' || typeof input.requestId !== 'string' ||
      !/^[\w.:-]{1,160}$/.test(input.requestId)) throw new Error('AUTHOR_RESEARCH_INVALID_VIDEO')
    const video = selectBilibiliVideos([input.sourceUrl])[0]
    if (!video) throw new Error('AUTHOR_RESEARCH_INVALID_VIDEO')
    const now = Date.now()
    const settings = this.runtime.settings()
    const activityId = stepKey('manual-video', input.requestId + ':' + video.url)
    if (this.activityStore.detail(activityId)) return { activityId, status: 'started' }
    if (this.closed || !this.online || this.suspended || this.options.online?.() === false ||
      settings.webAccess === 'off' || !settings.sources.includes('bilibili') || !this.options.readVideoSubtitles) {
      return { status: 'unavailable', code: 'AUTHOR_NETWORK_NOT_ALLOWED' }
    }
    if (this.active || this.localStudyController || this.foreground || this.options.foregroundBusy?.()) {
      return { status: 'busy', code: 'AUTHOR_RESEARCH_FOREGROUND_BUSY' }
    }
    const { day } = timeSlot(now, settings.timeZone)
    const policy = this.activityStore.settings().policy
    const topic = `手动学习 · ${video.input.bvid} · P${video.input.part}`
    this.activityStore.begin({ id: activityId, at: now, kind: 'bilibili', trigger: 'manual', title: topic })
    this.runFreeResearch(activityId, topic, 'bilibili', policy.useBilibiliAccount, video.url, day, true)
    return { status: 'started', activityId }
  }

  private runFreeResearch(activityId: string, topic: string, medium: RunMedium, useAccount: boolean, target: string | undefined, day: string,
    manual = false) {
    const policy = this.activityStore.settings().policy
    const settings = this.runtime.settings()
    const controller = new AbortController()
    this.active = { id: activityId, controller, scheduleId: null, policyRevision: settings.revision,
      usesBilibiliAccount: medium === 'bilibili' && useAccount }
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(settings.timeoutSeconds * 1000)])
    const check = () => {
      signal.throwIfAborted()
      const now = timeSlot(Date.now(), settings.timeZone)
      if (!manual && !windowIncludes(now.time, settings.windowStart, settings.windowEnd)) {
        throw new Error('AUTHOR_RESEARCH_OUTSIDE_WINDOW')
      }
      if (now.day !== day || this.runtime.settings().revision !== settings.revision ||
        this.activityStore.settings().policy.revision !== policy.revision) throw new Error('AUTHOR_RESEARCH_POLICY_CHANGED')
    }
    const query = medium === 'bilibili' ? topic + ' site:bilibili.com' : topic
    const sendSearch = () => this.runtime.search(query, signal, 'autonomous-search', settings, activityId, {
      extraSearch: ({ day: quotaDay }) => Boolean(this.options.hasExtra?.('search', quotaDay, topic)),
      reserveExtra: ({ day: quotaDay, at }) => Boolean(this.options.consumeExtra?.('search', quotaDay, topic, activityId + ':search', at)),
      beforeDispatch: () => this.activityStore.used(day).modelCalls >= policy.dailyModelCalls ? 'AUTHOR_AUTONOMOUS_MODEL_QUOTA' : null,
      onSearchSent: provider => {
        this.activityStore.append(activityId, 'query', { type: 'query', query, provider })
      },
    })
    const selectLinks = async () => {
      if (target) return [target]
      return medium === 'bilibili' ? this.findVideoLinks(activityId, topic, settings, signal, sendSearch, check) : sendSearch()
    }

    void selectLinks().then(async resultLinks => {
      check()
      if (this.active?.id !== activityId) return
      const maximum = Math.min(settings.maxSources, AUTONOMOUS_RESEARCH_LIMITS.sourcesPerRun)
      const urls = medium === 'bilibili'
        ? selectBilibiliVideos(resultLinks).filter(video => manual || !this.seenVideo(video.url)).slice(0, 2).map(video => video.url)
        : [...new Set(resultLinks.map(activityUrl))].filter(url => Boolean(url) && sourceForHost(new URL(url).hostname) === 'web')
          .slice(0, maximum)
      urls.forEach(url => this.activityStore.append(activityId, stepKey('found', url), {
        type: 'discovered', url, origin: target ? 'provided' : 'search',
      }))
      const observed: ObservedSource[] = []
      let readCount = 0
      for (const url of urls) {
        check()
        if (medium === 'bilibili') {
          const videoToken = activityId + ':video:' + url
          const reserved = this.reserveAutonomy(videoToken, 'videos', day, Date.now(), policy.dailyVideos, url)
          if (!reserved) {
            this.options.resourceNeeded?.({ resource: 'video', topic, target: url, activityId })
            this.activityStore.append(activityId, 'video-quota:' + url, { type: 'decision', reason: '等待视频额度申请' })
            break
          }
          const input = selectBilibiliVideos([url])[0]
          if (!input) continue
          this.activityStore.append(activityId, stepKey('open', url), { type: 'open', url })
          let subtitle: BilibiliSubtitleResult | undefined
          let fragments = 0
          try {
            subtitle = await this.runtime.readBilibiliSubtitles(signal, useAccount,
              active => this.options.readVideoSubtitles!(input.input, useAccount, active), activityId, undefined, manual)
            check()
            const study = describeVideoStudy(input, subtitle)
            this.activityStore.append(activityId, stepKey('subtitle', url), {
              type: 'source', url, coverage: study.receipt.coverage, locators: study.receipt.locators,
              subtitle: study.receipt.subtitle, code: study.receipt.subtitle?.code, title: study.receipt.title,
            })
            for (const fragment of study.fragments) observed.push({ sourceId: 'source-' + (observed.length + 1),
              sourceUrl: url, coverage: study.receipt.coverage, kind: 'bilibili_subtitle', ...fragment })
            fragments += study.fragments.length
          } catch (error) {
            check()
            this.activityStore.append(activityId, stepKey('subtitle-error', url), { type: 'source', url, coverage: 'failed',
              locators: [], code: error instanceof Error ? error.message : 'subtitle_failed' })
          }
          const samples = await this.readPublicVideoSamples(activityId, input, subtitle, settings, policy, signal, check)
          samples.push(...await this.readMediaSamples(activityId, input, subtitle, settings, signal, day, policy.dailyModelCalls, check))
          for (const sample of samples) {
            for (const fragment of sample.fragments) observed.push({ sourceId: 'source-' + (observed.length + 1),
              sourceUrl: url, coverage: 'partial', kind: sample.kind, ...fragment })
            fragments += sample.fragments.length
          }
          if (fragments) { readCount++; break }
        } else {
          this.activityStore.append(activityId, stepKey('open', url), { type: 'open', url })
          try {
            const result = await this.runtime.read(url, signal, 'autonomous-read', settings, activityId)
            check()
            for (const entry of result.receipt.sources) {
              this.discoverPageLinks(activityId, url, entry.links, urls, maximum)
              const evidence = entry.evidence.filter(item => item.text.trim()).slice(0, 4)
              this.activityStore.append(activityId, stepKey('coverage', url + ' ' + entry.source + ' ' + entry.kind), {
                type: 'source', url: activityUrl(entry.source), visitUrl: url, coverage: entry.status,
                title: evidence.find(item => item.locator === 'title')?.text, locators: evidence.map(item => item.locator) })
              if (entry.status === 'failed' || !evidence.length) continue
              for (const item of evidence.filter(item => item.locator !== 'title').slice(0, 2)) {
                if (observed.length >= AUTONOMOUS_RESEARCH_LIMITS.sourcesPerRun * 2) break
                observed.push({ sourceId: 'source-' + (observed.length + 1), sourceUrl: activityUrl(entry.source), visitUrl: url,
                  coverage: entry.status, kind: entry.kind, locator: item.locator, text: item.text.trim().slice(0, 850) })
              }
            }
            if (result.ok) readCount++
          } catch (error) {
            this.activityStore.append(activityId, stepKey('read-error', url), { type: 'source', url, coverage: 'failed',
              locators: [], code: error instanceof Error ? error.message : 'read_failed' })
          }
        }
      }
      check()
      if (this.active?.id !== activityId) return
      if (!observed.length || !this.options.summarize || this.options.canSummarize?.() === false) {
        this.activityStore.finish(activityId, observed.length ? 'skipped' : 'partial',
          observed.length ? 'model_not_configured' : 'no_evidence', Date.now())
        return
      }
      const summaryKey = activityId + ':summary'
      if (!this.reserveAutonomy(summaryKey, 'modelCalls', day, Date.now(), policy.dailyModelCalls)) {
        this.options.resourceNeeded?.({ resource: 'model', topic, activityId })
        this.activityStore.finish(activityId, 'skipped', 'model_quota', Date.now())
        return
      }
      const proactive = !manual && Boolean(this.options.proactiveMessage)
      const reply = await this.summarize(activityId, topic, observed, signal, proactive)
      check()
      const { findings, outreach } = readSummary(reply, observed)
      const messageId = this.db.transaction(() => {
        const referenceIds = (proactive
          ? this.options.saveFindings?.(topic, findings, activityId, { suppressLegacyMail: true })
          : this.options.saveFindings?.(topic, findings, activityId)) ?? []
        this.activityStore.append(activityId, 'saved', { type: 'saved', ids: referenceIds, skipped: Math.max(0, observed.length - findings.length) })
        const messageId = proactive && outreach && this.options.canSendProactiveMessage?.() !== false
          ? this.options.proactiveMessage?.({ ...outreach, activityId, topic, timeZone: settings.timeZone, referenceIds })
          : undefined
        if (messageId) this.activityStore.append(activityId, 'message:' + messageId, { type: 'message', id: messageId })
        this.activityStore.finish(activityId, readCount ? 'completed' : 'partial', null, Date.now())
        return messageId
      }).immediate()
      if (messageId) this.options.proactiveMessageCommitted?.(messageId)
    }).catch(error => {
      if (this.closed) return
      const code = error instanceof Error && /^[a-z0-9_]{1,80}$/i.test(error.message) ? error.message : 'research_failed'
      if (code === 'AUTHOR_AUTONOMOUS_DAILY_QUOTA') this.options.resourceNeeded?.({ resource: 'model', topic, activityId })
      this.activityStore.finish(activityId, signal.aborted ? 'cancelled' : 'failed', code, Date.now())
    }).finally(() => {
      if (this.active?.id === activityId) this.active = undefined
      if (this.freeActivityId === activityId) this.freeActivityId = undefined
    })
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    this.active?.controller.abort()
    this.localStudyController?.abort()
    this.activityStore.interrupt()
    this.db.prepare("UPDATE author_research_runs SET status = 'interrupted', code = 'interrupted' WHERE status = 'running'").run()
    this.activityStore.close()
  }
}
