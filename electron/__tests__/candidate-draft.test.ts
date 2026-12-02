import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import { closeProjectDatabase, initProjectDatabase } from '../database'
import { DraftRepository } from '../repositories/draft-repository'
import { BlueprintRepository, type BlueprintData } from '../repositories/blueprint-repository'
import { PipelineRepository } from '../repositories/pipeline-repository'

const book = { chapterNumber: 2, role: '', purpose: '撕票登船', characters: [], keyEvents: '检票',
  title: '最后一班', notes: '', notesUpdatedAt: '', suspenseHook: '', userGuidance: '' }
let project: string
let outline: BlueprintData
beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-candidate-'))
  initProjectDatabase(project)
  BlueprintRepository.upsert(book)
  outline = BlueprintRepository.getByChapter(2)!
})
afterEach(() => {
  closeProjectDatabase()
  fs.rmSync(project, { recursive: true, force: true })
})
const write = (content = '她交出了半张船票。') => DraftRepository.createWithVersion({
  chapterNumber: 2, version: 1, content, wordCount: content.length, source: 'write', unwrittenOutline: outline,
  writer: { mode: 'persona', authorName: '舟', model: 'fixture', snapshotId: 'v1' },
}, { markDrafted: true, allocateVersion: true })

describe('章节候选稿事务', () => {
  it('creates one candidate alongside a blank legacy stub, despite incorrect stored word counts', () => {
    const stub = DraftRepository.create({ chapterNumber: 2, version: 1, source: 'write', content: ' \n　', wordCount: 99 })
    expect(DraftRepository.candidateState(2)).toEqual({ existing: null, draftIds: [stub] })
    const saved = write()
    expect(saved.version).toBe(2)
    expect(DraftRepository.getFull(stub)?.content).toBe(' \n　')
    expect(DraftRepository.getFull(saved.id)).toMatchObject({ status: 'draft', writer: { mode: 'persona', snapshotId: 'v1' } })
    expect(PipelineRepository.get(2)?.stage).toBe('drafted')
    expect(() => write()).toThrow('DRAFT_ALREADY_EXISTS')
    expect(DraftRepository.listByChapter(2)).toHaveLength(2)
    expect(DraftRepository.getFinalizedByChapter(2)).toBeNull()
  })
  it('detects newly written legacy prose even when the cached word count is zero', () => {
    const prior = DraftRepository.create({ chapterNumber: 2, version: 1, source: 'write', content: '人工写入', wordCount: 0 })
    expect(DraftRepository.candidateState(2).existing?.id).toBe(prior)
    expect(() => write()).toThrow('DRAFT_ALREADY_EXISTS')
    expect(DraftRepository.getFull(prior)?.content).toBe('人工写入')
    expect(PipelineRepository.get(2)).toBeNull()
  })
  it('rejects moved outlines and empty model output before inserting a draft or advancing the stage', () => {
    expect(() => write('　')).toThrow('正文为空')
    BlueprintRepository.upsert({ ...outline, keyEvents: '她留下了船票' })
    expect(() => write()).toThrow('DRAFT_OUTLINE_CHANGED')
    expect(DraftRepository.listByChapter(2)).toEqual([])
    expect(PipelineRepository.get(2)).toBeNull()
  })
})
