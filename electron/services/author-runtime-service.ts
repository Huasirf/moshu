import type Database from 'better-sqlite3'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { collect, validatePublicHttpsUrl } from '../../author-core/reading.mjs'
import {
  AUTHOR_RUNTIME_LIMITS, type AuthorRuntimeActivity, type AuthorRuntimePatch, type AuthorRuntimePlugin,
  type AuthorRuntimeSettings, type AuthorRuntimeSource, type AuthorRuntimeState, type AuthorSearchProvider,
} from '../../src/shared/author-runtime'
import { AUTONOMOUS_RESEARCH_LIMITS } from '../../src/shared/author-research'
import { MOSHU_HOME, writeJsonFile } from '../utils/config-utils'
import type { BilibiliSubtitleResult } from './author-bilibili-subtitles'
import type { BilibiliDanmakuResult } from './author-bilibili-comments'
import { checkAuthorEnvoy, readAuthorEnvoy, type AuthorEnvoyReadResult } from './author-envoy'
import { authorQuotaTime, checkPublicActivityQuery, ensureAuthorQuotaClock } from './author-online-activity'
import type { VideoDiscoveryOrigin, VideoDiscoveryResult } from '../../src/shared/author-media-connector'
import type { BilibiliMediaResult } from './author-bilibili-media'
import { selectBilibiliVideos } from './author-bilibili-study'

const settingsFile = join(MOSHU_HOME, 'author-runtime.json')
const envoyFile = join(MOSHU_HOME, 'author-envoy.json')
export const sourceForHost = (host: string): AuthorRuntimeSource =>
  host === 'bilibili.com' || host.endsWith('.bilibili.com') || host === 'b23.tv' ? 'bilibili' : 'web'
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const allowedModes = ['off', 'link_only', 'search', 'scheduled']
const conversationModes = ['off', 'link_only', 'search']
const allowedSources: AuthorRuntimeSource[] = ['web', 'bilibili']
const allowsEnvoyRead = (settings: AuthorRuntimeSettings) => settings.webAccess !== 'off' && allowedSources.every(source => settings.sources.includes(source))
type NetworkOperation = AuthorRuntimeSource | 'search' | 'envoy' | 'bilibili-account-subtitles'
const boundedCode = (value: unknown) => typeof value === 'string' && /^[a-z0-9_]{1,80}$/i.test(value) ? value : null
const privatePath = /(?:^|[\s/;=:.-])(?:private|token|auth|oauth|signature|session|secret|signed|account)(?:$|[\s/;=:.-])|[\\\p{Cc}]|@/iu
const publicParameters = new Set(['id', 'article', 'doc', 'page', 'p', 'bvid', 'v', 't'])

