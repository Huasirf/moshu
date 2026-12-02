import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { closeProjectDatabase, getProjectDb, initProjectDatabase } from '../database'
import { BlueprintRepository, type BlueprintData } from '../repositories/blueprint-repository'
import { DraftRepository } from '../repositories/draft-repository'
import { RevisionRepository } from '../repositories/revision-repository'
import { listStoryRevisions, readStoryDocument, undoStoryRevision } from '../repositories/story-revision-repository'
import { ProjectCoreRepository } from '../repositories/project-core-repository'
import { savedDraftRange, type SelectionRevisionRequest } from '../../src/shared/selection-revision'

const TEMP_PREFIX = 'moshu-pending-inbox-'
const PROJECT_TEMP_PREFIX = `${TEMP_PREFIX}project-`

let project: string
let temporaryProjects: string[] = []

function createProject(label: string): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), `${PROJECT_TEMP_PREFIX}${label}-`))
  temporaryProjects.push(folder)
  initProjectDatabase(folder)
  return folder
}

function removeTemporaryProjects(): void {
  const tempRoot = path.resolve(os.tmpdir())
  for (const folder of temporaryProjects) {
    const resolved = path.resolve(folder)
    if (path.dirname(resolved) !== tempRoot || !path.basename(resolved).startsWith(PROJECT_TEMP_PREFIX)) {
      throw new Error('Unsafe cleanup path')
    }
    fs.rmSync(resolved, { recursive: true, force: true })
  }
}

function book(chapterNumber: number, title: string): BlueprintData {
  return {
    chapterNumber,
    title,
    role: '',
    purpose: '推进剧情',
    characters: [],
    keyEvents: '关键事件',
    notes: '',
    notesUpdatedAt: '',
    suspenseHook: '',
    userGuidance: '',
  }
}

function createDraft(chapterNumber: number, content: string, version = 1): number {
  return DraftRepository.create({
    chapterNumber,
    version,
    source: 'write',
    content,
    wordCount: content.replace(/\s/g, '').length,
  })
}

function createRevision(baseDraftId: number, revisionIndex: number, content: string, userPrompt = ''): number {
  return RevisionRepository.create({
    baseDraftId,
    revisionIndex,
    revisionType: 'refine',
    userPrompt,
    content,
    wordCount: content.replace(/\s/g, '').length,
  })
}

beforeEach(() => {
  temporaryProjects = []
  project = createProject('primary')
})

afterEach(() => {
  try {
    closeProjectDatabase()
  } finally {
    removeTemporaryProjects()
  }
})

