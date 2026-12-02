import type Database from 'better-sqlite3'
import type {
  AuthorActivityDetail, AuthorActivityEvent, AuthorActivityEventDraft, AuthorActivityPage, AuthorActivityQuery,
  AuthorActivityStatus, AuthorActivitySummary, AuthorAutonomyPatch, AuthorAutonomyPolicy, AuthorAutonomyUsage,
} from '../../src/shared/author-research'
import { validatePublicHttpsUrl } from '../../author-core/reading.mjs'
import { selectBilibiliVideos } from './author-bilibili-study'
import type { AuthorVisit, AuthorVisitPage, AuthorVisitQuery } from '../../src/shared/author-life'
import type { ExperienceNote } from '../../src/shared/author-experience'

export const authorOnlineTables = {
  author_online_policy: 'singleton content nextAt',
  author_autonomy_usage: 'operationId day resource at',
  author_activity_runs: 'id at finishedAt kind trigger title status code',
  author_activity_events: 'runId seq stepKey at content',
  author_quota_clock: 'singleton timeZone highWaterAt',
} as const

export const defaultAuthorAutonomy: AuthorAutonomyPolicy = {
  revision: 0, enabled: false, readBooks: true, searchWeb: true, watchBilibili: true, useBilibiliAccount: false,
  dailyTasks: 4, dailyReadingUnits: 2, dailyVideos: 2, dailyModelCalls: 8, videoQueue: [],
}
export const authorIdleDelay = 10 * 60_000
export const authorActivityInterval = 30 * 60_000
const retention = 90 * 86_400_000
const resourceKeys = ['tasks', 'readingUnits', 'videos', 'modelCalls'] as const
const activityKinds = ['reading', 'web', 'bilibili', 'reflection', 'mail', 'writing']
const activityStatuses = ['running', 'completed', 'partial', 'failed', 'cancelled', 'interrupted', 'skipped']
const boundedId = (value: unknown) => typeof value === 'string' && /^[\w.:-]{1,160}$/.test(value)
const privateText = /(?:[A-Z]:[\\/]|\\\\[^\\\s]+\\|\b(?:file|smb):\/\/|\b(?:cookie|authorization|api[_ -]?key|access[_ -]?token|password|sessdata|token)\s*[:=]|\b(?:sk|bsk)-[A-Za-z0-9_-]{12,}|\b[^\s@]+@[^\s@]+\.[^\s@]+\b)/iu
const hasControl = (value: string) => Array.from(value).some(character => {
  const code = character.charCodeAt(0)
  return code < 32 || code === 127
})
export const publicText = (value: unknown, max: number) => typeof value === 'string' && !privateText.test(value)
  ? Array.from(value, character => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127 ? ' ' : character
  }).join('').trim().slice(0, max) : ''

export function activityUrl(raw: string) {
  try {
    const bili = selectBilibiliVideos([raw])[0]
    if (bili) return bili.url
    const url = validatePublicHttpsUrl(raw)
    if (url.pathname.length > 500 || privateText.test(decodeURIComponent(url.pathname)) ||
      /\b(?:private|token|auth|signature|session|secret|signed|account|profile)\b/i.test(url.pathname)) return url.origin + '/'
    const identifiers = [...url.searchParams].filter(([key, value]) =>
      ['id', 'article', 'doc', 'page'].includes(key) && /^[a-zA-Z0-9_-]{1,64}$/.test(value) && !privateText.test(value))
    url.hash = ''
    url.search = ''
    for (const [key, value] of identifiers) url.searchParams.append(key, value)
    return url.href
  } catch { return '' }
}

export function checkPublicActivityQuery(query: string) {
  if (!query || query.length > 235 || hasControl(query) || privateText.test(query) ||
    /https?:\/\/|(?:^|\s)(?:10\.|127\.|192\.168\.|localhost\b)/iu.test(query)) {
    throw new Error('AUTHOR_RESEARCH_PRIVATE_QUERY')
  }
  return query
}

