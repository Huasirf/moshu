import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initProjectDatabase, closeProjectDatabase, getProjectDb } from '../database'
import { ProjectCoreRepository } from '../repositories/project-core-repository'
import { DraftRepository } from '../repositories/draft-repository'
import { RevisionRepository } from '../repositories/revision-repository'
import type { AuthorCoreConfig } from '../../src/shared/author-core'

const persona: AuthorCoreConfig = {
  mode: 'persona', endpoint: 'http://127.0.0.1:43117', runtime: 'internal', growth: 'fixed',
  snapshot: { protocolVersion: 1, capabilities: ['write.prose'], snapshotId: 'v1', authorName: '阿青', model: 'ink' },
}

describe('strip acceptance: two synthetic projects', () => {
  let root: string
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-strip-acc-')) })
  afterEach(() => { closeProjectDatabase(); fs.rmSync(root, { recursive: true, force: true }) })

  it('never-persona project keeps working config and standard drafts', () => {
    const dir = path.join(root, 'fresh')
    fs.mkdirSync(dir)
    initProjectDatabase(dir)
    ProjectCoreRepository.init('新书')
    expect(ProjectCoreRepository.get()?.authorCore).toBeUndefined()
    ProjectCoreRepository.update({ authorCore: { mode: 'standard', endpoint: 'http://127.0.0.1:43117' } })
    closeProjectDatabase()

    initProjectDatabase(dir)
    expect(ProjectCoreRepository.get()?.authorCore).toEqual({ mode: 'standard', endpoint: 'http://127.0.0.1:43117' })
    const draft = DraftRepository.createWithVersion({ chapterNumber: 1, version: 1, source: 'write',
      content: '标准写手写下的正文。', wordCount: 10, writer: { mode: 'standard' } }, { allocateVersion: true })
    expect(DraftRepository.getMeta(draft.id)?.writer).toEqual({ mode: 'standard' })
    expect(DraftRepository.getFull(draft.id)?.content).toBe('标准写手写下的正文。')
  })

  it('persona-bound project keeps legacy config, legacy drafts and pending selection revisions readable', () => {
    const dir = path.join(root, 'legacy')
    fs.mkdirSync(dir)
    initProjectDatabase(dir)
    ProjectCoreRepository.init('旧书')
    ProjectCoreRepository.update({ authorCore: persona })
    closeProjectDatabase()

    initProjectDatabase(dir)
    // 旧配置按原有规则归一：growth=fixed 视为固定快照，不落字段
    expect(ProjectCoreRepository.get()?.authorCore).toEqual({
      mode: 'persona', endpoint: 'http://127.0.0.1:43117', runtime: 'internal', snapshot: persona.snapshot,
    })

    const legacy = DraftRepository.create({ chapterNumber: 1, version: 1, source: 'write', content: '人格写手写下的第一章正文。', wordCount: 12,
      writer: { mode: 'persona', authorName: '阿青', model: 'ink', snapshotId: 'v1', executionId: 'exec-1',
        referenceIds: ['ref-1'], bookMemoryVersions: [{ id: 'mem-1', revision: 2 }] } })
    const meta = DraftRepository.getMeta(legacy)?.writer
    expect(meta).toMatchObject({ mode: 'persona', authorName: '阿青', model: 'ink', snapshotId: 'v1',
      referenceIds: ['ref-1'], bookMemoryVersions: [{ id: 'mem-1', revision: 2 }] })
    expect(DraftRepository.getFull(legacy)?.content).toContain('人格写手')

    // 旧版本客户端写下的待处理选区修订（selection_json 原样保留）
    const db = getProjectDb()!
    const revisionId = RevisionRepository.create({ baseDraftId: legacy, revisionIndex: 1, revisionType: 'refine',
      userPrompt: '把第一章的开头收紧一点', content: '收紧后的人格写手第一章正文。', wordCount: 14 })
    db.prepare('UPDATE revisions SET selection_json = ? WHERE id = ?').run(JSON.stringify({
      draftVersion: 'a'.repeat(64), coreVersion: 'b'.repeat(64), blueprintVersion: null,
      offset: 0, original: '人格写手', insertedLength: 4, writer: { mode: 'persona', model: 'ink', snapshotId: 'v1' },
    }), revisionId)

    const pending = RevisionRepository.listPending(dir)
    expect(pending.map(row => row.id)).toContain(revisionId)
    const stored = db.prepare('SELECT selection_json FROM revisions WHERE id = ?').pluck().get(revisionId) as string
    expect(JSON.parse(stored).writer).toEqual({ mode: 'persona', model: 'ink', snapshotId: 'v1' })

    RevisionRepository.markMerged(revisionId, legacy)
    expect(RevisionRepository.listPending(dir)).toHaveLength(0)

    // 旧书继续起草：新草稿一律记为标准写手，历史人格草稿不受影响
    const fresh = DraftRepository.createWithVersion({ chapterNumber: 1, version: 2, source: 'write',
      content: '标准写手接着写的第二章正文。', wordCount: 14, writer: { mode: 'standard' } }, { allocateVersion: true })
    expect(fresh.version).toBe(2)
    expect(DraftRepository.getMeta(fresh.id)?.writer).toEqual({ mode: 'standard' })
    expect(DraftRepository.getMeta(legacy)?.writer?.mode).toBe('persona')
  })

  it('a damaged legacy author_core_json still opens the book and stays editable', () => {
    const dir = path.join(root, 'damaged')
    fs.mkdirSync(dir)
    initProjectDatabase(dir)
    ProjectCoreRepository.init('损坏配置')
    getProjectDb()!.prepare("UPDATE project_core SET author_core_json = ? WHERE id = 'main'").run('{broken')
    closeProjectDatabase()

    initProjectDatabase(dir)
    expect(ProjectCoreRepository.get()?.authorCore).toEqual({ mode: 'persona', endpoint: 'http://127.0.0.1:43117' })
    ProjectCoreRepository.update({ authorCore: { mode: 'standard', endpoint: 'http://127.0.0.1:43117' } })
    expect(ProjectCoreRepository.get()?.authorCore?.mode).toBe('standard')
  })
})
