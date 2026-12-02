import type Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import type { AuthorGrowthObservation, AuthorGrowthProfile, AuthorGrowthState } from '../../src/shared/author-growth'

const defaults: AuthorGrowthProfile = {
  revision: 0,
  values: ['从人物处境理解冲突', '表达尽量具体好懂', '区分事实与猜测', '遵循本书的事实、章纲和视角'],
  interests: ['人物对白', '叙事节奏', '社会职业细节', '现实梗的由来'],
  diaryEnabled: true,
  mailEnabled: false,
  desktopMailEnabled: false,
  proactiveDailyLimit: 2,
  proactiveQuietHours: 6,
  autoCollectHosts: [],
  autoCollectDailyLimit: 2,
}

const hostPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

function cleanList(value: unknown, length: number, count: number): string[] {
  if (!Array.isArray(value) || value.length > count || value.some(item =>
    typeof item !== 'string' || !item.trim() || item.length > length || item.includes('\0'))) {
    throw new Error('AUTHOR_GROWTH_INVALID_SETTINGS')
  }
  return [...new Set(value.map(item => item.trim()))]
}

interface ObservationRow {
  id: string
  day: string
  at: number
  notified: number
  diary: number
  readAt: number | null
  content: string
}

function localDay(timeZone: string, at: number) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at)
  return ['year', 'month', 'day'].map(key => parts.find(part => part.type === key)?.value).join('-')
}

export class AuthorGrowthRepository {
  constructor(private readonly db: Database.Database, private readonly authorId: string) {
    db.exec(`CREATE TABLE IF NOT EXISTS author_growth_profiles (authorId TEXT PRIMARY KEY NOT NULL, content TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS author_growth_observations (
        id TEXT PRIMARY KEY NOT NULL, authorId TEXT NOT NULL, day TEXT NOT NULL, at INTEGER NOT NULL,
        diary INTEGER NOT NULL, notified INTEGER NOT NULL, readAt INTEGER, content TEXT NOT NULL
      ); CREATE INDEX IF NOT EXISTS author_growth_observations_by_day ON author_growth_observations(authorId, day, at);
      CREATE TABLE IF NOT EXISTS author_reference_intake (
        id TEXT PRIMARY KEY NOT NULL, authorId TEXT NOT NULL, day TEXT NOT NULL, profileRevision INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('candidate','auto')), deletedAt INTEGER
      ); CREATE INDEX IF NOT EXISTS author_reference_intake_by_day ON author_reference_intake(authorId, day, kind)`)
  }

  profile(): AuthorGrowthProfile {
    const row = this.db.prepare('SELECT content FROM author_growth_profiles WHERE authorId = ?').get(this.authorId) as
      { content: string } | undefined
    return { ...structuredClone(defaults), ...(row ? JSON.parse(row.content) as AuthorGrowthProfile : {}) }
  }

  settings(input: AuthorGrowthProfile) {
    if (!Number.isSafeInteger(input?.revision) || typeof input.diaryEnabled !== 'boolean' || typeof input.mailEnabled !== 'boolean' ||
      (input.desktopMailEnabled !== undefined && typeof input.desktopMailEnabled !== 'boolean') ||
      (input.proactiveDailyLimit !== undefined && (!Number.isInteger(input.proactiveDailyLimit) || input.proactiveDailyLimit < 0 || input.proactiveDailyLimit > 10)) ||
      (input.proactiveQuietHours !== undefined && (!Number.isInteger(input.proactiveQuietHours) || input.proactiveQuietHours < 0 || input.proactiveQuietHours > 48))) {
      throw new Error('AUTHOR_GROWTH_INVALID_SETTINGS')
    }
    const { diaryEnabled, mailEnabled } = input
    const values = cleanList(input.values, 160, 12)
    const interests = cleanList(input.interests, 48, 12)
    const hosts = input.autoCollectHosts === undefined ? undefined : cleanList(input.autoCollectHosts, 180, 15).map(host => host.toLowerCase())
    if (hosts?.some(host => !hostPattern.test(host)) || (input.autoCollectDailyLimit !== undefined &&
      (!Number.isSafeInteger(input.autoCollectDailyLimit) || input.autoCollectDailyLimit < 1 || input.autoCollectDailyLimit > 5))) {
      throw new Error('AUTHOR_GROWTH_INVALID_COLLECTION_RULE')
    }
    return this.db.transaction(() => {
      const prior = this.profile()
      if (input.revision !== prior.revision) throw new Error('AUTHOR_GROWTH_REVISION_CONFLICT')
      const profile = { revision: prior.revision + 1, values, interests, diaryEnabled, mailEnabled,
        desktopMailEnabled: input.desktopMailEnabled ?? prior.desktopMailEnabled ?? false,
        proactiveDailyLimit: input.proactiveDailyLimit ?? prior.proactiveDailyLimit,
        proactiveQuietHours: input.proactiveQuietHours ?? prior.proactiveQuietHours,
        autoCollectHosts: hosts === undefined ? prior.autoCollectHosts ?? [] : [...new Set(hosts)],
        autoCollectDailyLimit: input.autoCollectDailyLimit ?? prior.autoCollectDailyLimit ?? 2 }
      this.db.prepare(`INSERT INTO author_growth_profiles (authorId, content) VALUES (?, ?)
        ON CONFLICT(authorId) DO UPDATE SET content = excluded.content`).run(this.authorId, JSON.stringify(profile))
      return profile
    }).immediate()
  }