export function ensureAuthorQuotaClock(db: Database.Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS author_quota_clock (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1), timeZone TEXT NOT NULL, highWaterAt INTEGER NOT NULL
  )`)
}

/** Keep the configured billing timezone and do not open a second period if the clock goes backwards. */
export function authorQuotaTime(db: Database.Database, timeZone: string, at: number, persist = false) {
  if (persist) {
    db.prepare(`INSERT INTO author_quota_clock (singleton, timeZone, highWaterAt) VALUES (1, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET highWaterAt = max(author_quota_clock.highWaterAt, excluded.highWaterAt)`)
      .run(timeZone, at)
  }
  const clock = db.prepare('SELECT timeZone, highWaterAt FROM author_quota_clock WHERE singleton = 1')
    .get() as { timeZone: string; highWaterAt: number } | undefined
  const accountingAt = Math.max(clock?.highWaterAt ?? at, at)
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: clock?.timeZone ?? timeZone, dateStyle: 'short' }).format(accountingAt)
  return { day, at: accountingAt }
}

function eventData(input: AuthorActivityEventDraft): AuthorActivityEventDraft | null {
  switch (input.type) {
    case 'decision': return { type: input.type, reason: publicText(input.reason, 250) }
    case 'reflection': return { type: input.type, text: publicText(input.text, 250), model: publicText(input.model, 120) || undefined }
    case 'query': return { type: input.type, query: checkPublicActivityQuery(input.query), provider: input.provider }
    case 'discovered':
    case 'open':
    case 'source': {
      const url = activityUrl(input.url)
      if (!url) return null
      if (input.type === 'discovered') return { type: input.type, url,
        ...(input.origin ? { origin: input.origin } : {}),
        ...(input.fromUrl && activityUrl(input.fromUrl) ? { fromUrl: activityUrl(input.fromUrl) } : {}) }
      if (input.type !== 'source') return { type: input.type, url }
      const { coverage, subtitle, danmaku, hotComments, media } = input
      return { type: input.type, url, coverage, locators: input.locators.slice(0, 8).map(item => publicText(item, 250)).filter(Boolean),
        ...(input.visitUrl && activityUrl(input.visitUrl) ? { visitUrl: activityUrl(input.visitUrl) } : {}),
        ...(subtitle ? { subtitle } : {}), ...(danmaku ? { danmaku } : {}), ...(boundedId(input.code) ? { code: input.code } : {}),
        ...(hotComments ? { hotComments } : {}),
        ...(media ? { media: { ...media, model: publicText(media.model, 120) || undefined } } : {}),
        ...(input.title ? { title: publicText(input.title, 200) } : {}) }
    }
    case 'model': {
      const url = activityUrl(input.url)
      return url ? { type: input.type, phase: input.phase, url, name: publicText(input.name, 180) || undefined,
        locators: input.locators.slice(0, 16).map(item => publicText(item, 250)).filter(Boolean), fragmentCount: input.fragmentCount,
        ...(input.inputs ? { inputs: input.inputs.map(({ kind, fragmentCount, locators, excerpts }) => ({
          kind, fragmentCount, locators: locators.slice(0, 8).map(item => publicText(item, 250)).filter(Boolean),
          ...(excerpts ? { excerpts: excerpts.slice(0, 8).flatMap(item => {
            const text = publicText(item.text, 120)
            return text ? [{ locator: publicText(item.locator, 250), text }] : []
          }) } : {}),
        })) } : {}),
      } : null
    }
    case 'reading': return { type: input.type, sourceId: input.sourceId, title: publicText(input.title, 180),
      ordinal: input.ordinal, chapterTitle: publicText(input.chapterTitle, 180), locator: publicText(input.locator, 120),
      ...(input.noteIds?.length ? { noteIds: input.noteIds.filter(boundedId).slice(0, 30) } : {}) }
    case 'saved': return { type: input.type, ids: input.ids.filter(boundedId).slice(0, 30), skipped: input.skipped }
    case 'learning': return { type: input.type, id: input.id, result: publicText(input.result, 55), reason: publicText(input.reason, 200) }
    case 'message': return boundedId(input.id) ? { type: input.type, id: input.id } : null
    case 'used': return { type: input.type, projectId: input.projectId, draftId: input.draftId, ids: input.ids.filter(boundedId).slice(0, 30) }
  }
}

export class AuthorOnlineActivity {
  private closed = false

  constructor(private readonly db: Database.Database) {
    ensureAuthorQuotaClock(db)
    db.exec(`
      CREATE TABLE IF NOT EXISTS author_online_policy (
        singleton INTEGER PRIMARY KEY CHECK(singleton = 1), content TEXT NOT NULL, nextAt INTEGER
      );
      CREATE TABLE IF NOT EXISTS author_autonomy_usage (
        operationId TEXT PRIMARY KEY, day TEXT NOT NULL, resource TEXT NOT NULL, at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS author_autonomy_usage_day ON author_autonomy_usage(day, resource);
      CREATE TABLE IF NOT EXISTS author_activity_runs (
        id TEXT PRIMARY KEY, at INTEGER NOT NULL, finishedAt INTEGER, kind TEXT NOT NULL,
        trigger TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, code TEXT
      );
      CREATE INDEX IF NOT EXISTS author_activity_runs_order ON author_activity_runs(at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS author_activity_events (
        runId TEXT NOT NULL REFERENCES author_activity_runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
        stepKey TEXT NOT NULL, at INTEGER NOT NULL, content TEXT NOT NULL,
        PRIMARY KEY (runId, seq), UNIQUE (runId, stepKey)
      );
      CREATE INDEX IF NOT EXISTS author_activity_events_order ON author_activity_events(at DESC, runId DESC, seq DESC);
    `)
  }

  interrupt(at = Date.now()) {
    if (this.closed) return
    this.db.prepare(`UPDATE author_activity_runs SET status = 'interrupted', code = 'interrupted',
      finishedAt = ? WHERE status = 'running'`).run(at)
  }

  settings() {
    if (this.closed) return { policy: { ...defaultAuthorAutonomy }, nextAt: null }
    const row = this.db.prepare('SELECT content, nextAt FROM author_online_policy WHERE singleton = 1')
      .get() as { content: string; nextAt: number | null } | undefined
    return { policy: row ? JSON.parse(row.content) as AuthorAutonomyPolicy : { ...defaultAuthorAutonomy }, nextAt: row?.nextAt ?? null }
  }

  update(input: AuthorAutonomyPatch, at: number) {
    if (this.closed) throw new Error('AUTHOR_ACTIVITY_CLOSED')
    const value = input?.policy
    if (!value || !Number.isSafeInteger(input.expectedRevision) ||
      [value.enabled, value.readBooks, value.searchWeb, value.watchBilibili, value.useBilibiliAccount].some(item => typeof item !== 'boolean') ||
      (value.readDanmaku !== undefined && typeof value.readDanmaku !== 'boolean') ||
      (value.readHotComments !== undefined && typeof value.readHotComments !== 'boolean') ||
      !Array.isArray(value.videoQueue) || value.videoQueue.length > 30 ||
      value.videoQueue.some(item => typeof item !== 'string' || !selectBilibiliVideos([item]).length) ||
      resourceKeys.some((resource, index) => {
        const count = [value.dailyTasks, value.dailyReadingUnits, value.dailyVideos, value.dailyModelCalls][index]
        return Boolean(resource) && (!Number.isSafeInteger(count) || count < 0 || count > [24, 12, 12, 32][index])
      })) throw new Error('AUTHOR_AUTONOMY_INVALID_POLICY')
    return this.db.transaction(() => {
      const current = this.settings()
      if (input.expectedRevision !== current.policy.revision) throw new Error('AUTHOR_AUTONOMY_REVISION_CONFLICT')
      const policy: AuthorAutonomyPolicy = {
        revision: input.expectedRevision + 1, enabled: value.enabled, readBooks: value.readBooks,
        searchWeb: value.searchWeb, watchBilibili: value.watchBilibili, useBilibiliAccount: value.useBilibiliAccount,
        ...(value.readDanmaku !== undefined || current.policy.readDanmaku !== undefined
          ? { readDanmaku: value.readDanmaku ?? current.policy.readDanmaku } : {}),
        ...(value.readHotComments !== undefined || current.policy.readHotComments !== undefined
          ? { readHotComments: value.readHotComments ?? current.policy.readHotComments } : {}),
        dailyTasks: value.dailyTasks, dailyReadingUnits: value.dailyReadingUnits, dailyVideos: value.dailyVideos,
        dailyModelCalls: value.dailyModelCalls, videoQueue: selectBilibiliVideos(value.videoQueue).map(video => video.url),
      }
      const nextAt = policy.enabled ? current.nextAt ?? at + authorIdleDelay : null
      this.db.prepare(`INSERT INTO author_online_policy (singleton, content, nextAt) VALUES (1, ?, ?)
        ON CONFLICT(singleton) DO UPDATE SET content = excluded.content, nextAt = excluded.nextAt`)
        .run(JSON.stringify(policy), nextAt)
      return policy
    }).immediate()
  }

  defer(nextAt: number) {
    if (this.closed) return
    this.db.prepare('UPDATE author_online_policy SET nextAt = ? WHERE singleton = 1').run(nextAt)
  }

  used(day: string): AuthorAutonomyUsage {
    const used: AuthorAutonomyUsage = { tasks: 0, readingUnits: 0, videos: 0, modelCalls: 0 }
    if (this.closed) return used
    const rows = this.db.prepare('SELECT resource, COUNT(*) AS n FROM author_autonomy_usage WHERE day = ? GROUP BY resource')
      .all(day) as Array<{ resource: keyof AuthorAutonomyUsage; n: number }>
    for (const { resource, n } of rows) if (resourceKeys.includes(resource)) used[resource] = n
    return used
  }

  reserve(operationId: string, resource: keyof AuthorAutonomyUsage, day: string, at: number, limit: number,
    extra?: () => boolean) {
    if (this.closed) return false
    return this.db.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM author_autonomy_usage WHERE operationId = ?').get(operationId)) return false
      if (this.used(day)[resource] >= limit && !extra?.()) return false
      this.db.prepare('INSERT INTO author_autonomy_usage VALUES (?, ?, ?, ?)').run(operationId, day, resource, at)
      return true
    }).immediate()
  }

  release(operationId: string) {
    if (this.closed) return
    this.db.prepare('DELETE FROM author_autonomy_usage WHERE operationId = ?').run(operationId)
  }

  begin(run: Pick<AuthorActivitySummary, 'id' | 'at' | 'kind' | 'trigger' | 'title'>) {
    if (this.closed) return
    const title = publicText(run.title, 180) || '已隐藏活动主题'
    this.db.prepare(`INSERT OR IGNORE INTO author_activity_runs (id, at, kind, trigger, title, status)
      VALUES (?, ?, ?, ?, ?, 'running')`).run(run.id, run.at, run.kind, run.trigger, title)
  }

  finish(id: string, status: AuthorActivityStatus, code: string | null, at: number) {
    if (this.closed) return
    this.db.prepare(`UPDATE author_activity_runs SET status = ?, code = ?, finishedAt = ?
      WHERE id = ? AND status = 'running'`).run(status, boundedId(code) ? code : null, at, id)
  }

  append(id: string, stepKey: string, input: AuthorActivityEventDraft, at = Date.now()) {
    if (this.closed) return
    if (!boundedId(id) || typeof stepKey !== 'string' || !stepKey.trim() || stepKey.length > 300 ||
      hasControl(stepKey)) throw new Error('AUTHOR_ACTIVITY_INVALID_ID')
    const event = eventData(input)
    if (!event) return
    this.db.prepare(`INSERT OR IGNORE INTO author_activity_events (runId, seq, stepKey, at, content)
      SELECT ?, COALESCE((SELECT MAX(seq) FROM author_activity_events WHERE runId = ?), 0) + 1, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM author_activity_runs WHERE id = ?)`).run(id, id, stepKey, at, JSON.stringify(event), id)
  }

  detail(id: string): AuthorActivityDetail | null {
    if (this.closed) return null
    if (!boundedId(id)) throw new Error('AUTHOR_ACTIVITY_INVALID_ID')
    const row = this.db.prepare('SELECT * FROM author_activity_runs WHERE id = ?').get(id) as AuthorActivitySummary | undefined
    if (!row) return null
    const events = this.db.prepare('SELECT seq, at, content FROM author_activity_events WHERE runId = ? ORDER BY seq LIMIT 300')
      .all(id) as Array<{ seq: number; at: number; content: string }>
    return { ...row, events: events.map(({ seq, at, content }) => ({ ...JSON.parse(content), seq, at }) as AuthorActivityEvent) }
  }

  page(input: AuthorActivityQuery = {}): AuthorActivityPage {
    if (this.closed) return { items: [], nextBefore: null }
    const { before, limit = 30, kind, status, text } = input
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      (before && (!Number.isSafeInteger(before.at) || !boundedId(before.id))) ||
      (kind && !activityKinds.includes(kind)) || (status && !activityStatuses.includes(status)) ||
      (text !== undefined && (typeof text !== 'string' || text.length > 160))) throw new Error('AUTHOR_ACTIVITY_INVALID_FILTER')
    const rows = this.db.prepare(`SELECT * FROM author_activity_runs r
      WHERE (@beforeAt IS NULL OR (r.at, r.id) < (@beforeAt, @beforeId))
        AND (@kind IS NULL OR r.kind = @kind) AND (@status IS NULL OR r.status = @status)
        AND (@q = '' OR instr(lower(r.title), lower(@q)) > 0
          OR EXISTS (SELECT 1 FROM author_activity_events e WHERE e.runId = r.id AND instr(lower(e.content), lower(@q)) > 0))
      ORDER BY r.at DESC, r.id DESC LIMIT @limit`)
      .all({ beforeAt: before?.at ?? null, beforeId: before?.id ?? '', kind: kind ?? null, status: status ?? null,
        q: publicText(text?.trim() ?? '', 160), limit: limit + 1 }) as AuthorActivitySummary[]
    const items = rows.slice(0, limit)
    const last = items.at(-1)
    return { items, nextBefore: rows.length > limit && last ? { at: last.at, id: last.id } : null }
  }

  visits(input: AuthorVisitQuery = {}, reference?: (id: string) => {
    title: string; source?: string; abstract: string; locator?: string; status: string
  } | null | undefined, readingNote?: (id: string) => ExperienceNote | undefined): AuthorVisitPage {
    if (this.closed) return { items: [], nextBefore: null }
    const { before, limit = 30, activityId, kind, text } = input ?? {}
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      (before && (!Number.isSafeInteger(before.at) || !boundedId(before.activityId) ||
        !Number.isSafeInteger(before.seq) || before.seq < 1)) ||
      (activityId !== undefined && !boundedId(activityId)) ||
      (kind !== undefined && !['web', 'bilibili', 'reading'].includes(kind)) ||
      (text !== undefined && (typeof text !== 'string' || text.length > 160))) throw new Error('AUTHOR_ACTIVITY_INVALID_FILTER')
    const rows = this.db.prepare(`SELECT r.kind, r.title, e.at, e.runId AS activityId, e.seq, e.content
      FROM author_activity_events e JOIN author_activity_runs r ON r.id = e.runId
      WHERE json_extract(e.content, '$.type') IN ('open', 'reading')
        AND r.kind IN ('web', 'bilibili', 'reading')
        AND (@kind IS NULL OR r.kind = @kind)
        AND (@activityId IS NULL OR e.runId = @activityId)
        AND (@beforeAt IS NULL OR (e.at, e.runId, e.seq) < (@beforeAt, @beforeId, @beforeSeq))
        AND (@q = '' OR instr(lower(r.title), lower(@q)) > 0 OR instr(lower(e.content), lower(@q)) > 0)
      ORDER BY e.at DESC, e.runId DESC, e.seq DESC LIMIT @limit`)
      .all({ kind: kind ?? null, activityId: activityId ?? null, beforeAt: before?.at ?? null, beforeId: before?.activityId ?? '',
        beforeSeq: before?.seq ?? 0, q: publicText(text?.trim() ?? '', 160), limit: limit + 1 }) as
      Array<Pick<AuthorVisit, 'kind' | 'title' | 'at' | 'activityId' | 'seq'> & { content: string }>
    const details = new Map<string, AuthorActivityDetail | null>()
    const items = rows.slice(0, limit).map(({ content, ...row }): AuthorVisit => {
      const item = JSON.parse(content) as Extract<AuthorActivityEventDraft, { type: 'open' | 'reading' }>
      if (!details.has(row.activityId)) details.set(row.activityId, this.detail(row.activityId))
      const events = details.get(row.activityId)?.events ?? []
      const visit: AuthorVisit = { ...row, locators: [], notes: [] }
      if (item.type === 'reading') {
        visit.notes = (item.noteIds ?? []).flatMap(id => {
          const note = readingNote?.(id)
          return note && note.sourceId === item.sourceId ? [{ id, title: note.chapterTitle ?? item.title,
            text: [note.notice, note.reaction, note.question, note.resolution].filter(Boolean).join('\n'),
            locator: 'L' + note.startLine + '-' + note.endLine }] : []
        })
        return { ...visit, title: item.title, sourceId: item.sourceId, locator: item.locator,
          locators: item.locator ? [item.locator] : [], coverage: 'ok' }
      }
      visit.url = item.url
      const discovery = events.find(event => event.type === 'discovered' && event.url === item.url)
      if (discovery?.type === 'discovered' && discovery.origin) visit.discovery = { origin: discovery.origin, fromUrl: discovery.fromUrl }
      const sources = events.filter((event): event is Extract<AuthorActivityEvent, { type: 'source' }> =>
        event.type === 'source' && (event.visitUrl ?? event.url) === item.url)
      const models = events.filter((event): event is Extract<AuthorActivityEvent, { type: 'model' }> =>
        event.type === 'model' && event.url === item.url)
      const requested = models.find(event => event.phase === 'requested')
      const returned = models.find(event => event.phase === 'returned')
      const source = sources.find(event => event.coverage === 'ok') ??
        sources.find(event => event.coverage === 'partial') ?? sources[0]
      if (source) {
        visit.coverage = source.coverage
        visit.title = source.title || sources.find(event => event.title)?.title || visit.title
        visit.subtitle = sources.find(event => event.subtitle)?.subtitle
        visit.danmaku = sources.find(event => event.danmaku)?.danmaku
        visit.hotComments = sources.find(event => event.hotComments)?.hotComments
        const media = sources.flatMap(event => event.media ? [event.media] : [])
        if (media.length) visit.media = [...new Map(media.map(item => [item.kind, item])).values()]
        visit.locators = [...new Set(sources.flatMap(event => event.locators))]
      }
      if (requested) visit.model = { name: requested.name, requestedAt: requested.at, returnedAt: returned?.at,
        locators: requested.locators, fragmentCount: requested.fragmentCount,
        ...(requested.inputs ? { inputs: requested.inputs } : {}) }
      const sourceUrls = new Set([item.url, ...sources.map(event => event.url)])
      const refs = new Set(events.flatMap(event => event.type === 'saved' ? event.ids : []))
      for (const id of refs) {
        const note = reference?.(id)
        if (note?.source && sourceUrls.has(activityUrl(note.source)) && note.status === 'active') {
          visit.notes.push({ id, title: note.title, text: note.abstract, locator: note.locator })
        }
      }
      return visit
    })
    const last = items.at(-1)
    return { items, nextBefore: rows.length > limit && last ? { at: last.at, activityId: last.activityId, seq: last.seq } : null }
  }

  redactReadingSource(sourceId: string) {
    if (this.closed || !boundedId(sourceId)) return
    this.db.prepare(`UPDATE author_activity_events SET content = ?
      WHERE json_extract(content, '$.type') = 'reading' AND json_extract(content, '$.sourceId') = ?`)
      .run(JSON.stringify({ type: 'decision', reason: '原书已移除' }), sourceId)
  }

  clear(before = Date.now()) {
    if (this.closed) return 0
    return this.db.transaction(() => {
      const ids = this.db.prepare(`SELECT id FROM author_activity_runs WHERE at <= ? AND status <> 'running'`).pluck().all(before)
      const remove = this.db.prepare('DELETE FROM author_activity_events WHERE runId = ?')
      for (const id of ids) remove.run(id)
      return this.db.prepare(`DELETE FROM author_activity_runs WHERE at <= ? AND status <> 'running'`).run(before).changes
    }).immediate()
  }

  prune(at: number) {
    if (this.closed) return
    this.clear(at - retention)
  }

  close() {
    this.closed = true
  }
}
