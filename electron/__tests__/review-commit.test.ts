import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeProjectDatabase, initProjectDatabase } from '../database'
import { DraftRepository } from '../repositories/draft-repository'
import { PipelineRepository } from '../repositories/pipeline-repository'
import { ReviewRepository, type ReviewCommitInput } from '../repositories/review-repository'
import { ReviewFindingRepository } from '../repositories/review-finding-repository'

describe('审稿报告及台账的事务提交', () => {
  let project: string
  let input: ReviewCommitInput
  beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-review-'))
    initProjectDatabase(project)
    const id = DraftRepository.create({ chapterNumber: 1, version: 1, source: 'write', content: '纸票', wordCount: 2 })
    input = { projectPath: project, baseDraftId: id, version: 1, chapterNumber: 1, expectedBody: '纸票',
      reviewIndex: 1, content: JSON.stringify({ items: [{ category: '因果', description: '缺少动机', severity: 'warning' }] }),
      findings: [{ chapterNumber: 1, draftId: String(id), stage: 'llm-review', category: '因果', message: '缺少动机', severity: 'warning' }] }
  })
  afterEach(() => {
    closeProjectDatabase()
    fs.rmSync(project, { recursive: true, force: true })
  })
  it('writes one report and findings, advances the current version, rejects concurrent replays', () => {
    const id = ReviewRepository.commit(input)
    expect(ReviewRepository.getFull(id)?.matchesSavedDraft).toBe(true)
    expect(PipelineRepository.get(1)?.stage).toBe('reviewed')
    expect(() => ReviewRepository.commit(input)).toThrow('更新的审稿')
    expect(ReviewRepository.listByDraft(input.baseDraftId)).toHaveLength(1)
    expect(ReviewFindingRepository.listByDraft(String(input.baseDraftId))).toHaveLength(1)
    DraftRepository.updateContent(input.baseDraftId, '船票', 2)
    expect(ReviewRepository.getLatestByDraft(input.baseDraftId)?.matchesSavedDraft).toBe(false)
    expect(() => ReviewRepository.commit({ ...input, reviewIndex: 2 })).toThrow('稿件已变更')
  })
  it('rolls back report and findings on invalid input halfway through and rejects the wrong project', () => {
    ReviewRepository.commit(input)
    const previous = ReviewFindingRepository.listByDraft(String(input.baseDraftId))
    const invalid = { ...input.findings[0], message: '' }
    expect(() => ReviewRepository.commit({ ...input, reviewIndex: 2, findings: [input.findings[0], invalid] })).toThrow()
    expect(ReviewFindingRepository.listByDraft(String(input.baseDraftId))).toEqual(previous)
    expect(ReviewRepository.getNextIndex(input.baseDraftId)).toBe(2)
    expect(() => ReviewRepository.commit({ ...input, projectPath: path.join(project, 'other') })).toThrow('PROJECT_CHANGED')
  })
  it('keeps findings per version and only advances the newest active draft', () => {
    const id = DraftRepository.create({ chapterNumber: 1, version: 2, source: 'rewrite', content: '纸票', wordCount: 2 })
    ReviewRepository.commit(input)
    expect(PipelineRepository.get(1)).toBeNull()
    ReviewRepository.commit({ ...input, version: 2, baseDraftId: id, findings: [] })
    expect(ReviewFindingRepository.listByChapter(1)).toHaveLength(1)
    expect(PipelineRepository.get(1)?.stage).toBe('reviewed')
  })
})
