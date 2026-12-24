import Database from 'better-sqlite3'
import { mkdtemp, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExperiencePlanInput, SourceUse } from '../../src/shared/author-experience'
import { AuthorExperienceRepository } from '../repositories/author-experience-repository'
import { AuthorGrowthRepository } from '../repositories/author-growth-repository'
import { AuthorMemoryRepository, readStyleEvidence } from '../repositories/author-memory-repository'
import { AuthorJobRepository } from '../repositories/author-job-repository'
import { AuthorReadingService } from '../services/author-reading-service'
import { indexReadingSource } from '../services/author-reading-source'
import { AuthorLearningPolicy } from '../services/author-learning-policy'
import { AuthorScenePlanning } from '../services/author-scene-planning'
import { AuthorExperienceGrowthService } from '../services/author-experience-growth'
import { createAuthorBackup, prepareAuthorRestore } from '../services/author-backup-service'

const opening = '摊主总是把破饼递给孩子。'
const quiet = '午饭后，巷子里没有客人。'
const ending = '孩子用铲尖把圆饼划开。'
const content = `第一章 出摊\n${opening}\n第二章 晌午\n${quiet}\n第三章 终页独用标记\n${ending}`
const empty = JSON.stringify({ notes: [], updates: [] })
const question = JSON.stringify({
  notes: [{ notice: '每天留下破饼', reaction: '我猜第一张是锅不够热。', question: '为什么每次留给同一个人？', quote: opening }],
  updates: [],
})
const experience = {
  situation: '最初看起来是普通失误，后来的继任者面对同样选择。',
  choice: '用一个重复动作表达照顾。',
  consequence: '读者回头重新理解前人的动机。',
  tags: ['伏笔回收'],
}
const craft = {
  favorite: '我喜欢她没有指出漏签，而把册子转给新人。',
  why: '空白格和转动册子的动作都能被看见，我因此期待新人会怎么做。',
  technique: '作者用一个留白的动作让接班人有机会亲自发现问题。',
  boundary: '当人物有时间、线索已被提及且主动权重要时适用，紧急交接时不应拖延。',
  imitation: '仓管没有念清单。他把单子平放桌角，留着那格空白，等小夏核对。',
  outcome: '我觉得“留着那格空白”有作用，但还可以让小夏有不同选择。',
  tags: ['线索回收', '人物主动选择'],
}
type ModelCall = (instruction: string, input: string, signal: AbortSignal) => Promise<string>
const windowCoverage = (input: string) => ({
  read: (JSON.parse(input).sections ?? [JSON.parse(input)]).map(({ ordinal, text }: { ordinal: number; text: string }) =>
    [ordinal, text.split('\n').find(line => line.trim().length >= 4)?.slice(0, 8)]),
  findings: [],
})

