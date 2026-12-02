import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initProjectDatabase, closeProjectDatabase, getProjectDb, SCHEMA_VERSION } from '../database'
import { DraftRepository } from '../repositories/draft-repository'
import { ProjectCoreRepository } from '../repositories/project-core-repository'
import type { AuthorCoreConfig } from '../../src/shared/author-core'

describe('草稿作者来源持久化', () => {
  let projectDir: string

  beforeEach(() => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-draft-writer-'))
  })

  afterEach(() => {
    closeProjectDatabase()
    fs.rmSync(projectDir, { recursive: true, force: true })
  })

  it('persists the book-selected author after reopening and leaves another book on standard', () => {
    const saved: AuthorCoreConfig = { mode: 'persona', endpoint: 'http://127.0.0.1:43117', snapshot: {
      protocolVersion: 1, capabilities: ['write.prose'], snapshotId: 'v1', authorName: '阿青', model: 'ink',
    } }
    initProjectDatabase(projectDir)
    ProjectCoreRepository.init('渡口')
    ProjectCoreRepository.update({ authorCore: saved })
    closeProjectDatabase()
    const other = path.join(projectDir, 'other')
    fs.mkdirSync(other)
    initProjectDatabase(other)
    ProjectCoreRepository.init('山路')
    expect(ProjectCoreRepository.get()?.authorCore).toBeUndefined()
    closeProjectDatabase()
    initProjectDatabase(projectDir)
    expect(ProjectCoreRepository.get()?.authorCore).toEqual(saved)
    ProjectCoreRepository.update({ authorCore: { mode: 'standard', endpoint: saved.endpoint } })
    expect(ProjectCoreRepository.get()?.authorCore).toEqual({ mode: 'standard', endpoint: saved.endpoint })
  })

  it('新库：作者快照随草稿保存，旧式/手动草稿保持 undefined', () => {
    initProjectDatabase(projectDir)
    const db = getProjectDb()!

    const manualId = DraftRepository.create({
      chapterNumber: 1, version: 1, source: 'rewrite', content: '手改旧稿', wordCount: 4,
    })
    const personaId = DraftRepository.create({
      chapterNumber: 1,
      version: 2,
      source: 'write',
      content: '人格稿正文',
      wordCount: 5,
      writer: { mode: 'persona', authorName: '墨枢执笔', model: 'model-a', snapshotId: 'a'.repeat(64) },
    })

    expect(DraftRepository.getMeta(manualId)?.writer).toBeUndefined()
    const manualRow = db.prepare('SELECT writer_json FROM drafts WHERE id = ?').get(manualId) as { writer_json: string | null }
    expect(manualRow.writer_json).toBeNull()
    expect(DraftRepository.getMeta(personaId)?.writer).toEqual({
      mode: 'persona', authorName: '墨枢执笔', model: 'model-a', snapshotId: 'a'.repeat(64),
    })
    expect(DraftRepository.getFull(personaId)).toMatchObject({
      content: '人格稿正文',
      writer: { mode: 'persona', authorName: '墨枢执笔', model: 'model-a' },
    })
  })

  it('v7 旧库：迁移补 writer_json，旧草稿仍为 undefined，重复打开幂等', () => {
    initProjectDatabase(projectDir)
    const oldId = DraftRepository.create({
      chapterNumber: 2, version: 1, source: 'write', content: '迁移前旧稿', wordCount: 5,
    })
    const db = getProjectDb()!
    db.exec('ALTER TABLE drafts DROP COLUMN writer_json')
    db.pragma('user_version = 7')
    closeProjectDatabase()

    initProjectDatabase(projectDir)
    expect(Number(getProjectDb()!.pragma('user_version', { simple: true }))).toBe(SCHEMA_VERSION)
    const columns = (getProjectDb()!.prepare('PRAGMA table_info(drafts)').all() as Array<{ name: string }>).map(c => c.name)
    expect(columns).toContain('writer_json')
    expect(DraftRepository.getMeta(oldId)?.writer).toBeUndefined()

    const created = DraftRepository.createWithVersion({
      chapterNumber: 2,
      version: 2,
      source: 'write',
      content: '迁移后新稿',
      wordCount: 5,
      writer: { mode: 'standard' },
    }, { allocateVersion: true })
    expect(created.version).toBe(2)
    expect(DraftRepository.getMeta(created.id)?.writer).toEqual({ mode: 'standard' })

    closeProjectDatabase()
    initProjectDatabase(projectDir)
    expect(Number(getProjectDb()!.pragma('user_version', { simple: true }))).toBe(SCHEMA_VERSION)
    expect(DraftRepository.getMeta(created.id)?.writer).toEqual({ mode: 'standard' })
  })

  it('项目约束下并发分配版本：与请求版本取 max，返回实际版本', () => {
    initProjectDatabase(projectDir)
    DraftRepository.create({
      chapterNumber: 3, version: 3, source: 'write', content: '已有 v3', wordCount: 4,
    })

    const first = DraftRepository.createWithVersion({
      chapterNumber: 3, version: 3, source: 'write', content: '并发请求 A', wordCount: 5,
    }, { allocateVersion: true })
    const second = DraftRepository.createWithVersion({
      chapterNumber: 3, version: 3, source: 'write', content: '并发请求 B', wordCount: 5,
    }, { allocateVersion: true })
    expect([first.version, second.version]).toEqual([4, 5])

    const ahead = DraftRepository.createWithVersion({
      chapterNumber: 3, version: 12, source: 'write', content: '请求版本更高', wordCount: 6,
    }, { allocateVersion: true })
    const next = DraftRepository.createWithVersion({
      chapterNumber: 3, version: 12, source: 'write', content: '继续并发', wordCount: 5,
    }, { allocateVersion: true })
    expect([ahead.version, next.version]).toEqual([12, 13])

    const versions = (getProjectDb()!.prepare('SELECT version FROM drafts WHERE chapter_number = 3 ORDER BY version').all() as Array<{ version: number }>)
      .map(row => row.version)
    expect(versions).toEqual([3, 4, 5, 12, 13])
  })

  it('读回只暴露合法 writer 字段，不泄露章节正文等额外内容', () => {
    initProjectDatabase(projectDir)
    const id = DraftRepository.create({
      chapterNumber: 4, version: 1, source: 'write', content: '不应泄露的原章节', wordCount: 8,
    })
    const db = getProjectDb()!

    db.prepare('UPDATE drafts SET writer_json = ? WHERE id = ?').run(JSON.stringify({
      mode: 'persona',
      authorName: '甲',
      model: 'm',
      snapshotId: 'abc123',
      content: '不应泄露的原章节',
      chapterNumber: 99,
      extra: 'drop me',
    }), id)
    expect(DraftRepository.getMeta(id)?.writer).toEqual({
      mode: 'persona', authorName: '甲', model: 'm', snapshotId: 'abc123',
    })

    db.prepare('UPDATE drafts SET writer_json = ? WHERE id = ?').run(JSON.stringify({ mode: 'invalid', content: 'x' }), id)
    expect(DraftRepository.getMeta(id)?.writer).toBeUndefined()

    db.prepare('UPDATE drafts SET writer_json = ? WHERE id = ?').run('{broken', id)
    expect(DraftRepository.getMeta(id)?.writer).toBeUndefined()
  })

  it('preserves verified planner and per-call guidance coverage across reopen', () => {
    initProjectDatabase(projectDir)
    const planner = { id: 'directive:planner', revision: 3, text: 'raw user guidance' }
    const drafting = { id: 'directive:draft', revision: 1, text: 'raw user guidance' }
    const invalid = [{ id: '../unsafe/id', revision: 2 }, { id: 'directive:invalid-revision', revision: 0 }, { id: 'bad', revision: 1.5 }]
    const id = DraftRepository.create({
      chapterNumber: 5, version: 1, source: 'write', content: '提案后的稿件', wordCount: 6,
      writer: { mode: 'persona', snapshotId: 'snapshot-1', experienceRun: {
        protocolVersion: 1, runId: 'run-1', snapshotId: 'snapshot-1', status: 'disabled',
        outlineDigest: 'c'.repeat(64), presented: [], adopted: [], guidance: [planner, ...invalid],
        prose: [
          { stage: 'prose', sceneIds: ['scene-1'], viaChoice: [], guidance: [drafting, ...invalid] },
          { stage: 'continuation', sceneIds: ['scene-1'], viaChoice: [], guidance: [] },
          { stage: 'compression', sceneIds: [], viaChoice: [] },
        ],
      } },
    })
    const json = getProjectDb()!.prepare('SELECT writer_json FROM drafts WHERE id = ?').pluck().get(id)
    expect(json).not.toContain('raw user guidance')
    expect(json).not.toContain('directive:invalid-revision')
    closeProjectDatabase()
    initProjectDatabase(projectDir)
    const receipt = DraftRepository.getMeta(id)?.writer?.experienceRun
    expect(receipt?.guidance).toEqual([{ id: planner.id, revision: 3 }])
    expect(receipt?.prose.map(call => call.guidance)).toEqual([[{ id: drafting.id, revision: 1 }], [], undefined])
  })

  it('草稿行写入失败时正文一并回滚，不留下半条记录', () => {
    initProjectDatabase(projectDir)
    const db = getProjectDb()!
    const contentsBefore = (db.prepare('SELECT COUNT(*) AS n FROM contents').get() as { n: number }).n
    db.exec(`CREATE TRIGGER fail_draft_insert BEFORE INSERT ON drafts BEGIN SELECT RAISE(ABORT, 'draft failure'); END`)

    expect(() => DraftRepository.createWithVersion({
      chapterNumber: 5,
      version: 1,
      source: 'write',
      content: '事务失败不应残留',
      wordCount: 8,
      writer: { mode: 'standard' },
    }, { allocateVersion: true })).toThrow('draft failure')

    expect((db.prepare('SELECT COUNT(*) AS n FROM contents').get() as { n: number }).n).toBe(contentsBefore)
    expect((db.prepare('SELECT COUNT(*) AS n FROM drafts').get() as { n: number }).n).toBe(0)
  })
})