describe('待处理修稿收件箱', () => {
  it('lists only pending revisions with chapter metadata and previews the current draft version', () => {
    BlueprintRepository.upsert(book(1, '最后一班'))
    BlueprintRepository.upsert(book(2, '海雾'))

    const firstDraft = createDraft(1, '她交出了半张船票。')
    const olderRevision = createRevision(firstDraft, 1, '她交出了船票。', '补上船票')
    const newerRevision = createRevision(firstDraft, 2, '她把船票递给检票员。', '加强动作')
    const secondDraft = createDraft(2, '汽笛响了。')
    const secondChapterRevision = createRevision(secondDraft, 1, '汽笛第二次响起。', '重复制造压迫感')
    const discardedRevision = createRevision(secondDraft, 2, '无人听见汽笛。', '删掉声音')
    RevisionRepository.markDiscarded(discardedRevision)

    const pending = RevisionRepository.listPending(project)
    expect(pending.map(item => item.id)).toEqual([newerRevision, olderRevision, secondChapterRevision])
    expect(pending[0]).toMatchObject({
      id: newerRevision,
      baseDraftId: firstDraft,
      chapterNumber: 1,
      chapterTitle: '最后一班',
      draftVersion: 1,
      revisionIndex: 2,
      userPrompt: '加强动作',
    })

    const preview = RevisionRepository.previewPending(project, newerRevision)
    expect(preview).toMatchObject({
      before: '她交出了半张船票。',
      after: '她把船票递给检票员。',
    })
    expect(preview.version).toMatch(/^[a-f0-9]{64}$/)
    expect(() => RevisionRepository.previewPending(project, discardedRevision)).toThrow('REVISION_RESOLVED')
    expect(() => RevisionRepository.previewPending(project, 0)).toThrow('REVISION_MISSING')
  })

  it('rejects writes against another open book even when draft and revision IDs collide', () => {
    const draftId = createDraft(1, '原书正文。')
    const revisionId = createRevision(draftId, 1, '原书改稿。', '原书修稿')
    const preview = RevisionRepository.previewPending(project, revisionId)

    const otherProject = createProject('other')
    const otherDraftId = createDraft(1, '另一本书的正文。')
    const otherRevisionId = createRevision(otherDraftId, 1, '另一本书的改稿。', '另一本书修稿')

    expect(otherDraftId).toBe(draftId)
    expect(otherRevisionId).toBe(revisionId)
    expect(() => RevisionRepository.listPending(project)).toThrow('PROJECT_CHANGED')
    expect(() => RevisionRepository.previewPending(project, revisionId)).toThrow('PROJECT_CHANGED')
    expect(() => RevisionRepository.resolvePending(project, revisionId, preview.version, 'accept')).toThrow('PROJECT_CHANGED')
    expect(DraftRepository.getFull(otherDraftId)?.content).toBe('另一本书的正文。')
    expect(RevisionRepository.listPending(otherProject).map(item => item.id)).toEqual([otherRevisionId])

    initProjectDatabase(project)
    expect(DraftRepository.getFull(draftId)?.content).toBe('原书正文。')
    expect(RevisionRepository.listPending(project).map(item => item.id)).toEqual([revisionId])
    expect(RevisionRepository.getFull(revisionId)?.status).toBe('pending')
  })

  it('detects a manual draft edit made after preview and writes nothing', () => {
    const draftId = createDraft(1, '她交出了半张船票。')
    const revisionId = createRevision(draftId, 1, '她把船票收进了袖口。', '改变动作')
    const preview = RevisionRepository.previewPending(project, revisionId)

    DraftRepository.updateContent(draftId, '她交出了整张船票。', 8)
    expect(() => RevisionRepository.resolvePending(project, revisionId, preview.version, 'accept'))
      .toThrow('REVISION_STALE')

    expect(DraftRepository.getFull(draftId)?.content).toBe('她交出了整张船票。')
    expect(RevisionRepository.getFull(revisionId)?.status).toBe('pending')
    expect(RevisionRepository.listPending(project).map(item => item.id)).toEqual([revisionId])
    expect(listStoryRevisions(project)).toEqual([])

    const refreshed = RevisionRepository.previewPending(project, revisionId)
    expect(refreshed.before).toBe('她交出了整张船票。')
    expect(refreshed.version).not.toBe(preview.version)
  })

  it('accepts once, records undo history, and rejects repeated acceptance', () => {
    const draftId = createDraft(1, '她交出了半张船票。')
    const revisionId = createRevision(draftId, 1, '她把整张船票放回票夹。', '让结局更冷')
    const preview = RevisionRepository.previewPending(project, revisionId)

    const accepted = RevisionRepository.resolvePending(project, revisionId, preview.version, 'accept')
    expect(accepted).not.toBeNull()
    expect(DraftRepository.getFull(draftId)?.content).toBe('她把整张船票放回票夹。')
    expect(RevisionRepository.getFull(revisionId)).toMatchObject({ status: 'merged', mergedToDraftId: draftId })
    expect(RevisionRepository.listPending(project)).toEqual([])
    expect(listStoryRevisions(project)).toHaveLength(1)

    expect(() => RevisionRepository.resolvePending(project, revisionId, preview.version, 'accept'))
      .toThrow('REVISION_RESOLVED')
    expect(DraftRepository.getFull(draftId)?.content).toBe('她把整张船票放回票夹。')
    expect(listStoryRevisions(project)).toHaveLength(1)
  })

  it('discards a pending revision without changing the draft or creating history', () => {
    const draftId = createDraft(1, '她交出了半张船票。')
    const revisionId = createRevision(draftId, 1, '她把船票烧掉了。', '不要这个方向')
    const preview = RevisionRepository.previewPending(project, revisionId)

    expect(RevisionRepository.resolvePending(project, revisionId, preview.version, 'discard')).toBeNull()
    expect(DraftRepository.getFull(draftId)?.content).toBe('她交出了半张船票。')
    expect(RevisionRepository.getFull(revisionId)).toMatchObject({ status: 'discarded', mergedToDraftId: null })
    expect(RevisionRepository.listPending(project)).toEqual([])
    expect(listStoryRevisions(project)).toEqual([])

    expect(() => RevisionRepository.resolvePending(project, revisionId, preview.version, 'accept'))
      .toThrow('REVISION_RESOLVED')
    expect(DraftRepository.getFull(draftId)?.content).toBe('她交出了半张船票。')
  })

  it('cannot overwrite archived or finalized prose and leaves the revision queued', () => {
    const draftId = createDraft(1, '归档正文。')
    const revisionId = createRevision(draftId, 1, '试图覆盖归档正文。', '覆盖归档稿')

    for (const status of ['archived', 'finalized']) {
      DraftRepository.updateStatus(draftId, status)
      const preview = RevisionRepository.previewPending(project, revisionId)
      expect(() => RevisionRepository.resolvePending(project, revisionId, preview.version, 'accept'))
        .toThrow('已定稿或归档正文不能直接覆盖')
      expect(DraftRepository.getFull(draftId)?.content).toBe('归档正文。')
      expect(RevisionRepository.getFull(revisionId)?.status).toBe('pending')
      expect(listStoryRevisions(project)).toEqual([])
    }
  })

  it('applies acceptance atomically with undo metadata and restores the exact prior draft', () => {
    BlueprintRepository.upsert(book(1, '最后一班'))
    const before = '她交出了半张船票。\n灯火摇晃。'
    const after = '她把整张船票放回票夹。\n灯火熄灭。'
    const draftId = createDraft(1, before)
    const revisionId = createRevision(draftId, 1, after, '让结局更冷')
    const draftBefore = DraftRepository.getFull(draftId)!
    const preview = RevisionRepository.previewPending(project, revisionId)

    const accepted = RevisionRepository.resolvePending(project, revisionId, preview.version, 'accept')
    expect(accepted).toMatchObject({
      intent: '采纳修稿 #1',
      summary: '让结局更冷',
      status: 'applied',
      changes: [{
        kind: 'draft',
        id: String(draftId),
        field: 'content',
        before,
        after,
        draftState: {
          beforeStatus: 'draft',
          beforeWordCount: draftBefore.wordCount,
          afterStatus: 'draft',
        },
      }],
    })
    expect(DraftRepository.getFull(draftId)).toMatchObject({
      content: after,
      status: 'draft',
      wordCount: after.replace(/\s/g, '').length,
    })
    expect(RevisionRepository.getFull(revisionId)).toMatchObject({ status: 'merged', mergedToDraftId: draftId })
    expect(listStoryRevisions(project)).toEqual([accepted])

    const undone = undoStoryRevision(project, accepted!.id)
    expect(undone.status).toBe('undone')
    expect(DraftRepository.getFull(draftId)).toMatchObject({
      content: before,
      status: 'draft',
      wordCount: draftBefore.wordCount,
    })
    expect(listStoryRevisions(project)[0].status).toBe('undone')
  })

  function selectionRequest(draftId: number, content: string): SelectionRevisionRequest {
    ProjectCoreRepository.init('测试书')
    BlueprintRepository.upsert(book(1, '钟声'))
    const target = '钟声🌙。'
    const from = content.replace(/\r\n/g, '\n').lastIndexOf(target)
    return {
      projectPath: project,
      draftId,
      draftVersion: readStoryDocument(project, { kind: 'draft', id: String(draftId) }).version,
      coreVersion: readStoryDocument(project, { kind: 'core', id: 'main' }).version,
      blueprintVersion: readStoryDocument(project, { kind: 'blueprint', id: '1' }).version,
      range: savedDraftRange(content, { from, to: from + target.length, text: target })!,
      operation: 'replace', replacement: '门外又响了一声。', instruction: '改写第二次钟声。',
    }
  }

  it('persists the exact range of a repeated CRLF and emoji passage through restart, without applying until approved', () => {
    const body = '钟声🌙。\r\n\r\n钟声🌙。'
    const draftId = createDraft(1, body)
    const request = selectionRequest(draftId, body)
    const id = RevisionRepository.createSelection(request)
    expect(DraftRepository.getFull(draftId)?.content).toBe(body)
    closeProjectDatabase()
    initProjectDatabase(project)

    const preview = RevisionRepository.previewPending(project, id)
    expect(preview).toEqual({ before: body, after: '钟声🌙。\r\n\r\n门外又响了一声。', version: request.draftVersion, stale: false })
    RevisionRepository.resolvePending(project, id, preview.version, 'accept')
    expect(DraftRepository.getFull(draftId)?.content).toBe(preview.after)
    expect(() => RevisionRepository.resolvePending(project, id, preview.version, 'accept')).toThrow('REVISION_RESOLVED')
  })

  it('keeps the archived preview and blocks selection acceptance when the draft or blueprint changes', () => {
    const body = '钟声🌙。'
    const draftId = createDraft(1, body)
    const request = selectionRequest(draftId, body)
    const id = RevisionRepository.createSelection(request)
    BlueprintRepository.upsert(book(1, '章纲后来改变'))
    expect(RevisionRepository.previewPending(project, id)).toMatchObject({ before: body, stale: true })
    expect(() => RevisionRepository.resolvePending(project, id, request.draftVersion, 'accept')).toThrow('REVISION_STALE')
    DraftRepository.updateContent(draftId, '用户自己改过。', 7)
    expect(() => RevisionRepository.createSelection(request)).toThrow('REVISION_STALE')
    expect(RevisionRepository.previewPending(project, id)).toMatchObject({ before: body, stale: true })
    expect(RevisionRepository.resolvePending(project, id, request.draftVersion, 'discard')).toBeNull()
    expect(DraftRepository.getFull(draftId)?.content).toBe('用户自己改过。')
  })

  it('migrates existing v9 revisions with a nullable selection baseline', () => {
    const draftId = createDraft(1, '旧稿正文。')
    const revisionId = createRevision(draftId, 1, '旧修稿正文。')
    const db = getProjectDb()!
    db.exec('ALTER TABLE revisions DROP COLUMN selection_json')
    db.pragma('user_version = 9')
    closeProjectDatabase()
    initProjectDatabase(project)

    expect(getProjectDb()!.prepare('SELECT selection_json FROM revisions WHERE id = ?').get(revisionId)).toEqual({ selection_json: null })
    expect(RevisionRepository.previewPending(project, revisionId)).toMatchObject({ before: '旧稿正文。', after: '旧修稿正文。' })
  })
})