describe('sequential author study and experience', () => {
  let directory: string
  let db: Database.Database
  let repository: AuthorExperienceRepository
  let service: AuthorReadingService
  const model = vi.fn<ModelCall>()

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'moshu-reading-service-'))
    db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    repository = new AuthorExperienceRepository(db)
    model.mockReset().mockResolvedValue(empty)
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model)
  })

  afterEach(async () => {
    service.close()
    db.close()
    for (const name of await readdir(directory)) await unlink(join(directory, name))
    await rmdir(directory)
  })

  async function libraryBook(usage: SourceUse = 'private', endOrdinal = 3, suffix = '') {
    const path = join(directory, 'reading' + suffix + '.txt')
    await writeFile(path, content + suffix)
    const { token } = await service.preview(path, 100)
    const id = service.enroll({ token, usage, startOrdinal: 1, endOrdinal }, 100)
    return { id, path }
  }

  function input(sourceId: string, requestId: string) {
    return { sourceId, requestId, expectedRevision: repository.source(sourceId).revision }
  }

  it('keeps an older book’s reading index when extending a selected range', async () => {
    const path = join(directory, 'repeated.txt')
    const fixture = '第一章 门外\n第一章 门外小张跑过长街。\n第二章 落雨\n路上行人撑伞。'
    await writeFile(path, fixture)
    const index = await indexReadingSource(path, undefined, { preserveChapterBreaks: true })
    const sourceId = repository.enroll(index, { token: '', startOrdinal: 1, endOrdinal: 2, usage: 'private' })
    const preview = await service.preview(path, 100)
    expect(preview.chapters.map(chapter => chapter.endOrdinal)).toEqual([1, 2, 3])
    expect(service.enroll({ token: preview.token, startOrdinal: 1, endOrdinal: 3, usage: 'private', extend: true }, 100))
      .toBe(sourceId)
    expect(repository.source(sourceId).endOrdinal).toBe(3)
    await service.step(input(sourceId, 'legacy-index-first'))
    expect(JSON.parse(model.mock.calls[0][1]).text).toBe('第一章 门外\n')
    await service.step(input(sourceId, 'legacy-index-second'))
    expect(JSON.parse(model.mock.calls[1][1]).text).toBe('第一章 门外小张跑过长街。\n')
  })

  it('counts real chapters in a new trial plan when the export repeats their headings', async () => {
    const path = join(directory, 'twelve-chapters.txt')
    const chapters = Array.from({ length: 13 }, (_, i) => {
      const title = `第${i + 1}章 结伴而行`
      return `${title}\n\n${title}他们沿着城墙往前走。\n`
    })
    await writeFile(path, '整理者留下一段前言。\n' + chapters.join('\n'))
    const preview = await service.preview(path, 100)
    expect(preview.chapters).toHaveLength(14)
    const sourceId = service.enroll({ token: preview.token, startOrdinal: 1, endOrdinal: 14, usage: 'private' }, 100)
    const plan = service.createPlan({ sourceId, kind: 'trial12' })
    expect(plan.targetOrdinal).toBe(13)
    model.mockImplementation(async (_instruction, payload) => JSON.stringify(windowCoverage(payload)))
    expect(await service.studyPlan(plan.id, new AbortController().signal)).toMatchObject({ status: 'completed', progressOrdinal: 13 })
    expect(model).toHaveBeenCalledTimes(13)
    expect(JSON.stringify(model.mock.calls.map(args => JSON.parse(args[1])))).not.toContain('第13章')
  })

  it('rolls back enrollment if the source binding cannot be saved', async () => {
    service.close()
    service = new AuthorReadingService(repository, join(directory, 'missing-folder', 'paths.json'), model)
    const path = join(directory, 'draft.txt')
    await writeFile(path, content)
    const preview = await service.preview(path, 100)
    expect(() => service.enroll({ token: preview.token, startOrdinal: 1, endOrdinal: 3, usage: 'private' }, 100)).toThrow()
    expect(service.list()).toEqual([])
  })

  it('withholds future text in actual reader inputs, advances with no notes and preserves a later revised judgment', async () => {
    const { id } = await libraryBook('writing')
    model.mockResolvedValueOnce(question)
    const first = input(id, 'read-first')
    await service.step(first)
    const [initial] = repository.notes(id)
    expect(initial).toMatchObject({ ordinal: 1, revision: 1, notice: '每天留下破饼',
      start: content.indexOf(opening), end: content.indexOf(opening) + opening.length, startLine: 2, endLine: 2 })
    expect(model.mock.calls[0][1]).not.toMatch(/终页独用标记|用铲尖|午饭后/)
    expect(repository.eligible()).toEqual([])

    await service.step(input(id, 'read-middle'))
    expect(repository.source(id).nextOrdinal).toBe(3)
    expect(repository.notes(id)).toEqual([initial])
    expect(model.mock.calls[1][1]).toContain(initial.question)
    expect(model.mock.calls[1][1]).not.toMatch(/终页独用标记|用铲尖/)

    model.mockResolvedValueOnce(JSON.stringify({ notes: [], updates: [
      { id: initial.id, resolution: '后来才看出这可能是在照顾孩子。', quote: ending, experience },
    ] }))
    await service.step(input(id, 'read-last'))
    const [updated] = repository.notes(id)
    expect(updated).toMatchObject({ id: initial.id, revision: 2, ordinal: 1, experience,
      resolvedAt: { ordinal: 3, start: content.indexOf(ending), end: content.length } })
    expect(repository.note(initial.id, 1)).toEqual(initial)
    expect(repository.source(id)).toMatchObject({ state: 'completed', nextOrdinal: 4 })
    await service.step(first)
    expect(model).toHaveBeenCalledTimes(3)
    await expect(service.step({ ...first, expectedRevision: 2 })).rejects.toThrow('AUTHOR_READING_REPLAY_CONFLICT')
  })

  it('revisits one distant clue more than once, and can reopen a previously supported interpretation', async () => {
    const chapters = Array.from({ length: 29 }, (_, index) =>
      index === 0 ? '第一章 摆摊\n片段一的观众举起了玉扣。'
        : index === 23 ? '第二十四章 旧抽屉\n角色从抽屉里找到了玉扣，归还给孩子。'
          : index === 26 ? '第二十七章 另一种想法\n守门人从破袋里取出线轴，又放了回去。'
            : index === 28 ? '第二十九章 再次迟疑\n很久以后，孩子看见玉扣上多了一道新刻痕。'
              : `第${index + 1}章 经过${index + 1}\n这是第${index + 1}段独有的短场景。`).join('\n')
    const path = join(directory, 'distant-clue.txt')
    await writeFile(path, chapters)
    const preview = await service.preview(path, 100)
    const id = service.enroll({ token: preview.token, usage: 'writing', startOrdinal: 1, endOrdinal: 29 }, 100)
    let firstNoteId = ''
    for (let ordinal = 1; ordinal <= 29; ordinal++) {
      const { revision } = repository.source(id)
      const requestId = 'clue-' + ordinal
      if (ordinal === 1) {
        model.mockResolvedValueOnce(JSON.stringify({ notes: [{
          notice: '我先猜玉扣也许会在后来派上用场。', question: '玉扣会不会再次出现？',
          clueTerms: ['玉扣'], quote: '片段一的观众举起了玉扣。',
        }], updates: [] }))
      } else if (ordinal === 24 || ordinal === 27 || ordinal === 29) {
        const segment = repository.unit(id, ordinal)!
        const quote = chapters.slice(segment.start, segment.end).split('\n').find(line => line.trim().length >= 4)!
        model.mockResolvedValueOnce(JSON.stringify({ notes: [], updates: [{
          id: firstNoteId,
          resolution: `第 ${ordinal} 段对玉扣的回收提供了新证据。`, verdict: ordinal === 24 ? 'supports' : ordinal === 27 ? 'revises' : 'reopens',
          ...(ordinal === 27 ? { craft } : {}), quote,
        }] }))
      } else model.mockResolvedValueOnce(empty)
      await service.step({ sourceId: id, requestId, expectedRevision: revision })
      if (ordinal === 1) firstNoteId = repository.notes(id)[0].id
    }
    const allNotes = repository.notes(id)
    const target = allNotes.find(note => note.ordinal === 1)!
    expect(target.revision).toBe(4)
    expect(target.revisits?.map(item => [item.ordinal, item.verdict])).toEqual([
      [24, 'supports'], [27, 'revises'], [29, 'reopens'],
    ])
    expect(target.resolution).toBeUndefined()
    expect(target.resolvedAt).toBeUndefined()
    expect(repository.history(id, target.id).map(note => note.revision)).toEqual([4, 3, 2, 1])
    expect(model.mock.calls[23][1]).toContain('玉扣会不会再次出现？')
    expect(model.mock.calls[23][1]).not.toContain('这是第2段独有的短场景。')
    expect(model.mock.calls[28][1]).toContain('第 27 段对玉扣的回收提供了新证据。')
  })

  it('records only source-verified learning outcomes with the committed reading unit', async () => {
    const learning = new AuthorLearningPolicy(db, 'author')
    service.close()
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model, undefined, { learning })
    const { id } = await libraryBook('writing')
    model.mockResolvedValueOnce(JSON.stringify({
      notes: [{ notice: '一只破饼被留给孩子。', quote: opening, memoryKind: 'experience',
        reason: '重复动作让人物关系有了后续变化。', experience }], updates: [],
    }))
    await service.step(input(id, 'learning-record'))
    expect(repository.notes(id)[0].learning).toMatchObject({ kind: 'experience', code: 'verified_observation' })
    expect(learning.list().items).toMatchObject([{ sourceId: id, outcome: 'admit', targetId: repository.notes(id)[0].id }])
  })

  it('independently remembers verified first-person reading practice for writing, merges repetitions and retrieves it for a scene', async () => {
    const learning = new AuthorLearningPolicy(db, 'local-author')
    const memory = new AuthorMemoryRepository(db)
    const authorGrowth = new AuthorGrowthRepository(db, 'local-author')
    const growth = new AuthorExperienceGrowthService(db, 'local-author', repository, authorGrowth, memory)
    service.close()
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model, {
      afterReading: (sourceId, notes) => growth.afterReading(sourceId, notes, 'Asia/Shanghai'),
      afterFeedback: () => {}, revokeSource: sourceId => growth.revokeSource(sourceId),
      removeSource: sourceId => growth.removeSource(sourceId), notify: () => {},
    }, { learning })
    const { id } = await libraryBook('writing', 3)
    const noteInput = (quote: string, start: number): string => JSON.stringify({ notes: [{
      notice: '我很喜欢这个具体的交接场景。',
      quote,
      offset: start,
      craft,
    }], updates: [] })
    model.mockResolvedValueOnce(noteInput(opening, 0))
    await service.step(input(id, 'craft-first'))
    const stored = repository.notes(id)[0]
    expect(stored.craft).toEqual(craft)
    expect(stored.evidence).toMatchObject({ ordinal: 1, quote: opening, start: content.indexOf(opening) })
    expect(stored.share).toBeUndefined()
    expect(repository.eligible()).toContainEqual(expect.objectContaining({ craft }))
    const active = memory.list({ authorId: 'local-author', bookId: null })
      .filter(item => item.kind === 'technique' && item.status === 'effective')
    expect(active).toHaveLength(1)
    expect(readStyleEvidence(active[0].styleJson)?.readingPractice).toMatchObject({
      technique: craft.technique, boundary: craft.boundary, imitation: craft.imitation, quote: opening,
    })
    const snapshot = 'craft-snapshot'
    memory.get({ authorId: 'local-author', bookId: null }, active[0].id)
    const snapshotRepository = new AuthorExperienceRepository(db)
    snapshotRepository.publish(snapshot, repository.eligible())
    const planning = new AuthorScenePlanning(snapshotRepository)
    const plan = await planning.plan({ snapshotId: snapshot, chapterNumber: 9, recall: true, scenes: [{
      id: 'handoff', goal: '让新人主动发现漏签的线索并承担后续选择。',
      endingBoundary: '仍保持走廊里是谁的脚印未知',
    }] }, { sender: 1, path: 'fixture', chapterNumber: 9, outlineDigest: 'digest', snapshotId: snapshot },
    async (_system, prompt) => {
      expect(prompt).toContain(craft.technique)
      expect(prompt).toContain(craft.boundary)
      return JSON.stringify({ choices: [{ sceneId: 'handoff', actions: ['让新人核对空格。'], experienceIds: [stored.id] }] })
    }, new AbortController().signal)
    expect(plan.status).toBe('ready')
    expect(memory.list({ authorId: 'local-author', bookId: null }).filter(item => item.status === 'effective')).toHaveLength(1)

    model.mockResolvedValueOnce(noteInput(quiet, content.indexOf(quiet)))
    await service.step(input(id, 'craft-repeat'))
    const combined = memory.list({ authorId: 'local-author', bookId: null })
      .filter(item => item.kind === 'technique' && item.status === 'effective')
    expect(combined).toHaveLength(1)
    expect(readStyleEvidence(combined[0].styleJson)?.experienceEvidence).toHaveLength(2)
    const revision = repository.source(id).revision
    service.setUsage({ sourceId: id, expectedRevision: revision, usage: 'private' })
    expect(memory.list({ authorId: 'local-author', bookId: null }).find(item => item.id === combined[0].id)?.status).toBe('deleted')
    expect(repository.eligible(snapshot)).toEqual([])
  })

  it('preserves a user edit to an automatically adopted reading method when more evidence arrives', async () => {
    const memory = new AuthorMemoryRepository(db)
    const growth = new AuthorExperienceGrowthService(db, 'local-author', repository,
      new AuthorGrowthRepository(db, 'local-author'), memory)
    service.close()
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model, {
      afterReading: (sourceId, notes) => growth.afterReading(sourceId, notes, 'Asia/Shanghai'),
      afterFeedback: () => {}, revokeSource: sourceId => growth.revokeSource(sourceId),
      removeSource: sourceId => growth.removeSource(sourceId), notify: () => {},
    })
    const { id } = await libraryBook('writing', 2)
    const reply = (quote: string) => JSON.stringify({ notes: [{ notice: '我会再核对这处写法。', quote, craft }], updates: [] })
    model.mockResolvedValueOnce(reply(opening))
    await service.step(input(id, 'user-craft-first'))
    const [entry] = memory.list({ authorId: 'local-author', bookId: null }).filter(item => item.status === 'effective')
    const edited = memory.mutate({ authorId: 'local-author', bookId: null }, { id: entry.id,
      expectedRevision: entry.revision, action: 'edit', patch: { text: '主人改写后的长期方法。' }, reason: '用户确认并修改' })!
    model.mockResolvedValueOnce(reply(quiet))
    await service.step(input(id, 'user-craft-more-evidence'))
    expect(memory.get({ authorId: 'local-author', bookId: null }, entry.id)).toMatchObject({
      status: 'effective', revision: edited.revision, text: '主人改写后的长期方法。',
    })
  })

  it('reads a bounded batch with one source verification and resumes after a per-unit failure', async () => {
    const { id } = await libraryBook('writing')
    model.mockResolvedValue(empty)
    const first = input(id, 'bounded-batch')
    const result = await service.stepBatch({ ...first, units: 2 })
    expect(result).toMatchObject({ requestId: 'bounded-batch', readCount: 2, targetCount: 2, batch: 'completed' })
    expect(model).toHaveBeenCalledTimes(2)
    expect(repository.source(id)).toMatchObject({ nextOrdinal: 3, state: 'ready' })
    expect(repository.batch('bounded-batch')).toMatchObject({ completedCount: 2, status: 'completed' })
    const replay = await service.stepBatch({ ...first, units: 2 })
    expect(replay.readCount).toBe(0)
    expect(model).toHaveBeenCalledTimes(2)
  })

  it('resumes a failed batch after its source revision advanced', async () => {
    const { id } = await libraryBook('writing')
    model.mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error('temporary'))
    const first = input(id, 'resume-batch')
    await expect(service.stepBatch({ ...first, units: 2 })).rejects.toThrow('temporary')
    expect(repository.batch('resume-batch')).toMatchObject({ completedCount: 1, status: 'failed' })
    model.mockResolvedValueOnce(empty)
    const resumed = await service.stepBatch({ ...first, units: 2 })
    expect(resumed).toMatchObject({ readCount: 1, targetCount: 2, batch: 'completed' })
    expect(repository.source(id)).toMatchObject({ nextOrdinal: 3 })
  })

  it('reads each enrolled unit separately and retries a transient model failure', async () => {
    const { id } = await libraryBook('writing')
    model.mockRejectedValueOnce(new Error('temporary')).mockImplementation(async (_instruction, input) => JSON.stringify(windowCoverage(input)))
    const progress: number[] = []
    const result = await service.studyToCompletion(id, new AbortController().signal, (book, count) => {
      progress.push(count)
      expect(book.nextOrdinal).toBeGreaterThan(1)
    })
    expect(result).toMatchObject({ state: 'completed', nextOrdinal: 4 })
    expect(progress.at(-1)).toBe(3)
    expect(model).toHaveBeenCalledTimes(4)
    const windows = model.mock.calls.map(([, payload]) => JSON.parse(payload).sections)
    expect(windows.map(window => window.map(({ ordinal }: { ordinal: number }) => ordinal))).toEqual([[1], [1], [2], [3]])
    expect(model.mock.calls[0][1]).not.toContain(quiet)
    expect(model.mock.calls[2][1]).not.toContain(ending)
    expect(repository.list().find(book => book.id === id)).toMatchObject({ state: 'completed' })
  })

  it('never credits reading coverage after repeated model failures', async () => {
    const { id } = await libraryBook('writing')
    const learning = new AuthorLearningPolicy(db, 'fixture-author')
    service.close()
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model, undefined, { learning })
    model.mockRejectedValue(new Error('AUTHOR_MODEL_FAILED'))

    await expect(service.studyToCompletion(id, new AbortController().signal)).rejects.toThrow('AUTHOR_MODEL_FAILED')
    expect(repository.source(id)).toMatchObject({ state: 'ready', nextOrdinal: 1 })
    expect(repository.notes(id)).toEqual([])
    expect(learning.list().items).toEqual([])
  })

  it('reopens legacy skipped units, repairs them in order and excludes later notes from the model', async () => {
    const { id } = await libraryBook('writing')
    model.mockResolvedValueOnce(question).mockResolvedValueOnce(empty).mockResolvedValueOnce(JSON.stringify({
      notes: [{ notice: '后文独有的笔记', quote: ending }], updates: [],
    }))
    await service.step(input(id, 'first-repair-source'))
    await service.step(input(id, 'middle-repair-source'))
    await service.step(input(id, 'last-repair-source'))
    const learning = new AuthorLearningPolicy(db, 'fixture-author')
    learning.record('read-skip:legacy-middle', { sourceId: id, origin: 'txt', locator: '第2段', usage: 'writing',
      verified: true, observation: '读失败' }, { kind: 'observation', outcome: 'discard', code: 'reading_model_unavailable', reason: 'failed' })
    service.close()
    repository = new AuthorExperienceRepository(db)
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model, undefined, { learning })
    expect(service.list()).toMatchObject([{ state: 'ready', nextOrdinal: 4, pendingRepairs: 1 }])
    model.mockImplementation(async (_instruction, input) => {
      expect(input).toContain(quiet)
      expect(input).toContain('每天留下破饼')
      expect(input).not.toContain('后文独有')
      expect(input).not.toContain(ending)
      return JSON.stringify(windowCoverage(input))
    })
    await service.step(input(id, 'repair-single'))
    expect(repository.source(id)).toMatchObject({ state: 'completed', nextOrdinal: 4 })
    expect(repository.notes(id).map(note => note.notice)).toEqual(['后文独有的笔记', '每天留下破饼'])
    expect(new AuthorExperienceRepository(db).firstGap(id)).toBeUndefined()
  })

  it('retries missing or out-of-order window receipts without advancing the reading cursor', async () => {
    const { id } = await libraryBook('writing')
    model.mockImplementation(async (_instruction, input) => {
      expect(repository.source(id).nextOrdinal).toBe(1)
      const coverage = windowCoverage(input)
      return JSON.stringify({ ...coverage, read: coverage.read.slice(1) })
    })
    await expect(service.studyToCompletion(id, new AbortController().signal)).rejects
      .toThrow('AUTHOR_READING_INVALID_BATCH_COVERAGE')
    expect(repository.source(id)).toMatchObject({ state: 'ready', nextOrdinal: 1 })
  })

  it('requires a verified receipt from the isolated fallback for a stubborn segment', async () => {
    const { id } = await libraryBook('writing')
    const learning = new AuthorLearningPolicy(db, 'fixture-author')
    service.close()
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model, undefined, {
      learning, ownerGuidance: () => ['作者偏好不应发送给回执重试。'],
    })
    model.mockResolvedValueOnce(question)
    await service.step(input(id, 'earlier-note-for-fallback'))
    model.mockImplementation(async (instruction, input) => {
      if (!instruction.includes('此次只返回阅读回执') && JSON.parse(input).sections[0].ordinal === 2) {
        expect(instruction).not.toContain('{"notes":[],"updates":[]}')
        return '未结构化回复，包含不能出现在报错中的内容。'
      }
      if (instruction.includes('此次只返回阅读回执')) {
        expect(JSON.parse(input)).toEqual({ ordinal: 2, text: '第二章 晌午\n' + quiet + '\n' })
        return '\x60\x60\x60json\n' + JSON.stringify({ ordinal: 2, quote: quiet }) +
          '\n\x60\x60\x60\n<ds_safety>[用户未成年]否\n[分类]其他\n[判定]普通小说试读。\n[规则]无</ds_safety>Safe'
      }
      return JSON.stringify(windowCoverage(input))
    })
    await expect(service.studyToCompletion(id, new AbortController().signal)).resolves.toMatchObject({ state: 'completed', nextOrdinal: 4 })
    expect(model.mock.calls.filter(([instruction]) => instruction.includes('此次只返回阅读回执'))).toHaveLength(1)
    expect(repository.notes(id).map(note => note.notice)).toEqual(['每天留下破饼'])
  })

  it('rejects unsafe-shaped or fabricated fallback replies without exposing their contents', async () => {
    const { id } = await libraryBook('writing')
    model.mockResolvedValue('不是 JSON：不能出现在错误中的材料。')
    await expect(service.studyToCompletion(id, new AbortController().signal))
      .rejects.toThrow(/^AUTHOR_READING_INVALID_REPLY$/)
    expect(repository.source(id)).toMatchObject({ state: 'ready', nextOrdinal: 1 })

    model.mockImplementation(async (instruction) => instruction.includes('此次只返回阅读回执')
      ? JSON.stringify({ ordinal: 1, quote: ending })
      : '无有效结构')
    await expect(service.studyToCompletion(id, new AbortController().signal))
      .rejects.toThrow(/^AUTHOR_READING_INVALID_BATCH_COVERAGE$/)
    expect(repository.source(id)).toMatchObject({ state: 'ready', nextOrdinal: 1 })
  })

  it('rejects concurrent full studies and stops at the window boundary when paused', async () => {
    const path = join(directory, 'many-chapters.txt')
    await writeFile(path, Array.from({ length: 18 }, (_, i) =>
      '第' + (i + 1) + '章\n这是完整的一段正文。\n').join(''))
    const preview = await service.preview(path, 100)
    const id = service.enroll({ token: preview.token, usage: 'writing', startOrdinal: 1, endOrdinal: 18 }, 100)
    let finish!: () => void
    model.mockImplementationOnce((_instruction, input) => new Promise(resolve => {
      finish = () => resolve(JSON.stringify(windowCoverage(input)))
    }))
    const reading = service.studyToCompletion(id, new AbortController().signal, book => {
      expect(book.nextOrdinal).toBe(2)
      service.pause({ sourceId: id, expectedRevision: book.revision })
    })
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1))
    await expect(service.studyToCompletion(id, new AbortController().signal)).rejects.toThrow('AUTHOR_READING_BUSY')
    finish()
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
    expect(repository.source(id)).toMatchObject({ state: 'paused', nextOrdinal: 2 })
    expect(model).toHaveBeenCalledTimes(1)
  })

  it('keeps a 12-chapter trial separate from the subsequent full-book plan', async () => {
    const path = join(directory, 'twelve-chapter.txt')
    await writeFile(path, `前言\n说明本书的阅读范围。\n` + Array.from({ length: 14 }, (_, index) =>
      `第${index + 1}章\n这一章留下一个可核对的动作。\n`).join(''))
    const preview = await service.preview(path, 100)
    const sourceId = service.enroll({ token: preview.token, usage: 'writing', startOrdinal: 1,
      endOrdinal: preview.chapters.at(-1)!.endOrdinal }, 100)
    model.mockImplementation(async (_instruction, input) => JSON.stringify(windowCoverage(input)))

    const trial = service.createPlan({ sourceId, kind: 'trial12' })
    expect(trial.targetOrdinal).toBe(13)
    const trialResult = await service.studyPlan(trial.id, new AbortController().signal)
    expect(trialResult.status).toBe('completed')
    expect(repository.source(sourceId)).toMatchObject({ nextOrdinal: 14, state: 'ready' })
    expect(service.listPlans(sourceId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: trial.id, kind: 'trial12', progressOrdinal: 13, status: 'completed' }),
    ]))

    const full = service.createPlan({ sourceId, kind: 'full' })
    expect(full.targetOrdinal).toBe(15)
    await service.studyPlan(full.id, new AbortController().signal)
    expect(repository.source(sourceId)).toMatchObject({ nextOrdinal: 16, state: 'completed' })
    expect(service.listPlans(sourceId)).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: full.id, kind: 'full', progressOrdinal: 15, status: 'completed' }),
    ]))
  })

  it('repairs a target-range gap even when the source cursor already passed the trial boundary', async () => {
    const { id } = await libraryBook('writing')
    model.mockImplementation(async (_instruction, input) => JSON.stringify(windowCoverage(input)))
    await service.studyToCompletion(id, new AbortController().signal)
    const learning = new AuthorLearningPolicy(db, 'fixture-author')
    learning.record('read-skip:plan-gap', { sourceId: id, origin: 'txt', locator: '第2段', usage: 'writing',
      verified: true, observation: '读失败' }, { kind: 'observation', outcome: 'discard', code: 'reading_model_unavailable', reason: 'failed' })
    service.close()
    repository = new AuthorExperienceRepository(db)
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model, undefined, { learning })
    const plan = service.createPlan({ sourceId: id, kind: 'trial12' })
    expect(plan.progressOrdinal).toBe(1)
    await service.studyPlan(plan.id, new AbortController().signal)
    expect(repository.firstGap(id)).toBeUndefined()
    expect(repository.plan(plan.id)).toMatchObject({ status: 'completed', progressOrdinal: 3 })
  })

  it('keeps the cursor when all evidence fails and retains only verified observations in a mixed reply', async () => {
    const { id } = await libraryBook()
    const valid = JSON.parse(question).notes[0]
    const invalid = { notice: '声称读到了后文', quote: ending }
    model.mockResolvedValueOnce(JSON.stringify({ notes: [invalid], updates: [] }))
    await expect(service.step(input(id, 'bad-citation'))).rejects.toThrow('AUTHOR_READING_BAD_EVIDENCE')
    expect(repository.source(id)).toMatchObject({ nextOrdinal: 1, state: 'paused' })
    expect(repository.notes(id)).toEqual([])
    model.mockResolvedValueOnce(JSON.stringify({ notes: [valid, invalid], updates: [] }))
    await service.step(input(id, 'mixed-citation'))
    expect(repository.source(id)).toMatchObject({ nextOrdinal: 2 })
    expect(repository.notes(id).map(note => note.notice)).toEqual([valid.notice])
  })

  it('keeps one active request, drops late results after pause and resumes from the original unit', async () => {
    const { id } = await libraryBook()
    let returnLate = (_value: string) => {}
    model.mockImplementationOnce(() => new Promise(resolve => { returnLate = resolve }))
    const first = input(id, 'start-while-active')
    const reading = service.step(first)
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1))
    await expect(service.step(input(id, 'same-unit-concurrent'))).rejects.toThrow('AUTHOR_READING_BUSY')
    service.pause(first)
    returnLate(question)
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
    expect(repository.notes(id)).toEqual([])
    expect(repository.source(id)).toMatchObject({ state: 'paused', nextOrdinal: 1 })
    await expect(service.step(first)).rejects.toThrow('AUTHOR_READING_REQUEST_FINISHED')

    model.mockResolvedValueOnce(question)
    await service.step(input(id, 'resume-same-unit'))
    expect(repository.source(id)).toMatchObject({ state: 'ready', nextOrdinal: 2 })
    expect(repository.notes(id)).toHaveLength(1)
  })

  it('interrupts the prior lease on restart, detects changed content and can rebind the original file', async () => {
    const { id, path } = await libraryBook()
    const interrupted = input(id, 'interrupted')
    repository.reserve(interrupted)
    service.close()
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model)
    expect(repository.source(id)).toMatchObject({ state: 'paused', nextOrdinal: 1 })
    await expect(service.step(interrupted)).rejects.toThrow('AUTHOR_READING_REQUEST_FINISHED')
    await writeFile(path, content.replace(ending, '另一种结局'))
    await expect(service.step(input(id, 'changed'))).rejects.toThrow('AUTHOR_READING_SOURCE_CHANGED')
    expect(repository.source(id)).toMatchObject({ state: 'needs_source', nextOrdinal: 1 })
    const relocated = join(directory, 'relocated.txt')
    await writeFile(relocated, content)
    await service.rebind(input(id, 'rebind'), relocated)
    expect(service.list()[0].state).not.toBe('needs_source')
    await service.step(input(id, 'resume-after-rebind'))
    expect(repository.source(id)).toMatchObject({ state: 'ready', nextOrdinal: 2 })
  })

  it('rotates opted-in sources, retries a failed unit on a later day, and respects a manual pause', async () => {
    const first = await libraryBook('private', 3, 'one')
    const next = await libraryBook('private', 3, 'two')
    for (const { id } of [first, next]) {
      repository.setSchedule({ ...input(id, 'configured'), scheduled: true })
    }
    const signal = new AbortController().signal
    const firstDay = '2026-11-25'
    model.mockRejectedValueOnce(new Error('AUTHOR_MODEL_RATE_LIMIT'))
    await expect(service.runScheduled(firstDay, signal)).resolves.toBe(true)
    expect(repository.source(first.id)).toMatchObject({ nextOrdinal: 1, state: 'ready' })
    expect(service.list().find(item => item.id === first.id)?.lastScheduledRun).toMatchObject({
      day: firstDay, ordinal: 1, status: 'failed', reason: 'AUTHOR_MODEL_RATE_LIMIT', startedAt: expect.any(Number), finishedAt: expect.any(Number),
    })

    service.close()
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model)
    await expect(service.runScheduled(firstDay, signal)).resolves.toBe(true)
    expect(model).toHaveBeenCalledTimes(1)
    await service.runScheduled('2026-11-26', signal)
    expect(repository.source(next.id).nextOrdinal).toBe(2)

    await service.runScheduled('2026-11-27', signal)
    expect(repository.source(first.id).nextOrdinal).toBe(2)
    service.pause(input(next.id, 'unused'))
    await service.runScheduled('2026-11-28', signal)
    expect(repository.source(first.id).nextOrdinal).toBe(3)
    expect(repository.source(next.id)).toMatchObject({ state: 'paused', nextOrdinal: 2 })
    expect(service.list().find(item => item.id === first.id)?.lastScheduledRun)
      .toMatchObject({ day: '2026-11-28', status: 'completed', ordinal: 2 })
  })

  it('consumes a running local day after a crash or source removal without allowing manual calls to claim it', async () => {
    const { id } = await libraryBook()
    const second = await libraryBook('private', 3, 'other')
    const day = '2026-11-25'
    repository.setSchedule({ ...input(id, 'unused'), scheduled: true })
    repository.setSchedule({ ...input(second.id, 'unused'), scheduled: true })
    const signal = new AbortController().signal
    const reserved = input(id, 'local-' + day)
    await expect(service.step(reserved)).rejects.toThrow('AUTHOR_READING_INVALID_REQUEST')
    expect(repository.reserve(reserved, day)).toBeDefined()
    service.close()
    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model)
    expect(repository.source(id)).toMatchObject({ state: 'ready', nextOrdinal: 1 })
    expect(service.list().find(item => item.id === id)?.lastScheduledRun).toMatchObject({ status: 'interrupted', ordinal: 1 })
    service.remove(input(id, 'unused'))
    await service.runScheduled(day, signal)
    expect(model).not.toHaveBeenCalled()
    expect(service.list().find(item => item.id === second.id)?.lastScheduledRun).toBeUndefined()
  })

  it('restores older reading backups and migrates already-consumed local days', async () => {
    new AuthorJobRepository(db)
    const { id } = await libraryBook()
    db.exec('DROP TABLE author_reading_schedule_runs')
    db.prepare("INSERT INTO author_reading_runs VALUES (?, ?, 1, 'completed')").run('local-2026-11-25', id)
    const sourcePath = join(directory, 'legacy-reading.sqlite')
    const manifest = await createAuthorBackup(db, sourcePath)
    expect(manifest.tables).not.toContain('author_reading_schedule_runs')
    const preview = await prepareAuthorRestore(db, { sourcePath, stagingDirectory: directory })
    try {
      expect(preview.tableCounts.author_reading_schedule_runs).toBe(1)
      const staged = new Database(preview.stagePath)
      try {
        const library = new AuthorExperienceRepository(staged)
        expect(library.usedScheduleDay('2026-11-25')).toBe(true)
        expect(library.list()[0].lastScheduledRun).toMatchObject({ day: '2026-11-25', status: 'completed' })
      } finally { staged.close() }
    } finally {
      await unlink(preview.stagePath)
      await rmdir(preview.stagingDirectory)
    }
  })

  it('retrieves a frozen observation by narrative function, tracks real projection, and revokes completed-source use', async () => {
    const { id } = await libraryBook('writing', 1)
    model.mockResolvedValueOnce(JSON.stringify({
      notes: [{ notice: '留下破饼值得注意。', quote: opening, experience }], updates: [],
    }))
    await service.step(input(id, 'read-for-plan'))
    const [raw] = repository.notes(id)
    const revision = repository.source(id).revision
    const snapshotId = 'grown-author'
    repository.publish(snapshotId, [raw])
    const feedback = { id: raw.id, expectedRevision: raw.revision, requestId: 'user-comment', text: '不要靠人物长篇解释。' }
    service.feedback(feedback)
    service.feedback(feedback)
    expect(repository.note(raw.id)).toMatchObject({ revision: 2, feedback: feedback.text })
    expect(repository.eligible(snapshotId)).toEqual([raw])

    const planning = new AuthorScenePlanning(repository)
    const args = { snapshotId, chapterNumber: 1, recall: true, scenes: [
      { id: 'story', goal: '让前面无意的一句话在结尾兑现。', endingBoundary: '店门钥匙的位置仍未知' },
      { id: 'chatter', goal: '保留对话，人物说完即可。' },
    ] } satisfies ExperiencePlanInput
    const binding = { sender: 9, path: 'fixture-book', chapterNumber: 1, outlineDigest: 'fixture-outline', snapshotId }
    const action = '交班时学徒轻点记录本，让旧约定再次起作用。'
    const planner = vi.fn<ModelCall>().mockResolvedValue(JSON.stringify({
      choices: [{ sceneId: 'story', actions: [action], experienceIds: [raw.id] }],
    }))
    const plan = await planning.plan(args, binding, planner, new AbortController().signal)
    expect(plan.presented).toEqual([{ id: raw.id, revision: raw.revision }])
    const plannerInput = JSON.parse(planner.mock.calls[0][1])
    expect(plannerInput[0].experiences[0]).toMatchObject({ id: raw.id, ...experience })
    expect(plannerInput[1].experiences).toEqual([])
    expect(planner.mock.calls[0][1]).not.toContain(opening)
    expect(planner.mock.calls[0][1]).not.toContain(feedback.text)
    expect(() => planning.receipt(plan.runId, binding)).toThrow('AUTHOR_EXPERIENCE_OUTLINE_CHANGED')
    const projected = planning.projection({ runId: plan.runId, sceneIds: ['story'] }, binding)
    expect(projected.text).toContain(action)
    expect(projected.text).not.toContain(experience.situation)
    projected.confirm()
    expect(planning.receipt(plan.runId, binding)).toMatchObject({
      presented: [{ id: raw.id, revision: 1 }], adopted: [{ id: raw.id, revision: 1 }],
      prose: [{ stage: 'prose', sceneIds: ['story'], viaChoice: [raw.id] }],
    })

    service.setUsage({ sourceId: id, expectedRevision: revision, usage: 'private' })
    expect(repository.source(id).revision).toBeGreaterThan(revision)
    expect(() => service.setUsage({ sourceId: id, expectedRevision: revision, usage: 'writing' }))
      .toThrow('AUTHOR_READING_REVISION_CONFLICT')
    expect(repository.eligible(snapshotId)).toEqual([])
    expect(() => planning.receipt(plan.runId, binding)).toThrow('AUTHOR_EXPERIENCE_PERMISSION_CHANGED')
  })

  it('backs up reading state and replays deletion and reduced permissions before a staged library can be read', async () => {
    new AuthorJobRepository(db)
    const forgotten = await libraryBook('writing', 3, '书一')
    const retained = await libraryBook('writing', 3, '书二')
    const reply = JSON.stringify({
      notes: [{ notice: '留下破饼值得注意。', quote: opening, experience }], updates: [],
    })
    model.mockResolvedValueOnce(reply).mockResolvedValueOnce(reply)
    await service.step(input(forgotten.id, 'before-remove'))
    await service.step(input(retained.id, 'before-restrict'))
    const forgottenNote = repository.notes(forgotten.id)[0]
    const retainedNote = repository.notes(retained.id)[0]
    repository.publish('saved-grown-author', [forgottenNote, retainedNote])
    repository.setSchedule({ ...input(retained.id, 'unused'), scheduled: true })
    const sourcePath = join(directory, 'backup.sqlite')
    const manifest = await createAuthorBackup(db, sourcePath)
    expect(manifest.tables).toContain('author_experience_versions')
    service.remove(input(forgotten.id, 'unused'))
    service.setUsage({ ...input(retained.id, 'unused'), usage: 'private' })

    const preview = await prepareAuthorRestore(db, { sourcePath, stagingDirectory: directory, expectedSha256: manifest.sha256 })
    try {
      expect(preview).toMatchObject({ replayedDeletions: 2, pausedSchedules: 1,
        tableCounts: { author_reading_sources: 1, author_experience_versions: 1, author_snapshot_experiences: 0 } })
      const staged = new Database(preview.stagePath)
      try {
        const library = new AuthorExperienceRepository(staged)
        expect(library.list()).toMatchObject([{ id: retained.id, usage: 'private', scheduled: false, nextOrdinal: 2 }])
        expect(library.note(forgottenNote.id)).toBeUndefined()
        expect(library.note(retainedNote.id)).toEqual(retainedNote)
        expect(library.eligible('saved-grown-author')).toEqual([])
      } finally { staged.close() }
    } finally {
      await unlink(preview.stagePath)
      await rmdir(preview.stagingDirectory)
    }
  })

  it('lets the owner explicitly add a removed TXT as a new record without restoring older notes from backups', async () => {
    new AuthorJobRepository(db)
    const { id: oldId, path } = await libraryBook('writing')
    model.mockResolvedValueOnce(question)
    await service.step(input(oldId, 'removed-first'))
    const oldNoteId = repository.notes(oldId)[0].id
    const oldBackup = join(directory, 'before-removal.sqlite')
    await createAuthorBackup(db, oldBackup)
    const legacyBackup = new Database(oldBackup)
    try { legacyBackup.exec('ALTER TABLE author_reading_restrictions DROP COLUMN reenrolledSourceId') }
    finally { legacyBackup.close() }
    const stale = await service.preview(path, 100)
    service.remove(input(oldId, 'forgotten'))
    expect(() => service.enroll({ token: stale.token, startOrdinal: 1, endOrdinal: 3,
      usage: 'private', reenrollRemoved: true }, 100)).toThrow('AUTHOR_READING_PREVIEW_EXPIRED')

    const preview = await service.preview(path, 100)
    expect(preview.previouslyRemoved).toBe(true)
    const draft = { token: preview.token, startOrdinal: 1, endOrdinal: 3, usage: 'writing' as const }
    expect(() => service.enroll(draft, 100)).toThrow('AUTHOR_READING_SOURCE_REMOVED')
    const newId = service.enroll({ ...draft, reenrollRemoved: true }, 100)
    expect(newId).not.toBe(oldId)
    expect(repository.list()).toMatchObject([{ id: newId, nextOrdinal: 1 }])
    expect(repository.notes(newId)).toEqual([])
    expect(repository.note(oldNoteId)).toBeUndefined()
    expect((await service.preview(path, 100)).previouslyRemoved).toBeUndefined()
    await service.step(input(newId, 'enrolled-again-first'))
    const newBackup = join(directory, 'after-reenrollment.sqlite')
    await createAuthorBackup(db, newBackup)
    service.setUsage({ ...input(newId, 'reduce-new-record-scope'), usage: 'private' })

    async function inspectBackup(backup: string, check: (library: AuthorExperienceRepository) => void) {
      const restored = await prepareAuthorRestore(db, { sourcePath: backup, stagingDirectory: directory })
      try {
        const stage = new Database(restored.stagePath)
        try { check(new AuthorExperienceRepository(stage)) }
        finally { stage.close() }
      } finally {
        await unlink(restored.stagePath)
        await rmdir(restored.stagingDirectory)
      }
    }
    await inspectBackup(oldBackup, library => {
      expect(library.list()).toEqual([])
      expect(library.note(oldNoteId)).toBeUndefined()
    })
    await inspectBackup(newBackup, library => {
      expect(library.list()).toMatchObject([{ id: newId, nextOrdinal: 2, usage: 'private' }])
      expect(library.note(oldNoteId)).toBeUndefined()
    })
    service.remove(input(newId, 'forgotten-again'))
    await inspectBackup(newBackup, library => expect(library.list()).toEqual([]))
  })

  it('keeps a paused plan paused when its in-flight model call is aborted and never regresses a completed plan', async () => {
    const { id } = await libraryBook('writing', 3, 'plan-pause')
    const plan = repository.createPlan({ sourceId: id, kind: 'full' })
    let release!: () => void
    model.mockImplementationOnce((_instruction, input) => new Promise(resolve => {
      release = () => resolve(JSON.stringify(windowCoverage(input)))
    }))
    const running = service.studyPlan(plan.id, new AbortController().signal)
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1))
    const paused = service.pausePlan({ id: plan.id, expectedRevision: repository.plan(plan.id)!.revision })
    expect(paused.status).toBe('paused')
    release()
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(repository.plan(plan.id)).toMatchObject({ status: 'paused' })

    model.mockImplementation(async (_instruction, input) => JSON.stringify(windowCoverage(input)))
    await service.studyPlan(plan.id, new AbortController().signal)
    const completed = repository.plan(plan.id)!
    expect(completed.status).toBe('completed')
    expect(service.pausePlan({ id: plan.id, expectedRevision: completed.revision })).toEqual(completed)
    expect(repository.plan(plan.id)).toMatchObject({ status: 'completed' })
  })

  it('persists an interrupted plan as paused and can retry it after restart', async () => {
    const { id } = await libraryBook('writing', 3, 'plan-restart')
    const plan = repository.createPlan({ sourceId: id, kind: 'full' })
    let release!: () => void
    model.mockImplementationOnce((_instruction, input) => new Promise(resolve => {
      release = () => resolve(JSON.stringify(windowCoverage(input)))
    }))
    const running = service.studyPlan(plan.id, new AbortController().signal)
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1))
    service.close()
    release()
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(repository.plan(plan.id)).toMatchObject({ status: 'paused' })

    service = new AuthorReadingService(repository, join(directory, 'paths.json'), model)
    model.mockImplementation(async (_instruction, input) => JSON.stringify(windowCoverage(input)))
    const resumed = await service.studyPlan({ id: plan.id, expectedRevision: repository.plan(plan.id)!.revision }, new AbortController().signal)
    expect(resumed.status).toBe('completed')
  })
})