export function normalizeConversationUrl(raw: string): string | undefined {
  try {
    const url = validatePublicHttpsUrl(raw)
    const decodedPath = decodeURIComponent(url.pathname)
    if (url.hostname.endsWith('.') || url.pathname.length > 500 || privatePath.test(decodedPath) || /%[\da-f]{2}/iu.test(decodedPath)) return
    for (const [key, value] of url.searchParams) {
      if (!publicParameters.has(key) || !/^[\w.-]{1,64}$/u.test(value) || privatePath.test(value)) return
    }
    const video = selectBilibiliVideos([url.href])[0]
    if (sourceForHost(url.hostname) === 'bilibili' && /^\/video\//.test(url.pathname) && !video) return
    return video?.url ?? url.href
  } catch { /* Skip unsafe or unsupported addresses. */ }
}
function executableHash(file: string) {
  const stat = statSync(file)
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('envoy_invalid_executable')
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function envoyConfig(): { executable: string; hash: string; version: string } | null {
  try { return JSON.parse(readFileSync(envoyFile, 'utf8')) } catch { return null }
}

export const defaultAuthorRuntime: AuthorRuntimeSettings = {
  revision: 0, webAccess: 'link_only', conversationWebAccess: 'off', conversationOutsideWindow: true,
  sources: ['web', 'bilibili'], dailyLimit: 20, maxQueries: 3,
  maxSources: 5, timeoutSeconds: 120, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  windowStart: '08:00', windowEnd: '22:00', maxVideoFrames: 0, searchProvider: 'auto',
}

export function validateAuthorRuntime(value: AuthorRuntimePatch['settings']): AuthorRuntimePatch['settings'] {
  if (!value || !allowedModes.includes(value.webAccess) ||
    (value.conversationWebAccess !== undefined && !conversationModes.includes(value.conversationWebAccess)) ||
    (value.conversationOutsideWindow !== undefined && typeof value.conversationOutsideWindow !== 'boolean') ||
    !Array.isArray(value.sources) ||
    value.sources.length > 2 || value.sources.some(source => !allowedSources.includes(source)) ||
    typeof value.windowStart !== 'string' || !timePattern.test(value.windowStart) ||
    typeof value.windowEnd !== 'string' || !timePattern.test(value.windowEnd) ||
    typeof value.timeZone !== 'string' || !value.timeZone || value.timeZone.length > 64 ||
    (value.searchProvider !== undefined && !['auto', 'bocha', 'brave'].includes(value.searchProvider))) {
    throw new Error('AUTHOR_RUNTIME_INVALID_SETTINGS')
  }
  for (const [key, [min, max]] of Object.entries(AUTHOR_RUNTIME_LIMITS) as Array<
    [keyof typeof AUTHOR_RUNTIME_LIMITS, readonly [number, number]]>) {
    if (!Number.isSafeInteger(value[key]) || value[key] < min || value[key] > max) throw new Error('AUTHOR_RUNTIME_INVALID_SETTINGS')
  }
  try { new Intl.DateTimeFormat('en', { timeZone: value.timeZone }) }
  catch { throw new Error('AUTHOR_RUNTIME_INVALID_TIME_ZONE') }
  const { webAccess, dailyLimit, maxQueries, maxSources, timeoutSeconds, timeZone, windowStart, windowEnd, maxVideoFrames } = value
  return {
    webAccess, conversationWebAccess: value.conversationWebAccess ?? 'off',
    conversationOutsideWindow: value.conversationOutsideWindow ?? true,
    sources: [...new Set(value.sources)], dailyLimit, maxQueries, maxSources,
    timeoutSeconds, timeZone, windowStart, windowEnd, maxVideoFrames, searchProvider: value.searchProvider ?? 'auto',
  }
}

interface ResearchResult { web?: { results?: Array<{ url?: unknown }> } }

const searchProviders = {
  brave: { env: 'BRAVE_SEARCH_API_KEY', url: 'https://api.search.brave.com/res/v1/web/search' },
  bocha: { env: 'BOCHA_SEARCH_API_KEY', url: 'https://api.bochaai.com/v1/web-search' },
} as const
const bochaHost = new URL(searchProviders.bocha.url).hostname
const bochaMonthlyLimit = 900
const chinaOffset = 8 * 60 * 60 * 1000

function searchProvider(preference: AuthorSearchProvider = 'auto'): keyof typeof searchProviders {
  if (preference !== 'auto') return preference
  return process.env.BOCHA_SEARCH_API_KEY?.trim() ? 'bocha' : 'brave'
}

async function publicSearch(query: string, signal: AbortSignal, provider: keyof typeof searchProviders): Promise<string[]> {
  const { env, url } = searchProviders[provider]
  const key = process.env[env]?.trim()
  if (!key) throw new Error('AUTHOR_SEARCH_NOT_CONFIGURED')
  const endpoint = new URL(url)
  const headers = new Headers({ Accept: 'application/json' })
  const request: RequestInit = { headers, redirect: 'error', signal }
  if (provider === 'bocha') {
    request.method = 'POST'
    headers.set('Authorization', `Bearer ${key}`)
    headers.set('Content-Type', 'application/json')
    request.body = JSON.stringify({ query, count: 10, summary: false })
  } else {
    endpoint.searchParams.set('q', query)
    endpoint.searchParams.set('count', '10')
    headers.set('X-Subscription-Token', key)
  }
  const response = await fetch(endpoint, request)
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error(response.status === 429 ? 'AUTHOR_SEARCH_QUOTA' : response.status === 401 || response.status === 403
      ? 'AUTHOR_SEARCH_AUTH' : 'AUTHOR_SEARCH_HTTP')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 512_000) throw new Error('AUTHOR_SEARCH_RESPONSE_LIMIT')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ResearchResult & {
    code?: number; data?: { webPages?: { value?: Array<{ url?: unknown }> } }
  }
  if (provider === 'bocha' && parsed?.code !== 200) throw new Error(parsed?.code === 401 || parsed?.code === 403
    ? 'AUTHOR_SEARCH_AUTH' : parsed?.code === 429 ? 'AUTHOR_SEARCH_QUOTA' : 'AUTHOR_SEARCH_HTTP')
  const items = provider === 'bocha' ? parsed?.data?.webPages?.value : parsed?.web?.results
  return Array.isArray(items) ? items.flatMap(result => typeof result?.url === 'string' ? [result.url] : []) : []
}

const descriptors = [
  { id: 'web-reader', version: '1', capabilities: ['public_web'], dependencies: ['system_dns', 'https'] },
  { id: 'bilibili-reader', version: '1', capabilities: ['video_description', 'public_danmaku_sample', 'public_hot_comments_sample'],
    dependencies: ['system_dns', 'bilibili'] },
  { id: 'search', version: '1', capabilities: ['public_search'], dependencies: ['BRAVE_SEARCH_API_KEY'] },
  { id: 'envoy', version: '1', capabilities: [], dependencies: ['envoy_host'] },
]

type Reader = typeof collect
type Searcher = typeof publicSearch
export const resolveAuthorSearchProvider = searchProvider

interface Options {
  configPath?: string
  read?: Reader
  search?: Searcher
  searchConfigured?: (provider: keyof typeof searchProviders) => boolean
  now?: () => number
}

type QuotaReservation = { day: string; at: number }
type ResearchDispatch = {
  extraSearch?: (reservation: QuotaReservation) => boolean
  reserveExtra?: (reservation: QuotaReservation) => boolean
  beforeDispatch?: (reservation: QuotaReservation) => string | null
  onSearchSent?: (provider: 'brave' | 'bocha') => void
}

type ConversationDispatch = {
  jobId: string
  stepKey: string
  medium: AuthorRuntimeSource
  fromSearch?: boolean
  onActivity: (id: number) => void
}

export class AuthorRuntimeService {
  private readonly configPath: string
  private readonly reader: Reader
  private readonly searcher: Searcher
  private readonly searchConfigured: (provider: keyof typeof searchProviders) => boolean
  private readonly now: () => number
  private readonly requests = new Map<AbortController, { source: NetworkOperation; conversation?: ConversationDispatch }>()
  private closed = false

  constructor(private readonly db: Database.Database, options: Options = {}) {
    this.configPath = options.configPath ?? settingsFile
    this.reader = options.read ?? collect
    this.searcher = options.search ?? publicSearch
    this.searchConfigured = options.searchConfigured ?? (provider => Boolean(process.env[searchProviders[provider].env]?.trim()))
    this.now = options.now ?? (() => Date.now())
    ensureAuthorQuotaClock(db)
    db.exec(`CREATE TABLE IF NOT EXISTS author_runtime_activity (
      id INTEGER PRIMARY KEY, pluginId TEXT NOT NULL, action TEXT NOT NULL,
      status TEXT NOT NULL, at INTEGER NOT NULL, durationMs INTEGER NOT NULL DEFAULT 0,
      host TEXT, code TEXT, readCount INTEGER NOT NULL DEFAULT 0, unreadCount INTEGER NOT NULL DEFAULT 0,
      quotaDay TEXT
    );
    CREATE INDEX IF NOT EXISTS author_activity_day ON author_runtime_activity(quotaDay);
    UPDATE author_runtime_activity SET status = 'failed', code = 'interrupted' WHERE status = 'running';`)
    const activityColumns = db.pragma('table_info(author_runtime_activity)') as Array<{ name: string }>
    if (!activityColumns.some(column => column.name === 'researchRunId')) {
      db.exec('ALTER TABLE author_runtime_activity ADD COLUMN researchRunId TEXT')
    }
    for (const column of ['conversationJobId', 'stepKey']) {
      if (!activityColumns.some(existing => existing.name === column)) {
        db.exec(`ALTER TABLE author_runtime_activity ADD COLUMN ${column} TEXT`)
      }
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS author_runtime_conversation_step
      ON author_runtime_activity(conversationJobId, stepKey) WHERE conversationJobId IS NOT NULL`)
  }

  settings(): AuthorRuntimeSettings {
    try {
      const value = JSON.parse(readFileSync(this.configPath, 'utf8')) as AuthorRuntimeSettings
      if (!Number.isSafeInteger(value?.revision) || value.revision < 0) throw new Error()
      return { ...validateAuthorRuntime(value), revision: value.revision }
    } catch (error) {
      return { ...defaultAuthorRuntime, webAccess: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'link_only' : 'off' }
    }
  }

  state(): AuthorRuntimeState {
    const settings = this.settings()
    return { settings, quotaUsed: this.used(this.quotaDay(settings)), plugins: descriptors.map(({ id }) => this.plugin(id, settings)),
      ...(searchProvider(settings.searchProvider) === 'bocha'
        ? { searchBudget: { provider: 'bocha' as const, used: this.bochaUsed(this.now()), limit: bochaMonthlyLimit } }
        : {}) }
  }

  update(patch: AuthorRuntimePatch): AuthorRuntimeState {
    const current = this.settings()
    if (current.revision !== patch?.expectedRevision) throw new Error('AUTHOR_RUNTIME_REVISION_CONFLICT')
    const settings = { ...validateAuthorRuntime(patch.settings), revision: current.revision + 1 }
    const opensSearch = allowedModes.indexOf(settings.webAccess) > allowedModes.indexOf(current.webAccess) ||
      settings.searchProvider !== current.searchProvider ||
      (settings.conversationWebAccess === 'search' && current.conversationWebAccess !== 'search')
    if (opensSearch && this.allowsSearch(settings) && !this.searchConfigured(searchProvider(settings.searchProvider))) {
      throw new Error('AUTHOR_SEARCH_NOT_CONFIGURED')
    }
    writeJsonFile(this.configPath, settings)
    for (const [controller, { source, conversation }] of this.requests) {
      const allowed = source === 'envoy' ? allowsEnvoyRead(settings) : source === 'search' ? this.allowsSearch(settings) :
        settings.sources.includes(source === 'bilibili-account-subtitles' ? 'bilibili' : source)
      if (conversation || settings.webAccess === 'off' || !allowed ||
        (source === 'search' && settings.searchProvider !== current.searchProvider)) controller.abort()
    }
    return this.state()
  }

  activity(): AuthorRuntimeActivity[] {
    return this.db.prepare(`SELECT id, pluginId, action, status, at, durationMs, host, code, readCount, unreadCount,
      researchRunId, conversationJobId, stepKey
      FROM author_runtime_activity ORDER BY id DESC LIMIT 120`).all() as AuthorRuntimeActivity[]
  }

  private quotaDay(settings: AuthorRuntimeSettings) {
    return authorQuotaTime(this.db, settings.timeZone, this.now()).day
  }

  private used(day: string) {
    const row = this.db.prepare('SELECT count(*) AS count FROM author_runtime_activity WHERE quotaDay = ?').get(day) as { count: number }
    return row.count
  }

  private bochaUsed(at: number) {
    const { start, end } = this.monthRange(authorQuotaTime(this.db, this.settings().timeZone, at).at)
    return this.db.prepare(`SELECT count(*) FROM author_runtime_activity
      WHERE pluginId = 'search' AND host = ? AND quotaDay IS NOT NULL AND at >= ? AND at < ?`)
      .pluck().get(bochaHost, start, end) as number
  }

  private monthRange(at: number) {
    const month = new Date(at + chinaOffset)
    const year = month.getUTCFullYear()
    const start = Date.UTC(year, month.getUTCMonth(), 1) - chinaOffset
    const end = Date.UTC(year, month.getUTCMonth() + 1, 1) - chinaOffset
    return { start, end }
  }

  autonomousBudget(settings = this.settings(), at = this.now()) {
    const accounting = authorQuotaTime(this.db, settings.timeZone, at)
    const { start, end } = this.monthRange(accounting.at)
    return this.db.prepare(`SELECT COUNT(CASE WHEN quotaDay = ? THEN 1 END) AS queriesToday,
      COUNT(CASE WHEN at >= ? AND at < ? THEN 1 END) AS queriesThisMonth
      FROM author_runtime_activity WHERE pluginId = 'search' AND action = 'autonomous-search' AND quotaDay IS NOT NULL`)
      .get(accounting.day, start, end) as { queriesToday: number; queriesThisMonth: number }
  }

  researchAvailability(settings = this.settings()) {
    const provider = searchProvider(settings.searchProvider)
    const day = this.quotaDay(settings)
    return {
      provider,
      blocked: !this.searchConfigured(provider) || this.used(day) >= settings.dailyLimit ||
        (provider === 'bocha' && this.bochaUsed(this.now()) >= bochaMonthlyLimit),
    }
  }

  private allowsSearch(settings: AuthorRuntimeSettings) {
    return settings.webAccess === 'search' || settings.webAccess === 'scheduled'
  }

  conversationBlock(settings: AuthorRuntimeSettings, medium: AuthorRuntimeSource, search: boolean, checkQuota = false) {
    if (this.closed || this.settings().revision !== settings.revision) return 'AUTHOR_CHAT_POLICY_CHANGED'
    if (!settings.conversationWebAccess || settings.conversationWebAccess === 'off' || settings.webAccess === 'off' ||
      !settings.sources.includes(medium) || search && (settings.conversationWebAccess !== 'search' || !this.allowsSearch(settings))) {
      return 'AUTHOR_NETWORK_NOT_ALLOWED'
    }
    if (settings.conversationOutsideWindow === false) {
      const { timeZone, windowStart, windowEnd } = settings
      const time = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .format(this.now())
      const within = windowStart <= windowEnd ? time >= windowStart && time <= windowEnd : time >= windowStart || time <= windowEnd
      if (!within) return 'AUTHOR_RESEARCH_OUTSIDE_WINDOW'
    }
    if (search && !this.searchConfigured(searchProvider(settings.searchProvider))) return 'AUTHOR_SEARCH_NOT_CONFIGURED'
    if (checkQuota && this.used(this.quotaDay(settings)) >= settings.dailyLimit) return 'AUTHOR_NETWORK_QUOTA'
    if (checkQuota && search && searchProvider(settings.searchProvider) === 'bocha' && this.bochaUsed(this.now()) >= bochaMonthlyLimit) {
      return 'AUTHOR_SEARCH_MONTHLY_QUOTA'
    }
    return null
  }

  private plugin(id: string, settings = this.settings()): AuthorRuntimePlugin {
    const descriptor = descriptors.find(plugin => plugin.id === id)
    if (!descriptor) throw new Error('AUTHOR_RUNTIME_UNKNOWN_PLUGIN')
    const provider = searchProvider(settings.searchProvider)
    const searchHost = id === 'search' ? new URL(searchProviders[provider].url).hostname : null
    const last = this.db.prepare(`SELECT at, status, code FROM author_runtime_activity
      WHERE pluginId = ? AND (? IS NULL OR host = ?) AND status IN ('ok', 'partial', 'failed') ORDER BY id DESC LIMIT 1`)
      .get(id, searchHost, searchHost) as { at: number; status: string; code: string | null } | undefined
    const lastSuccess = this.db.prepare(`SELECT at FROM author_runtime_activity
      WHERE pluginId = ? AND (? IS NULL OR host = ?) AND status IN ('ok','partial') ORDER BY id DESC LIMIT 1`)
      .get(id, searchHost, searchHost) as { at: number } | undefined
    const envoy = id === 'envoy' ? envoyConfig() : null
    const notConfigured = (id === 'envoy' && !envoy) || (id === 'search' && !this.searchConfigured(provider))
    const disabled = settings.webAccess === 'off' || (id === 'web-reader' && !settings.sources.includes('web')) ||
      (id === 'bilibili-reader' && !settings.sources.includes('bilibili'))
    const status = notConfigured ? 'not_configured' : disabled ? 'disabled' :
      last?.status === 'failed' ? 'failed' : last?.status === 'partial' ? 'degraded' : 'available'
    return {
      ...descriptor, status, checkedAt: last?.at ?? null, lastSuccessAt: lastSuccess?.at ?? null,
      ...(id === 'search' ? { dependencies: this.searchConfigured(provider) || settings.searchProvider !== 'auto'
        ? [searchProviders[provider].env] : Object.values(searchProviders).map(item => item.env) } : {}),
      ...(envoy ? { version: envoy.version, capabilities: ['envoy_read'] } : {}),
      errorCode: notConfigured ? id === 'envoy' ? 'needs_host' : 'AUTHOR_SEARCH_NOT_CONFIGURED' : last?.code ?? null,
    }
  }

  private async monitor<T>(options: {
    pluginId: string; source: NetworkOperation; action: string; host: string;
    allowed: boolean; settings: AuthorRuntimeSettings; signal: AbortSignal;
    researchRunId?: string;
    dispatch?: ResearchDispatch;
    searchProvider?: 'brave' | 'bocha';
    conversation?: ConversationDispatch;
    result: (value: T) => { status: AuthorRuntimeActivity['status']; code?: string | null; readCount?: number; unreadCount?: number };
  }, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.closed) throw new Error('AUTHOR_RUNTIME_CLOSED')
    const { pluginId, source, action, host, settings, signal, conversation } = options
    const at = this.now()
    signal.throwIfAborted()
    const reserve = this.db.transaction(() => {
      if (this.closed) throw new Error('AUTHOR_RUNTIME_CLOSED')
      if (conversation && this.db.prepare('SELECT 1 FROM author_runtime_activity WHERE conversationJobId = ? AND stepKey = ?')
        .get(conversation.jobId, conversation.stepKey)) throw new Error('AUTHOR_CHAT_STEP_ALREADY_RUN')
      const accounting = authorQuotaTime(this.db, settings.timeZone, at)
      const { day: quotaDay } = accounting
      let code: string | null = conversation
        ? this.conversationBlock(settings, conversation.medium, action === 'chat-search' || Boolean(conversation.fromSearch)) : null
      let extraReserved = false
      if (!options.allowed) code ??= 'AUTHOR_NETWORK_NOT_ALLOWED'
      else if (!code && pluginId === 'search' && host === bochaHost && this.bochaUsed(at) >= bochaMonthlyLimit) {
        code = 'AUTHOR_SEARCH_MONTHLY_QUOTA'
      } else if (!code && action === 'discover-search' && this.db.prepare(
        "SELECT 1 FROM author_runtime_activity WHERE action = 'discover-search' AND quotaDay = ? LIMIT 1",
      ).get(quotaDay)) {
        code = 'bili_discovery_search_daily_limit'
      } else if (!code && pluginId === 'search' && action === 'autonomous-search') {
        const { queriesToday, queriesThisMonth } = this.autonomousBudget(settings, at)
        if (queriesThisMonth >= AUTONOMOUS_RESEARCH_LIMITS.queriesPerMonth) code = 'AUTHOR_AUTONOMOUS_MONTHLY_QUOTA'
        else if (queriesToday >= AUTONOMOUS_RESEARCH_LIMITS.queriesPerDay) {
          extraReserved = Boolean(options.dispatch?.extraSearch?.(accounting) &&
            options.dispatch.reserveExtra?.(accounting))
          if (!extraReserved) code = 'AUTHOR_AUTONOMOUS_DAILY_QUOTA'
        }
      }
      if (!code && this.used(quotaDay) >= settings.dailyLimit) {
        extraReserved = extraReserved || Boolean(pluginId === 'search' && action === 'autonomous-search' &&
          options.dispatch?.extraSearch?.(accounting) && options.dispatch.reserveExtra?.(accounting))
        if (!extraReserved) code = 'AUTHOR_NETWORK_QUOTA'
      }
      if (!code) code = options.dispatch?.beforeDispatch?.(accounting) ?? null
      if (!code) {
        authorQuotaTime(this.db, settings.timeZone, at, true)
        if (options.searchProvider) options.dispatch?.onSearchSent?.(options.searchProvider)
      }
      const { lastInsertRowid } = this.db.prepare(`INSERT INTO author_runtime_activity
        (pluginId, action, status, at, host, code, quotaDay, researchRunId, conversationJobId, stepKey)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(pluginId, action, code ? 'blocked' : 'running', code ? at : accounting.at,
          host, code, code ? null : quotaDay, options.researchRunId ?? null, conversation?.jobId ?? null, conversation?.stepKey ?? null)
      return { code, id: lastInsertRowid }
    })
    const row = reserve.immediate()
    conversation?.onActivity(Number(row.id))
    if (row.code) throw new Error(row.code)
    const local = new AbortController()
    this.requests.set(local, { source, conversation })
    const timeout = AbortSignal.timeout(settings.timeoutSeconds * 1000)
    const combined = AbortSignal.any([signal, local.signal, timeout])
    const record = (status: AuthorRuntimeActivity['status'], code?: string | null, read = 0, unread = 0) =>
      this.db.open && this.db.prepare(`UPDATE author_runtime_activity SET status = ?, code = ?, durationMs = ?,
        readCount = ?, unreadCount = ? WHERE id = ?`).run(status, boundedCode(code), Math.max(0, this.now() - at), read, unread, row.id)
    try {
      const value = await operation(combined)
      combined.throwIfAborted()
      const result = options.result(value)
      record(result.status, result.code, result.readCount, result.unreadCount)
      return value
    } catch (error) {
      const cause = error instanceof Error ? (error.cause as { code?: string } | undefined)?.code : undefined
      const networkCode = cause === 'ENOTFOUND' || cause === 'EAI_AGAIN' ? 'dns_failed' : undefined
      if (this.db.open) record('failed', timeout.aborted ? 'timeout' : combined.aborted ? 'cancelled' :
        networkCode ?? (error instanceof Error ? boundedCode(error.message) : null) ?? 'network_failed')
      throw error
    } finally { this.requests.delete(local) }
  }

  read(url: string, signal: AbortSignal, action = 'read', pinned?: AuthorRuntimeSettings, researchRunId?: string,
    conversation?: ConversationDispatch) {
    const host = new URL(url).hostname
    const source = sourceForHost(host)
    const current = this.settings()
    const settings = pinned ?? current
    return this.monitor<Awaited<ReturnType<Reader>>>({
      pluginId: source === 'bilibili' ? 'bilibili-reader' : 'web-reader', source, action, host, researchRunId, conversation,
      allowed: settings.webAccess !== 'off' && current.webAccess !== 'off' &&
        settings.sources.includes(source) && current.sources.includes(source), settings, signal,
      result: value => {
        const record = value.receipt.sources[0]
        return { status: record?.status ?? 'failed', code: record?.error?.code, readCount: record?.coverage.read.length,
          unreadCount: record?.coverage.unread.length }
      },
    }, readSignal => this.reader({ url }, {
      signal: readSignal, allowUrl: next => settings.sources.includes(sourceForHost(next.hostname)) &&
        this.settings().sources.includes(sourceForHost(next.hostname)) && (!conversation ||
          Boolean(normalizeConversationUrl(next.href)) && sourceForHost(next.hostname) === conversation.medium &&
          !this.conversationBlock(settings, conversation.medium, Boolean(conversation.fromSearch))),
      includeLinks: action === 'autonomous-read',
    }))
  }

  search(query: string, signal: AbortSignal, action = 'search', pinned?: AuthorRuntimeSettings, researchRunId?: string,
    dispatch?: ResearchDispatch, conversation?: ConversationDispatch) {
    const current = this.settings()
    const settings = pinned ?? current
    const provider = searchProvider(settings.searchProvider)
    if (researchRunId) checkPublicActivityQuery(query)
    return this.monitor<string[]>({
      pluginId: 'search', source: 'search', action, host: new URL(searchProviders[provider].url).hostname, settings, signal, researchRunId,
      dispatch, searchProvider: provider, conversation,
      allowed: (this.allowsSearch(current) && this.allowsSearch(settings) ||
        (action === 'check' && current.webAccess !== 'off')) && this.searchConfigured(provider) &&
        provider === searchProvider(current.searchProvider),
      result: () => ({ status: 'ok' }),
    }, searchSignal => this.searcher(query, searchSignal, provider))
  }

  /** Foreground chat search. It uses the same quota ledger as scheduled research. */
  searchConversation(query: string, settings: AuthorRuntimeSettings, signal: AbortSignal, step: ConversationDispatch) {
    checkPublicActivityQuery(query)
    const qualified = step.medium === 'bilibili' ? `${query} site:bilibili.com` : query
    return this.search(qualified, signal, 'chat-search', settings, undefined, undefined, step)
  }

  /** Foreground chat read. The caller must have obtained the URL from the user or search results. */
  readConversation(url: string, settings: AuthorRuntimeSettings, signal: AbortSignal, step: ConversationDispatch) {
    const safe = normalizeConversationUrl(url)
    if (!safe || sourceForHost(new URL(safe).hostname) !== step.medium) throw new Error('AUTHOR_CHAT_UNSAFE_URL')
    return this.read(safe, signal, 'chat-read', settings, undefined, step)
  }

  readBilibiliSubtitles(signal: AbortSignal, useAccount: boolean, operation: (signal: AbortSignal) => Promise<BilibiliSubtitleResult>,
    researchRunId?: string, dispatch?: ResearchDispatch, manual = false) {
    const settings = this.settings()
    return this.monitor<BilibiliSubtitleResult>({
      pluginId: 'bilibili-reader', source: useAccount ? 'bilibili-account-subtitles' : 'bilibili',
      action: researchRunId && !manual ? 'autonomous-subtitles' : 'subtitles', host: 'api.bilibili.com', settings, signal, researchRunId, dispatch,
      allowed: (researchRunId && !manual ? settings.webAccess === 'scheduled' || settings.webAccess === 'link_only' : settings.webAccess !== 'off') &&
        settings.sources.includes('bilibili'),
      result: value => ({ status: value.status === 'ready' ? 'ok' : researchRunId && !value.cues.length ? 'failed' : 'partial', code: value.code,
        readCount: value.cues.length, unreadCount: value.status === 'ready' ? 0 : 1 }),
    }, operation)
  }

  readBilibiliDanmaku(signal: AbortSignal, pinned: AuthorRuntimeSettings, operation: (signal: AbortSignal) => Promise<BilibiliDanmakuResult>,
    researchRunId: string) {
    const current = this.settings()
    return this.monitor({
      pluginId: 'bilibili-reader', source: 'bilibili', action: 'autonomous-danmaku', host: 'api.bilibili.com',
      settings: pinned, signal, researchRunId,
      allowed: current.revision === pinned.revision && (current.webAccess === 'scheduled' || current.webAccess === 'link_only') &&
        current.sources.includes('bilibili'),
      result: value => ({ status: value.status === 'unavailable' ? 'failed' : 'partial', code: value.code,
        readCount: value.entries.length, unreadCount: 1 }),
    }, operation)
  }

  readBilibiliHotComments<T extends { status: 'ready' | 'partial' | 'empty' | 'unavailable'; code?: string; entries?: string[] }>(
    signal: AbortSignal, pinned: AuthorRuntimeSettings, operation: (signal: AbortSignal) => Promise<T>,
    researchRunId: string, stage: 'identity' | 'sample',
  ) {
    const current = this.settings()
    return this.monitor({
      pluginId: 'bilibili-reader', source: 'bilibili', action: 'autonomous-hot-comments-' + stage, host: 'api.bilibili.com',
      settings: pinned, signal, researchRunId,
      allowed: current.revision === pinned.revision && (current.webAccess === 'scheduled' || current.webAccess === 'link_only') &&
        current.sources.includes('bilibili'),
      result: value => ({ status: value.status === 'unavailable' ? 'failed' : value.status === 'ready' ? 'ok' : 'partial',
        code: value.code, readCount: value.entries?.length ?? 0, unreadCount: stage === 'sample' ? 1 : 0 }),
    }, operation)
  }

  discoverBilibiliVideos(origin: VideoDiscoveryOrigin, signal: AbortSignal, pinned: AuthorRuntimeSettings,
    operation: (signal: AbortSignal) => Promise<VideoDiscoveryResult>, researchRunId: string) {
    const current = this.settings()
    return this.monitor({
      pluginId: 'bilibili-reader', source: 'bilibili', action: 'discover-' + origin, host: 'api.bilibili.com',
      settings: pinned, signal, researchRunId,
      allowed: current.revision === pinned.revision && this.allowsSearch(current) && current.sources.includes('bilibili'),
      result: value => ({ status: value.urls.length ? 'ok' : 'failed', code: value.code, readCount: value.urls.length }),
    }, operation)
  }

  readBilibiliMedia(signal: AbortSignal, pinned: AuthorRuntimeSettings,
    operation: (signal: AbortSignal) => Promise<BilibiliMediaResult[]>, researchRunId: string) {
    const current = this.settings()
    return this.monitor({
      pluginId: 'bilibili-reader', source: 'bilibili', action: 'media-sample', host: 'api.bilibili.com',
      settings: pinned, signal, researchRunId,
      allowed: current.revision === pinned.revision && current.webAccess !== 'off' && current.sources.includes('bilibili'),
      result: values => ({ status: values.some(value => value.receipt.status !== 'unavailable') ? 'partial' : 'failed',
        code: values.find(value => value.receipt.code)?.receipt.code, readCount: values.filter(value => value.text).length,
        unreadCount: values.filter(value => !value.text).length }),
    }, operation)
  }

  async configureEnvoy(executable: string, signal: AbortSignal) {
    const hash = executableHash(executable)
    const result = await checkAuthorEnvoy(executable, signal)
    if (hash !== executableHash(executable)) throw new Error('envoy_executable_changed')
    writeJsonFile(envoyFile, { executable, hash, version: result.version })
    return result
  }

  disableEnvoy() {
    rmSync(envoyFile, { force: true })
    for (const [controller, { source }] of this.requests) if (source === 'envoy') controller.abort()
  }

  disconnectBilibiliAccount() {
    for (const [controller, { source }] of this.requests) if (source === 'bilibili-account-subtitles') controller.abort()
  }

  private envoyExecutable() {
    const config = envoyConfig()
    if (!config) throw new Error('needs_host')
    if (executableHash(config.executable) !== config.hash) throw new Error('envoy_executable_changed')
    return config.executable
  }

  readEnvoy(rawUrl: string, signal: AbortSignal) {
    const url = validatePublicHttpsUrl(rawUrl)
    const settings = this.settings()
    return this.monitor<AuthorEnvoyReadResult>({
      pluginId: 'envoy', source: 'envoy', action: 'media-read', host: url.hostname, settings, signal,
      allowed: allowsEnvoyRead(settings),
      result: value => ({ status: value.status === 'ready' ? 'ok' : value.status === 'blocked' ? 'failed' : 'partial',
        code: value.code, readCount: value.evidence.length, unreadCount: value.unresolved.length }),
    }, readSignal => readAuthorEnvoy(this.envoyExecutable(), url.href, readSignal))
  }

  async check(id: string) {
    const plugin = this.plugin(id)
    if (plugin.status === 'disabled' || plugin.status === 'not_configured') return plugin
    const signal = AbortSignal.timeout(15_000)
    try {
      if (id === 'web-reader') await this.read('https://example.com/', signal, 'check')
      else if (id === 'bilibili-reader') await this.read('https://www.bilibili.com/video/BV1xx411c7mD', signal, 'check')
      else if (id === 'search') await this.search('public library opening hours', signal, 'check')
      else if (id === 'envoy') {
        const settings = this.settings()
        await this.monitor({ pluginId: id, source: 'web', action: 'check', host: '', settings, signal,
          allowed: settings.webAccess !== 'off', result: () => ({ status: 'ok' }) },
        checkSignal => checkAuthorEnvoy(this.envoyExecutable(), checkSignal))
      }
    } catch { /* The diagnostic activity records the actual result. */ }
    return this.plugin(id)
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const controller of this.requests.keys()) controller.abort()
    this.requests.clear()
  }
}
