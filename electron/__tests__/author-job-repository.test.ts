import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AuthorJobRepository, type StartAuthorJob } from '../repositories/author-job-repository'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')
type SQLiteDatabase = import('better-sqlite3').Database
function request(overrides: Partial<StartAuthorJob> = {}): StartAuthorJob {
  return {
    id: 'job-1',
    requestId: 'request-1',
    authorId: 'author-a',
    conversationId: 'conversation-1',
    intent: 'chat',
    input: 'same input',
    modelId: 'model-1',
    ...overrides,
  }
}

describe('AuthorJobRepository', () => {
  let databases: SQLiteDatabase[]
  let tempDir: string

  beforeEach(() => {
    databases = []
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-author-jobs-'))
  })

  afterEach(() => {
    for (const database of databases.splice(0)) {
      try { database.close() } catch { /* already closed by the test */ }
    }
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  function open(file = ':memory:') {
    const database = new Database(file)
    databases.push(database)
    return database
  }

  function close(database: SQLiteDatabase) {
    const index = databases.indexOf(database)
    if (index >= 0) databases.splice(index, 1)
    database.close()
  }

  it('按作者幂等 requestId，并拒绝同作者变内容或意图', () => {
    const repository = new AuthorJobRepository(open())
    const first = repository.start(request())
    expect(first).toMatchObject({ id: 'job-1', status: 'queued' })
    expect(repository.get('job-1')?.status).toBe('queued')
    expect(repository.get('missing')).toBeNull()

    const replay = repository.start(request({ id: 'ignored-id' }))
    expect(replay.id).toBe('job-1')
    expect(repository.list('author-a')).toHaveLength(1)

    expect(() => repository.start(request({ id: 'changed-input', input: 'different input' })))
      .toThrow('AUTHOR_JOB_REQUEST_CONFLICT')
    expect(() => repository.start(request({ id: 'changed-intent', intent: 'lesson' })))
      .toThrow('AUTHOR_JOB_REQUEST_CONFLICT')
    expect(() => repository.start(request({ id: 'changed-attachments', attachmentIds: ['different'] })))
      .toThrow('AUTHOR_JOB_REQUEST_CONFLICT')

    const otherAuthor = repository.start(request({ id: 'job-b', authorId: 'author-b' }))
    expect(otherAuthor).toMatchObject({ id: 'job-b', status: 'queued' })
    expect(repository.list('author-a').map(job => job.id)).toEqual(['job-1'])
    expect(repository.list('author-b').map(job => job.id)).toEqual(['job-b'])
  })

  it('CAS 迁移只在状态匹配时写状态和显式事件', () => {
    const repository = new AuthorJobRepository(open())
    repository.start(request())

    expect(repository.transition(
      'job-1', 'running', 'completed', { type: 'status', data: 'completed' },
    )).toBeNull()
    expect(repository.get('job-1')?.status).toBe('queued')
    expect(repository.events('job-1')).toEqual([])

    expect(repository.transition('job-1', 'queued', 'running'))
      .toMatchObject({ id: 'job-1', status: 'running' })
    expect(repository.events('job-1')).toEqual([])

    expect(repository.transition(
      'job-1', 'running', 'completed', { type: 'status', data: 'completed' },
    )).toMatchObject({ id: 'job-1', status: 'completed' })

    const events = repository.events('job-1')
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      jobId: 'job-1',
      type: 'status',
      data: 'completed',
      sequence: 1,
    })
    expect(typeof events[0].createdAt).toBe('number')
    expect(repository.transition('job-1', 'completed', 'running')).toBeNull()
  })

  it('事件写入失败会回滚状态变更', () => {
    const database = open()
    const repository = new AuthorJobRepository(database)
    repository.start(request())
    database.exec("CREATE TRIGGER fail_event BEFORE INSERT ON author_job_events BEGIN SELECT RAISE(ABORT, 'test'); END;")
    expect(() => repository.transition('job-1', 'queued', 'running', { type: 'status', data: 'running' })).toThrow('test')
    expect(repository.get('job-1')?.status).toBe('queued')
    expect(repository.events('job-1')).toEqual([])
  })

  it('事件按任务独立编号，并支持严格 after 分页且每页最多 200 条', () => {
    const repository = new AuthorJobRepository(open())
    const first = repository.start(request({ id: 'job-a', requestId: 'request-a' }))
    const second = repository.start(request({ id: 'job-b', requestId: 'request-b' }))

    const appended = repository.append(first.id, 'status', 'running')
    expect(appended).toMatchObject({
      jobId: 'job-a',
      type: 'status',
      data: 'running',
      sequence: 1,
    })
    expect(typeof appended.createdAt).toBe('number')
    for (let index = 2; index <= 205; index++) {
      repository.append(first.id, 'assistant', String(index))
    }
    repository.append(second.id, 'assistant', '1')
    repository.append(second.id, 'tool', '2')
    repository.append(second.id, 'error', '3')

    const page = repository.events(first.id)
    expect(page).toHaveLength(200)
    expect(page.map(event => event.sequence)).toEqual(
      Array.from({ length: 200 }, (_, index) => index + 1),
    )
    expect(repository.events(first.id, 1)[0].sequence).toBe(2)
    expect(repository.events(first.id, 200).map(event => event.sequence))
      .toEqual([201, 202, 203, 204, 205])
    expect(repository.events(first.id, 205)).toEqual([])
    expect(repository.events(second.id).map(event => event.sequence)).toEqual([1, 2, 3])
  })

  it('跨重启保留记录，并把所有非终态任务标为 interrupted', () => {
    const file = path.join(tempDir, 'author-jobs.sqlite')
    const firstDatabase = open(file)
    const first = new AuthorJobRepository(firstDatabase)
    const queued = first.start(request({ id: 'queued', requestId: 'request-queued' }))
    const running = first.start(request({ id: 'running', requestId: 'request-running' }))
    first.transition(running.id, 'queued', 'running')
    const waiting = first.start(request({ id: 'waiting', requestId: 'request-waiting' }))
    first.transition(waiting.id, 'queued', 'waiting_input')
    const cancelling = first.start(request({ id: 'cancelling', requestId: 'request-cancelling' }))
    first.transition(cancelling.id, 'queued', 'cancelling')
    const completed = first.start(request({ id: 'completed', requestId: 'request-completed' }))
    first.transition(completed.id, 'queued', 'running')
    first.transition(completed.id, 'running', 'completed')
    const failed = first.start(request({ id: 'failed', requestId: 'request-failed' }))
    first.transition(failed.id, 'queued', 'running')
    first.transition(failed.id, 'running', 'failed')
    close(firstDatabase)

    const secondDatabase = open(file)
    const second = new AuthorJobRepository(secondDatabase)
    expect(second.list('author-a').map(job => job.id).sort())
      .toEqual(['cancelling', 'completed', 'failed', 'queued', 'running', 'waiting'])

    expect(second.interruptRunning()).toBe(4)
    const interruptedIds = [queued.id, running.id, waiting.id, cancelling.id]
    for (const id of interruptedIds) {
      expect(second.get(id)?.status).toBe('interrupted')
      const events = second.events(id)
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ jobId: id, type: 'status', sequence: 1, data: 'interrupted' })
    }
    expect(second.get(completed.id)?.status).toBe('completed')
    expect(second.get(failed.id)?.status).toBe('failed')
    expect(second.events(completed.id)).toEqual([])
    expect(second.events(failed.id)).toEqual([])

    expect(second.interruptRunning()).toBe(0)
    for (const id of interruptedIds) {
      expect(second.get(id)?.status).toBe('interrupted')
      expect(second.events(id)).toHaveLength(1)
    }
  })

  it('retryOf 禁止指向其他作者的作业', () => {
    const repository = new AuthorJobRepository(open())
    const original = repository.start(request({ id: 'original', requestId: 'request-original' }))
    repository.transition(original.id, 'queued', 'running')
    repository.transition(original.id, 'running', 'failed')

    expect(() => repository.start(request({
      id: 'foreign-retry',
      requestId: 'request-foreign-retry',
      authorId: 'author-b',
      retryOf: original.id,
    }))).toThrow('AUTHOR_JOB_RETRY_AUTHOR_MISMATCH')
    expect(repository.list('author-b')).toEqual([])

    const retry = repository.start(request({
      id: 'same-author-retry',
      requestId: 'request-same-author-retry',
      retryOf: original.id,
    }))
    expect(retry.id).toBe('same-author-retry')
    expect(repository.list('author-a').map(job => job.id).sort())
      .toEqual(['original', 'same-author-retry'])
  })
})
