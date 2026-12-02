import type Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import type { AuthorLessonAttempt, AuthorLessonFeedback, AuthorLessonFeedbackInput } from '../../src/shared/author-studio'
import { getAuthorLesson } from '../../src/shared/author-lessons'
import type { AuthorJobRepository } from '../repositories/author-job-repository'
import type { AuthorMemoryRepository } from '../repositories/author-memory-repository'
import { parseStyleCards, styleEvidencePrompt, styleSamples, type StyleLearningSource } from './style-learning-evidence'
import { sanitizeAuthorAssistantEvents } from '../../src/shared/author-reply'

const id = /^[\w-]{1,80}$/
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

export class AuthorLessonFeedbackService {
  private readonly active = new Set<string>()

  constructor(private readonly db: Database.Database, private readonly jobs: AuthorJobRepository,
    private readonly memories: AuthorMemoryRepository, private readonly authorId: string) {
    db.exec(`CREATE TABLE IF NOT EXISTS author_lesson_feedback (
      id TEXT PRIMARY KEY NOT NULL, authorId TEXT NOT NULL, attemptId TEXT NOT NULL REFERENCES author_jobs(id),
      digest TEXT NOT NULL, content TEXT NOT NULL, UNIQUE(authorId, digest)
    ); CREATE INDEX IF NOT EXISTS author_lesson_feedback_attempt ON author_lesson_feedback(authorId, attemptId)`)
  }

  private load(attemptId: string) {
    const job = typeof attemptId === 'string' && id.test(attemptId) ? this.jobs.get(attemptId) : null
    const lesson = getAuthorLesson(job?.lessonId)
    if (!job || job.authorId !== this.authorId || job.status !== 'completed' || job.intent !== 'lesson' || !lesson || !job.lessonStage) {
      throw new Error('AUTHOR_LESSON_ATTEMPT_NOT_FOUND')
    }
    const answer = sanitizeAuthorAssistantEvents(this.jobs.events(job.id)).reverse().find(event => event.type === 'assistant')?.data
      .replace(/\r\n?/g, '\n')
    if (!answer) throw new Error('AUTHOR_LESSON_ATTEMPT_NOT_FOUND')
    return { job, lesson, answer, responseHash: hash(answer) }
  }

  attempt(attemptId: string): AuthorLessonAttempt {
    const { answer, responseHash } = this.load(attemptId)
    const rows = this.db.prepare(`SELECT content FROM author_lesson_feedback WHERE attemptId = ? AND authorId = ?
      ORDER BY rowid DESC LIMIT 50`).all(attemptId, this.authorId) as Array<{ content: string }>
    return { answer, responseHash, feedback: rows.map(row => JSON.parse(row.content) as AuthorLessonFeedback) }
  }

  async submit(input: AuthorLessonFeedbackInput, signal: AbortSignal,
    generate: (system: string, content: string, signal: AbortSignal) => Promise<string>): Promise<AuthorLessonFeedback> {
    if (!input || typeof input.requestId !== 'string' || !id.test(input.requestId) || typeof input.feedback !== 'string' ||
      !input.feedback.trim() || input.feedback.length > 1600 || input.feedback.includes('\0')) throw new Error('AUTHOR_LESSON_INVALID_FEEDBACK')
    const { job, lesson, answer, responseHash } = this.load(input.attemptId)
    if (input.responseHash !== responseHash) throw new Error('AUTHOR_LESSON_RESPONSE_CHANGED')
    const selection = input.selection
    if (selection !== undefined && (!selection || !Number.isSafeInteger(selection.start) || !Number.isSafeInteger(selection.end) ||
      selection.start < 0 || selection.end <= selection.start || selection.end > answer.length ||
      selection.end - selection.start > 1600)) throw new Error('AUTHOR_LESSON_INVALID_SELECTION')
    const feedback = input.feedback.trim()
    const digest = hash(JSON.stringify([this.authorId, job.id, responseHash, lesson.version, feedback, selection?.start, selection?.end]))
    const existing = this.db.prepare('SELECT digest, content FROM author_lesson_feedback WHERE id = ?').get(input.requestId) as
      { digest: string; content: string } | undefined
    if (existing && existing.digest !== digest) throw new Error('AUTHOR_LESSON_FEEDBACK_CONFLICT')
    const previous = existing ?? this.db.prepare('SELECT content FROM author_lesson_feedback WHERE authorId = ? AND digest = ?')
      .get(this.authorId, digest) as { content: string } | undefined
    const saved = previous ? JSON.parse(previous.content) as AuthorLessonFeedback : undefined
    if (saved?.candidateId) return saved
    if (this.active.has(digest) || this.active.size >= 2) throw new Error('AUTHOR_LESSON_FEEDBACK_BUSY')
    const entry = saved ?? { requestId: input.requestId, attemptId: job.id, responseHash, feedback,
      ...(selection ? { selection: { start: selection.start, end: selection.end } } : {}),
      lessonVersion: lesson.version, createdAt: Date.now(), candidateId: null }
    if (!saved) this.db.prepare('INSERT INTO author_lesson_feedback VALUES (?, ?, ?, ?, ?)')
      .run(entry.requestId, this.authorId, job.id, digest, JSON.stringify(entry))
    this.active.add(digest)
    try {
      const source: StyleLearningSource = { kind: 'book', bookId: 'lesson-feedback', title: lesson.title,
        sha256: hash(feedback), fields: [{ key: 'writingStyle', text: feedback, truncated: false }] }
      const prompt = `${styleEvidencePrompt}\n只生成一张卡。s1 是本题用户写下的反馈，另附课次上下文只用于理解。只以反馈定位为依据。证据 quote 此处可以少于 8 字。`
      const excerpt = selection ? answer.slice(selection.start, selection.end) : answer.slice(0, 3200)
      const reply = await generate(prompt, JSON.stringify({ lesson: lesson.title, stage: job.lessonStage,
        attemptExcerpt: excerpt, samples: styleSamples(source) }), signal)
      signal.throwIfAborted()
      const cards = parseStyleCards(reply, source, 1)
      if (cards.length !== 1) throw new Error('AUTHOR_STYLE_INVALID_OUTPUT')
      const { style, ...card } = cards[0]
      const position = selection ? ` [${selection.start},${selection.end})` : ''
      for (const evidence of style.evidence) {
        evidence.locator = `课次反馈 ${entry.requestId} · ${evidence.locator.replace(/^writingStyle /, '')}`
      }
      return this.db.transaction(() => {
        const candidate = this.memories.propose({ ...card, authorId: this.authorId, bookId: null, kind: 'technique',
          sourceLabel: '写作课程反馈', sourceRef: `${lesson.title} v${lesson.version} · ${job.id}${position} · sha256:${responseHash}`,
          sourceFingerprint: `lesson-feedback/1:${digest}`, styleJson: JSON.stringify(style) })
        const result = { ...entry, candidateId: candidate.id }
        this.db.prepare('UPDATE author_lesson_feedback SET content = ? WHERE id = ?').run(JSON.stringify(result), entry.requestId)
        return result
      }).immediate()
    } finally { this.active.delete(digest) }
  }
}
