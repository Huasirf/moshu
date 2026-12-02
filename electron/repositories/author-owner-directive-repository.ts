import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type {
  OwnerDirective, OwnerDirectiveCapture, OwnerDirectiveChange, OwnerDirectiveContext, OwnerDirectiveScope,
} from '../../src/shared/author-learning'
import { digest, validReadingId } from './author-experience-repository'

export const ownerDirectiveTables = {
  author_owner_directives: 'id authorId messageId messageDigest revision quote guidance topic scope bookId chapterNumber taskId active at supersedes',
  author_owner_directive_changes: 'authorId requestId inputDigest directiveId',
} as const

type DirectiveRow = Omit<OwnerDirective, 'active'> & { active: number; messageDigest: string }

const explicit = /(?:请|你要|记住|以后|今后|往后|从现在起|写作时|写正文时|下次|这一章|本章|这本书|本书|这次|本次)[^。！？\n]{0,90}(?:不要|别|少让|少用|尽量|只写|只可|可以|必须|避免|优先|继续|记住|坚持|保留|保持|改成|写得|采用|用|让|把|提醒)|^(?:给我记住|别再|不要再|务必|请记住|请以后|优先按)/u
const discussion = /^(?:如果|假如|有人说|作者说|他说|她说|书上说|我猜|比如|举个例子|我在想|示例|假设|是不是|能不能|可不可以)/u
const topicMatchers = [
  ['dialogue', /对白|对话|台词|说话|话术/u],
  ['viewpoint', /视角|限知|旁白|叙述人称/u],
  ['disclosure', /披露|揭晓|揭开|泄露|剧透|悬念/u],
  ['agency', /主动性|主角的选择|关键动作|主角自己/u],
  ['detail', /生活细节|小动作|感官|描写/u],
  ['rhythm', /节奏|字数|篇幅|扩写|压缩/u],
] as const
const scopeOrder: Record<OwnerDirectiveScope, number> = { author: 0, book: 1, chapter: 2, task: 3 }

function plainUserInstruction(value: string) {
  return value.replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60/g, '\n')
    .replace(/^(?:\s*>)\s*.*$/gm, '')
    .replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"/g, '')
    .trim()
}

function inferredScope(text: string): OwnerDirectiveScope {
  if (/(?:这次|本次|本轮|这一稿|本稿)/u.test(text)) return 'task'
  if (/(?:这一章|本章|这章|当前章|第[一二三四五六七八九十百\d]+章)/u.test(text)) return 'chapter'
  if (/(?:这本书|本书|此书|这本小说|本部小说)/u.test(text)) return 'book'
  return 'author'
}

function scopeContext(scope: OwnerDirectiveScope, context: OwnerDirectiveContext) {
  const bookId = scope === 'author' ? null : context.bookId ?? null
  const chapterNumber = scope === 'chapter' || scope === 'task' ? context.chapterNumber ?? null : null
  const taskId = scope === 'task' ? context.taskId ?? null : null
  if ((scope === 'book' || scope === 'chapter') && !validReadingId(bookId) ||
    (scope === 'chapter' || chapterNumber !== null) && (!Number.isSafeInteger(chapterNumber) || Number(chapterNumber) < 1) ||
    (scope === 'task' && !validReadingId(taskId)) || (bookId !== null && !validReadingId(bookId))) return undefined
  return { bookId, chapterNumber, taskId }
}

function outward({ active, chapterNumber, taskId, messageDigest: _messageDigest, ...row }: DirectiveRow): OwnerDirective {
  return { ...row, active: active === 1, chapterNumber: chapterNumber ?? undefined, taskId: taskId ?? undefined }
}