  intake(id: string, url: string, coverage: 'ok' | 'partial', timeZone: string, at = Date.now()): 'active' | 'candidate' | 'removed' {
    const previous = this.db.prepare('SELECT kind, deletedAt FROM author_reference_intake WHERE id = ? AND authorId = ?')
      .get(id, this.authorId) as { kind: 'candidate' | 'auto'; deletedAt: number | null } | undefined
    if (previous) return previous.deletedAt !== null ? 'removed' : previous.kind === 'auto' ? 'active' : 'candidate'
    const profile = this.profile()
    const day = localDay(timeZone, at)
    const host = new URL(url).hostname.toLowerCase()
    const eligible = coverage === 'ok' && Boolean(profile.autoCollectHosts?.includes(host))
    const { count } = this.db.prepare(`SELECT count(*) AS count FROM author_reference_intake
      WHERE authorId = ? AND day = ? AND kind = 'auto'`).get(this.authorId, day) as { count: number }
    const auto = eligible && count < (profile.autoCollectDailyLimit ?? 2)
    this.db.prepare('INSERT INTO author_reference_intake VALUES (?, ?, ?, ?, ?, NULL)')
      .run(id, this.authorId, day, profile.revision, auto ? 'auto' : 'candidate')
    return auto ? 'active' : 'candidate'
  }

  deleteIntake(id: string) {
    this.db.prepare('UPDATE author_reference_intake SET deletedAt = coalesce(deletedAt, ?) WHERE id = ? AND authorId = ?')
      .run(Date.now(), id, this.authorId)
    // The observation text mixes all its references. Removing one invalidates that summary, while the other references survive.
    this.db.prepare(`UPDATE author_growth_observations SET diary = 0, readAt = coalesce(readAt, ?), content = '{"removed":true}'
      WHERE authorId = ? AND EXISTS (SELECT 1 FROM json_each(content, '$.referenceIds') WHERE value = ?)`)
      .run(Date.now(), this.authorId, id)
  }

  record(observation: AuthorGrowthObservation, timeZone: string, at = Date.now(), sourceKeys = observation.referenceIds) {
    const { diaryEnabled, mailEnabled, proactiveDailyLimit = 2, proactiveQuietHours = 6 } = this.profile()
    if ((!diaryEnabled && !mailEnabled) || (!observation.referenceIds.length && !observation.experienceEvidence?.length) || !sourceKeys.length) return
    const ids = [...new Set(sourceKeys)].sort()
    const id = createHash('sha256').update(JSON.stringify([this.authorId, ids])).digest('hex')
    const day = localDay(timeZone, at)
    return this.db.transaction(() => {
      const sent = this.db.prepare(`SELECT count(CASE WHEN day = ? THEN 1 END) AS today, max(at) AS latest
        FROM author_growth_observations WHERE authorId = ? AND notified = 1`).get(day, this.authorId) as { today: number; latest: number | null }
      const notify = mailEnabled && sent.today < proactiveDailyLimit &&
        (sent.latest === null || at - sent.latest >= proactiveQuietHours * 3_600_000)
      const inserted = this.db.prepare(`INSERT OR IGNORE INTO author_growth_observations
        (id, authorId, day, at, diary, notified, content) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(id, this.authorId, day, at, Number(diaryEnabled), Number(notify), JSON.stringify(observation))
      return inserted.changes && notify ? id : undefined
    }).immediate()
  }

  unreadCount() {
    return (this.db.prepare(`SELECT count(*) AS count FROM author_growth_observations WHERE authorId = ? AND notified = 1 AND readAt IS NULL`)
      .get(this.authorId) as { count: number }).count
  }

  unread(id: string) {
    return Boolean(this.db.prepare(`SELECT 1 FROM author_growth_observations WHERE id = ? AND authorId = ? AND notified = 1 AND readAt IS NULL`)
      .get(id, this.authorId))
  }

  observationCount() {
    return (this.db.prepare(`SELECT count(*) AS count FROM author_growth_observations
      WHERE authorId = ? AND json_extract(content, '$.removed') IS NULL`)
      .get(this.authorId) as { count: number }).count
  }

  state(): AuthorGrowthState {
    const parse = (row: ObservationRow) => JSON.parse(row.content) as AuthorGrowthObservation
    const diary = new Map<string, AuthorGrowthState['diary'][number]>()
    const recent = this.db.prepare(`SELECT * FROM author_growth_observations WHERE authorId = ? AND diary = 1
      ORDER BY day DESC, at DESC, id DESC LIMIT 90`).all(this.authorId) as ObservationRow[]
    for (const row of recent) {
      const existing = diary.get(row.day) ?? { id: row.day, day: row.day, entries: [] }
      existing.entries.push(parse(row))
      diary.set(row.day, existing)
    }
    const inbox = this.db.prepare(`SELECT * FROM author_growth_observations WHERE authorId = ? AND notified = 1
      AND json_extract(content, '$.removed') IS NULL
      ORDER BY at DESC, id DESC LIMIT 100`).all(this.authorId) as ObservationRow[]
    return { profile: this.profile(), diary: [...diary.values()], inbox: inbox.map(row => ({ ...parse(row),
      id: row.id, createdAt: row.at, readAt: row.readAt })) }
  }

  markRead(id: string) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || !this.db.prepare(`UPDATE author_growth_observations
      SET readAt = coalesce(readAt, ?) WHERE id = ? AND authorId = ? AND notified = 1
      AND json_extract(content, '$.removed') IS NULL`).run(Date.now(), id, this.authorId).changes) {
      throw new Error('AUTHOR_GROWTH_MAIL_NOT_FOUND')
    }
  }
}
