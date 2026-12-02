import type Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import type { ExperienceNote } from '../../src/shared/author-experience'
import type { AuthorGrowthExperienceEvidence } from '../../src/shared/author-growth'
import type { AuthorStyleEvidence } from '../../src/shared/author-studio'
import type { AuthorExperienceRepository } from '../repositories/author-experience-repository'
import type { AuthorGrowthRepository } from '../repositories/author-growth-repository'
import { AuthorMemoryRepository, readStyleEvidence, type AuthorMemoryScope } from '../repositories/author-memory-repository'

const patterns = [
  { id: 'payoff', tags: ['伏笔回收', '铺垫回收', '伏笔兑现', '前后呼应'],
    title: '用后续行动兑现先前细节', text: '如果一个细节在首次出现时已经合乎当下情境，可以考虑在后续人物选择中重现它，让读者自己看见前后联系。',
    useWhen: '伏笔已有自然的当场用途，后文人物又有理由碰到或使用它。',
    counterexample: '前文没有可靠依据时，重复出现只会让回收显得生硬。' },
  { id: 'disclosure', tags: ['延迟披露', '信息差', '有限视角', '视角控制'],
    title: '按视角分次交代线索', text: '当读者需要和人物一起追问时，先给当场能察觉的后果，等人物获得足够依据再揭晓。',
    useWhen: '章纲允许暂时保留疑问，关键人物有合理的认知限制。',
    counterexample: '已有足够依据，或者理解当场决定必须先知道事实时，应及时交代。' },
  { id: 'agency', tags: ['自行纠错', '人物主动性', '人物自主选择', '自主抉择'],
    title: '把关键动作交给作出选择的人', text: '可以让其他人物提供线索或留出机会，把发现、决定和承担后果保留给故事里要发生变化的人。',
    useWhen: '场景在表现独立、成长、责任变化或关系转变。',
    counterexample: '紧急情况下，经验更丰富的人立即接手也可能更合情境。' },
  { id: 'consequence', tags: ['行动代价', '人物抉择', '选择与代价', '代价与收益'],
    title: '让选择在剧情里付出具体代价', text: '人物作出决定之后，考虑用一个可见的后果让读者明白他得到了什么、放弃了什么。',
    useWhen: '几种选择都有道理，读者需要从后果看懂人物轻重取舍。',
    counterexample: '过场的日常动作可简写，硬加损失会拖慢正文。' },
  { id: 'dialogue', tags: ['对白潜台词', '对话潜台词', '人物语域', '角色语域'],
    title: '让对白体现眼前的关系和目的', text: '写对白时，可以先决定说话的人想让对方怎么做，再用两人的关系、经验与处境决定怎么开口。',
    useWhen: '几个人的目标或彼此熟悉程度不同，措辞能推进当场行动。',
    counterexample: '必须立刻说明步骤或危险时，优先交代清楚。' },
  { id: 'detail', tags: ['生活细节', '职业细节', '环境细节', '动作细节'],
    title: '挑能影响人物行动的细节', text: '一个地点、习惯或物件同时影响当场做法时，可让人物用起来，读者便能在行动中理解细节。',
    useWhen: '细节具体、符合本书设定，而且对人物当前的选择有用。',
    counterexample: '气氛或留白就是本段任务时，可保留少量不推动事件的细节。' },
] as const
const automaticCraft = '按已读证据与原创试写收录'
const revisedCraft = '据后文证据更新试写心得'

function compact(value: string, max = 300) {
  return value.trim().replace(/\0/g, '').slice(0, max)
}

function includesPattern(note: ExperienceNote, pattern: (typeof patterns)[number]) {
  if (/不喜欢|不适用|不认可|不认同|不赞成|不自然|反感|反例|生硬|牵强/.test(
    [note.feedback, note.reaction, note.resolution].filter(Boolean).join('\n'))) return false
  const matches = new Set(note.experience?.tags.map(value => value.normalize('NFKC').trim()))
  return pattern.tags.some(tag => matches.has(tag))
}