export class AuthorOwnerDirectiveRepository {
  constructor(private readonly db: Database.Database, private readonly authorId: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS author_owner_directives (
        id TEXT PRIMARY KEY, authorId TEXT NOT NULL, messageId TEXT NOT NULL, messageDigest TEXT NOT NULL,
        revision INTEGER NOT NULL, quote TEXT NOT NULL, guidance TEXT NOT NULL, topic TEXT NOT NULL,
        scope TEXT NOT NULL, bookId TEXT, chapterNumber INTEGER, taskId TEXT, active INTEGER NOT NULL,
        at INTEGER NOT NULL, supersedes TEXT, UNIQUE(authorId, messageId)
      );
      CREATE INDEX IF NOT EXISTS author_owner_directive_scope_idx
        ON author_owner_directives(authorId, active, scope, bookId, chapterNumber, taskId);
      CREATE TABLE IF NOT EXISTS author_owner_directive_changes (
        authorId TEXT NOT NULL, requestId TEXT NOT NULL, inputDigest TEXT NOT NULL, directiveId TEXT NOT NULL,
        PRIMARY KEY(authorId, requestId)
      );
    `)
  }

  /** Accepts only a validated, actual user message saved through the conversation service. */
  capture(input: OwnerDirectiveCapture): OwnerDirective | null {
    if (!validReadingId(input?.messageId) || typeof input.text !== 'string' || input.text.length > 12000) {
      throw new Error('AUTHOR_DIRECTIVE_INVALID_MESSAGE')
    }
    const messageDigest = digest(input)
    return this.db.transaction(() => {
      const prior = this.db.prepare('SELECT * FROM author_owner_directives WHERE authorId = ? AND messageId = ?')
        .get(this.authorId, input.messageId) as DirectiveRow | undefined
      if (prior) {
        if (prior.messageDigest !== messageDigest) throw new Error('AUTHOR_DIRECTIVE_REPLAY_CONFLICT')
        return outward(prior)
      }
      const guidance = plainUserInstruction(input.text)
      if (!guidance || guidance.length > 1000 || discussion.test(guidance) || /[？?]\s*$/u.test(guidance) || !explicit.test(guidance)) return null
      const scope = inferredScope(guidance)
      const context = scopeContext(scope, input)
      if (!context) return null
      const topic = topicMatchers.find(([, matcher]) => matcher.test(guidance))?.[0] ?? digest(guidance.normalize('NFKC'))
      const id = randomUUID()
      const previous = this.replaceTopic(topic, scope, context)
      this.db.prepare(`INSERT INTO author_owner_directives
        (id, authorId, messageId, messageDigest, revision, quote, guidance, topic, scope, bookId, chapterNumber, taskId, active, at, supersedes)
        VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
        .run(id, this.authorId, input.messageId, messageDigest, input.text.trim(), guidance, topic, scope,
          context.bookId, context.chapterNumber, context.taskId, Date.now(), previous)
      return this.get(id)
    }).immediate()
  }

  private get(id: string) {
    const row = this.db.prepare('SELECT * FROM author_owner_directives WHERE authorId = ? AND id = ?')
      .get(this.authorId, id) as DirectiveRow | undefined
    return row ? outward(row) : null
  }

  private replaceTopic(topic: string, scope: OwnerDirectiveScope, context: NonNullable<ReturnType<typeof scopeContext>>, exclude = '') {
    const previous = this.db.prepare(`SELECT id FROM author_owner_directives
      WHERE authorId = ? AND id <> ? AND topic = ? AND scope = ? AND active = 1
      AND bookId IS ? AND chapterNumber IS ? AND taskId IS ? ORDER BY rowid DESC LIMIT 1`)
      .pluck().get(this.authorId, exclude, topic, scope, context.bookId, context.chapterNumber, context.taskId) as string | undefined
    if (previous) this.db.prepare('UPDATE author_owner_directives SET active = 0, revision = revision + 1 WHERE id = ?').run(previous)
    return previous ?? null
  }

  list(): OwnerDirective[] {
    return (this.db.prepare('SELECT * FROM author_owner_directives WHERE authorId = ? ORDER BY rowid DESC LIMIT 200')
      .all(this.authorId) as DirectiveRow[]).map(outward)
  }

  resolve(context: OwnerDirectiveContext = {}): OwnerDirective[] {
    const candidates = (this.db.prepare(`SELECT * FROM author_owner_directives WHERE authorId = ? AND active = 1 AND (
      scope = 'author' OR (scope = 'book' AND bookId = ?) OR (scope = 'chapter' AND bookId = ? AND chapterNumber = ?)
      OR (scope = 'task' AND taskId = ? AND (bookId IS NULL OR bookId = ?) AND (chapterNumber IS NULL OR chapterNumber = ?))
      ) ORDER BY rowid DESC`).all(this.authorId, context.bookId ?? null, context.bookId ?? null,
      context.chapterNumber ?? null, context.taskId ?? null, context.bookId ?? null, context.chapterNumber ?? null) as DirectiveRow[]).map(outward)
    const seen = new Set<string>()
    return candidates.sort((first, second) => scopeOrder[second.scope] - scopeOrder[first.scope])
      .filter(item => !seen.has(item.topic) && seen.add(item.topic))
  }

  assertCurrent(items: Array<Pick<OwnerDirective, 'id' | 'revision'>>) {
    for (const item of items) {
      const current = this.get(item.id)
      if (current?.revision !== item.revision || !current.active) throw new Error('AUTHOR_DIRECTIVE_CHANGED')
    }
  }

  change(input: OwnerDirectiveChange) {
    if (!validReadingId(input?.id) || !validReadingId(input.requestId) || !Number.isSafeInteger(input.expectedRevision) ||
      !['disable', 'scope'].includes(input.action)) throw new Error('AUTHOR_DIRECTIVE_INVALID_MUTATION')
    const inputDigest = digest(input)
    return this.db.transaction(() => {
      const replay = this.db.prepare('SELECT inputDigest, directiveId FROM author_owner_directive_changes WHERE authorId = ? AND requestId = ?')
        .get(this.authorId, input.requestId) as { inputDigest: string; directiveId: string } | undefined
      if (replay) {
        if (replay.inputDigest !== inputDigest) throw new Error('AUTHOR_DIRECTIVE_REPLAY_CONFLICT')
        return this.get(replay.directiveId)
      }
      const item = this.get(input.id)
      if (!item?.active || item.revision !== input.expectedRevision) throw new Error('AUTHOR_DIRECTIVE_REVISION_CONFLICT')
      if (input.action === 'disable') {
        this.db.prepare("UPDATE author_owner_directives SET active = 0, revision = revision + 1, quote = '', guidance = '' WHERE id = ?")
          .run(item.id)
      } else {
        if (!input.scope || !Object.hasOwn(scopeOrder, input.scope)) throw new Error('AUTHOR_DIRECTIVE_INVALID_SCOPE')
        const context = scopeContext(input.scope, { ...item, ...input })
        if (!context) throw new Error('AUTHOR_DIRECTIVE_INVALID_SCOPE')
        const previous = this.replaceTopic(item.topic, input.scope, context, item.id)
        this.db.prepare(`UPDATE author_owner_directives SET scope = ?, bookId = ?, chapterNumber = ?, taskId = ?,
          supersedes = coalesce(?, supersedes), revision = revision + 1 WHERE id = ?`)
          .run(input.scope, context.bookId, context.chapterNumber, context.taskId, previous, item.id)
      }
      this.db.prepare('INSERT INTO author_owner_directive_changes VALUES (?, ?, ?, ?)').run(this.authorId, input.requestId, inputDigest, item.id)
      return this.get(item.id)
    }).immediate()
  }
}