type Evidence = AuthorGrowthExperienceEvidence[]
type EvidenceOwner = { id: string; authorId: string; raw: string }
const exists = (db: Database.Database, table: string) => Boolean(db.prepare(
  "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table))

function evidenceRows(db: Database.Database, table: 'author_memories' | 'author_growth_observations') {
  const column = table === 'author_memories' ? 'styleJson' : 'content'
  if (!exists(db, table) || !(db.pragma(`table_info(${table})`) as Array<{ name: string }>).some(info => info.name === column)) return []
  return db.prepare(`SELECT id, authorId, ${column} AS raw FROM ${table} WHERE
    CASE WHEN json_valid(${column}) THEN json_type(${column}, '$.experienceEvidence') END = 'array'`)
    .all() as EvidenceOwner[]
}

function affected(rows: EvidenceOwner[], sourceMatches: (id: string) => boolean) {
  return rows.filter(row => {
    const { experienceEvidence } = JSON.parse(row.raw) as { experienceEvidence: Evidence }
    return experienceEvidence.some(item => typeof item?.sourceId === 'string' && sourceMatches(item.sourceId))
  })
}

function redactGrowth(db: Database.Database, sourceMatches: (id: string) => boolean) {
  const rows = affected(evidenceRows(db, 'author_growth_observations'), sourceMatches)
  if (!rows.length) return
  // Keep the notification slot claimed after removal without retaining source details.
  const remove = db.prepare(`UPDATE author_growth_observations
    SET diary = 0, readAt = coalesce(readAt, ?), content = '{"removed":true}' WHERE id = ?`)
  for (const row of rows) remove.run(Date.now(), row.id)
}

function revokeMemory(db: Database.Database, memory: AuthorMemoryRepository | undefined, sourceMatches: (id: string) => boolean) {
  const rows = affected(evidenceRows(db, 'author_memories'), sourceMatches)
  if (!rows.length) return
  const store = memory ?? new AuthorMemoryRepository(db)
  for (const row of rows) {
    const scope = { authorId: row.authorId, bookId: null }
    const candidate = store.get(scope, row.id)
    if (candidate && candidate.status !== 'deleted') store.mutate(scope, { id: row.id, expectedRevision: candidate.revision, action: 'delete' })
  }
}

/** A trial source can continue to provide review material, but its techniques
 * must stop participating in the formal writing snapshot. Keep the candidate
 * text and evidence so the owner can review it later. */
function downgradeMemory(db: Database.Database, memory: AuthorMemoryRepository | undefined, sourceMatches: (id: string) => boolean) {
  const rows = affected(evidenceRows(db, 'author_memories'), sourceMatches)
  if (!rows.length) return
  const store = memory ?? new AuthorMemoryRepository(db)
  for (const row of rows) {
    const scope = { authorId: row.authorId, bookId: null }
    const candidate = store.get(scope, row.id)
    if (candidate?.status === 'effective') {
      store.mutate(scope, { id: row.id, expectedRevision: candidate.revision, action: 'disable',
        reason: '试学来源降级，等待候选复核' })
    }
  }
}

/** Apply source deletions or downgrades already replayed onto a temporary restore database. */
export function pruneExperienceGrowth(db: Database.Database) {
  const sourceAvailable = exists(db, 'author_reading_sources')
  const search = sourceAvailable ? db.prepare('SELECT usage FROM author_reading_sources WHERE id = ?').pluck() : null
  return db.transaction(() => {
    redactGrowth(db, id => search?.get(id) === undefined)
    downgradeMemory(db, undefined, id => search?.get(id) === 'trial')
    revokeMemory(db, undefined, id => search?.get(id) !== 'writing' && search?.get(id) !== 'trial')
  }).immediate()
}

export class AuthorExperienceGrowthService {
  private readonly scope: AuthorMemoryScope

  constructor(
    private readonly db: Database.Database,
    authorId: string,
    private readonly reading: AuthorExperienceRepository,
    private readonly growth: AuthorGrowthRepository,
    private readonly memory: AuthorMemoryRepository,
  ) {
    this.scope = { authorId, bookId: null }
  }

  afterReading(sourceId: string, committedNotes: ExperienceNote[], timeZone: string, at = Date.now()) {
    if (!committedNotes.length) return
    return this.db.transaction(() => {
      const source = this.reading.source(sourceId)
      const resolved = committedNotes.find(note => note.sourceId === sourceId && note.resolvedAt && note.resolution)
      if (source.usage === 'writing') {
        for (const note of committedNotes) this.rememberCraft(note)
        this.suggestFromPatterns(sourceId, committedNotes)
      }
      const shared = committedNotes.find(note => note.sourceId === sourceId && note.craft && note.evidence && note.share)
      const lead = resolved ?? shared
      if (!lead) return
      const evidence = this.evidence(lead)
      return this.growth.record({
        topic: resolved ? '读到后文，想和你聊聊' : '读到一段喜欢的写法',
        text: resolved ? [
          resolved.question ? '先前我在想：' + compact(resolved.question) : '我起先注意到：' + compact(resolved.notice),
          '读到后文以后：' + compact(resolved.resolution ?? '', 450),
          '你觉得这个安排有说服力吗？',
        ].join('\n') : compact(lead.share ?? '', 100),
        referenceIds: [], experienceEvidence: [evidence],
      }, timeZone, at, [resolved ? 'reading-revision:' + resolved.id + ':' + resolved.resolvedAt!.ordinal :
        'reading-craft-share:' + lead.id])
    }).immediate()
  }

  afterFeedback(noteId: string, proposePreference = false) {
    return this.db.transaction(() => {
      const note = this.reading.note(noteId)
      if (!note || this.reading.source(note.sourceId).usage !== 'writing') return
      if (proposePreference && note.feedback) {
        return this.propose('reading-feedback:' + note.id, '来自你点评的写作偏好', compact(note.feedback, 1200), [note],
          '适用范围以你的点评为准。提交审批时可补充条件。', undefined, true)
      }
      return this.suggestFromPatterns(note.sourceId, [note])
    }).immediate()
  }

  private evidence(note: ExperienceNote): AuthorGrowthExperienceEvidence {
    const title = compact(this.reading.source(note.sourceId).title, 100)
    const latest = note.revisits?.at(-1)
    const locator = `${title} · 第 ${note.ordinal} 段 · L${note.startLine}–${note.endLine}` +
      (latest ? ` · 第 ${latest.ordinal} 段 L${latest.startLine}–${latest.endLine} 更新判断` :
        note.resolvedAt ? ` · 在第 ${note.resolvedAt.ordinal} 段更新判断` : '')
    return { sourceId: note.sourceId, noteId: note.id, revision: note.revision, locator }
  }

  private rememberCraft(note: ExperienceNote) {
    const key = 'reading-craft:' + JSON.stringify([
      note.craft?.technique.normalize('NFKC').toLowerCase().replace(/\s+/gu, ''),
      note.craft?.boundary.normalize('NFKC').toLowerCase().replace(/\s+/gu, ''),
    ])
    const fingerprint = createHash('sha256').update(key).digest('hex')
    const prior = this.db.prepare(`SELECT id FROM author_memories WHERE authorId = ? AND bookId IS NULL
      AND fingerprint = ?`).get(this.scope.authorId, fingerprint) as { id: string } | undefined
    const existing = prior && this.memory.get(this.scope, prior.id)
    const autoManaged = existing && this.memory.history(this.scope, existing.id).every(change =>
      change.action === 'propose' || change.reason === automaticCraft || change.reason === revisedCraft)
    const craft = note.evidence && note.learning?.kind !== 'impression' ? note.craft : undefined
    if (!craft) {
      if (existing?.status === 'effective' && autoManaged) {
        this.memory.mutate(this.scope, { id: existing.id, expectedRevision: existing.revision,
          action: 'disable', reason: revisedCraft })
      }
      return
    }
    const evidence = this.evidence(note)
    const priorStyle = existing && readStyleEvidence(existing.styleJson)
    const experienceEvidence = [...new Map([...(priorStyle?.experienceEvidence ?? []), evidence]
      .map(item => [item.sourceId + ':' + item.noteId, item])).values()].slice(-20)
    const style: AuthorStyleEvidence & { experienceEvidence: Evidence } = {
      experienceEvidence,
      evidence: [...(priorStyle?.evidence ?? []), { locator: evidence.locator, observation: craft.why, relation: 'supports' as const }].slice(-20),
      examplePairs: [], expectedEffect: craft.outcome, verification: 'single',
      sceneTags: [...new Set([...(craft.tags ?? []), ...(note.experience?.tags ?? [])])].slice(0, 12),
      readingPractice: { ...craft, quote: (note.revisits?.at(-1) ?? note.evidence)?.quote, locator: evidence.locator },
    }
    const fields = {
      title: compact(craft.technique, 120), text: craft.technique,
      sourceLabel: '读书试写 · ' + compact(this.reading.source(note.sourceId).title, 100),
      sourceRef: evidence.locator, useWhen: craft.boundary, styleJson: JSON.stringify(style),
    }
    try {
      if (!existing) {
        const proposed = this.memory.propose({ ...this.scope, ...fields, kind: 'technique', sourceFingerprint: key })
        if (proposed.status === 'candidate') this.memory.mutate(this.scope, { id: proposed.id,
          expectedRevision: proposed.revision, action: 'approve', reason: automaticCraft })
      } else if (autoManaged && (existing.status === 'effective' || existing.status === 'disabled')) {
        const updated = this.memory.mutate(this.scope, { id: existing.id, expectedRevision: existing.revision,
          action: 'edit', patch: { ...fields, sourceRef: experienceEvidence.map(item => item.locator).join(' / ') },
          reason: revisedCraft })
        if (updated?.status === 'disabled') this.memory.mutate(this.scope, { id: updated.id,
          expectedRevision: updated.revision, action: 'enable', reason: revisedCraft })
      }
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'AUTHOR_MEMORY_FINGERPRINT_DELETED') throw error
    }
  }

  private suggestFromPatterns(sourceId: string, notes: ExperienceNote[]) {
    const existing = this.reading.eligible().filter(note => note.sourceId !== sourceId)
    const proposed = new Set(this.memory.list(this.scope).map(memory => memory.fingerprint))
    for (const pattern of patterns) {
      const key = 'reading-pattern:' + pattern.id
      if (proposed.has(createHash('sha256').update(key).digest('hex'))) continue
      const first = notes.find(note => note.sourceId === sourceId && includesPattern(note, pattern))
      const second = first && existing.find(note => includesPattern(note, pattern))
      if (!first || !second) continue
      const candidate = this.propose(key, pattern.title, pattern.text, [first, second],
        pattern.useWhen, pattern.counterexample, false)
      if (candidate?.revision === 1 && candidate.status === 'candidate') return candidate
    }
  }

  private propose(key: string, title: string, text: string, notes: ExperienceNote[], useWhen: string, counterexample: string | undefined, userFeedback: boolean) {
    const experienceEvidence = notes.map(note => this.evidence(note))
    const support: AuthorStyleEvidence & { experienceEvidence: Evidence } = {
      experienceEvidence,
      evidence: notes.map((note, index) => ({
        locator: experienceEvidence[index].locator,
        observation: compact(userFeedback ? note.feedback ?? '' : note.resolution || note.reaction || note.notice),
        relation: 'supports',
      })),
      examplePairs: [], sceneTags: [], expectedEffect: userFeedback ? '保留你明确提议的表达或剧情取舍。' : '尝试将在两本书里观察到的处理用于相近情境。',
      verification: 'preference',
    }
    try {
      return this.memory.propose({ ...this.scope, title, text, kind: 'preference', useWhen, counterexample,
        sourceLabel: userFeedback ? '用户阅历反馈' : '跨书阅历候选', sourceRef: experienceEvidence.map(item => item.locator).join(' / '),
        sourceFingerprint: key, styleJson: JSON.stringify(support) })
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'AUTHOR_MEMORY_FINGERPRINT_DELETED') throw error
    }
  }

  revokeSource(sourceId: string) {
    const usage = this.db.prepare('SELECT usage FROM author_reading_sources WHERE id = ?').pluck().get(sourceId)
    return this.db.transaction(() => usage === 'trial'
      ? downgradeMemory(this.db, this.memory, id => id === sourceId)
      : revokeMemory(this.db, this.memory, id => id === sourceId)).immediate()
  }

  removeSource(sourceId: string) {
    return this.db.transaction(() => {
      redactGrowth(this.db, id => id === sourceId)
      revokeMemory(this.db, this.memory, id => id === sourceId)
    }).immediate()
  }
}
