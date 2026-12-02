/**
 * RevisionRepository — 修稿 (revisions 表 + contents 联动)
 *
 * 修稿是基于某一版草稿的探索分支。
 * 状态流转：pending → merged / discarded
 */
import { getProjectDb } from '../database'
import { ContentRepository } from './content-repository'
import { requireProjectDatabase } from './rehearsal-repository'
import { applyStoryRevision, readStoryDocument } from './story-revision-repository'
import { DraftRepository } from './draft-repository'
import { BlueprintRepository } from './blueprint-repository'
import { draftDisplayText, validDraftRange, type SelectionRevisionRequest } from '../../src/shared/selection-revision'

/** 修稿元数据（不含正文） */
export interface RevisionMeta {
    id: number
    baseDraftId: number
    revisionIndex: number
    revisionType: string
    status: string
    mergedToDraftId: number | null
    userPrompt: string
    reviewSourceId: number | null
    contentId: number
    wordCount: number
    createdAt: string
    updatedAt: string
}

/** 修稿完整数据（含正文） */
export interface RevisionFull extends RevisionMeta {
    content: string
}

export interface PendingRevision {
    id: number
    baseDraftId: number
    chapterNumber: number
    chapterTitle: string
    draftVersion: number
    revisionIndex: number
    userPrompt: string
}

interface SelectionBaseline {
    draftVersion: string
    coreVersion: string
    blueprintVersion: string | null
    offset: number
    original: string
    insertedLength: number
    writer?: SelectionRevisionRequest['writer']
}

function selectionContextIsCurrent(projectPath: string, draft: ReturnType<typeof DraftRepository.getFull>, baseline: SelectionBaseline) {
    if (!draft || ['finalized', 'archived'].includes(draft.status) || DraftRepository.getLatestByChapter(draft.chapterNumber)?.id !== draft.id) return false
    const currentVersion = readStoryDocument(projectPath, { kind: 'draft', id: String(draft.id) }).version
    const currentCore = readStoryDocument(projectPath, { kind: 'core', id: 'main' }).version
    const currentBlueprint = BlueprintRepository.getByChapter(draft.chapterNumber)
        ? readStoryDocument(projectPath, { kind: 'blueprint', id: String(draft.chapterNumber) }).version : null
    return currentVersion === baseline.draftVersion && currentCore === baseline.coreVersion && currentBlueprint === baseline.blueprintVersion
}

function rowToMeta(row: Record<string, unknown>): RevisionMeta {
    return {
        id: row.id as number,
        baseDraftId: row.base_draft_id as number,
        revisionIndex: row.revision_index as number,
        revisionType: row.revision_type as string,
        status: row.status as string,
        mergedToDraftId: (row.merged_to_draft_id as number | null) ?? null,
        userPrompt: (row.user_prompt as string) ?? '',
        reviewSourceId: (row.review_source_id as number | null) ?? null,
        contentId: row.content_id as number,
        wordCount: row.word_count as number,
        createdAt: row.created_at as string,
        updatedAt: row.updated_at as string,
    }
}

export class RevisionRepository {
    static listPending(projectPath: string): PendingRevision[] {
        const db = requireProjectDatabase(projectPath)
        return db.prepare(`
          SELECT r.id, r.base_draft_id AS baseDraftId, d.chapter_number AS chapterNumber,
            COALESCE(b.title, '') AS chapterTitle, d.version AS draftVersion,
            r.revision_index AS revisionIndex, r.user_prompt AS userPrompt
          FROM revisions r JOIN drafts d ON d.id = r.base_draft_id
          LEFT JOIN blueprints b ON b.chapter_number = d.chapter_number
          WHERE r.status = 'pending'
          ORDER BY d.chapter_number, d.version DESC, r.revision_index DESC
        `).all() as PendingRevision[]
    }

    static previewPending(projectPath: string, id: number) {
        const db = requireProjectDatabase(projectPath)
        if (!Number.isSafeInteger(id) || id < 1) throw new Error('REVISION_MISSING')
        const candidate = this.getFull(id)
        if (!candidate || candidate.status !== 'pending') throw new Error('REVISION_RESOLVED')
        const draft = DraftRepository.getFull(candidate.baseDraftId)
        if (!draft) throw new Error('REVISION_MISSING')
        const stored = db.prepare('SELECT selection_json FROM revisions WHERE id = ?').get(id) as { selection_json: string | null }
        if (stored.selection_json) {
            const baseline = JSON.parse(stored.selection_json) as SelectionBaseline
            const before = candidate.content.slice(0, baseline.offset) + baseline.original + candidate.content.slice(baseline.offset + baseline.insertedLength)
            return { before, after: candidate.content, version: baseline.draftVersion, stale: !selectionContextIsCurrent(projectPath, draft, baseline) }
        }
        const source = readStoryDocument(projectPath, { kind: 'draft', id: String(draft.id) })
        return { before: draft.content, after: candidate.content, version: source.version }
    }

    /** The source version and queue transition are checked in the same transaction as the manuscript. */
    static resolvePending(projectPath: string, id: number, version: string, decision: 'accept' | 'discard') {
        const db = requireProjectDatabase(projectPath)
        return db.transaction(() => {
            const preview = this.previewPending(projectPath, id)
            if (preview.version !== version) throw new Error('REVISION_STALE')
            if (decision === 'discard') {
                this.markDiscarded(id)
                return null
            }
            if (decision !== 'accept') throw new Error('INVALID_REVISION_ACTION')
            if (preview.stale) throw new Error('REVISION_STALE')
            const candidate = this.getFull(id)!
            const draftId = candidate.baseDraftId
            const revision = preview.before === preview.after ? null : applyStoryRevision(projectPath, {
                intent: `采纳修稿 #${candidate.revisionIndex}`,
                summary: candidate.userPrompt.trim().slice(0, 8000) || `已采纳修稿 #${candidate.revisionIndex}`,
                editWrittenText: true,
                edits: [{ kind: 'draft', id: String(draftId), field: 'content', version, oldText: preview.before, newText: preview.after }],
            })
            this.markMerged(id, draftId)
            return revision
        })()
    }

    static createSelection(request: SelectionRevisionRequest): number {
        const isVersion = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
        if (!request || typeof request.projectPath !== 'string' || !Number.isSafeInteger(request.draftId) || request.draftId < 1 ||
            !isVersion(request.draftVersion) || !isVersion(request.coreVersion) || (request.blueprintVersion !== null && !isVersion(request.blueprintVersion)) ||
            !['replace', 'before', 'after'].includes(request.operation) || typeof request.replacement !== 'string' ||
            !request.replacement.trim() || request.replacement.includes('\0') || request.replacement.length > 16000 ||
            typeof request.instruction !== 'string' || !request.instruction.trim() || request.instruction.length > 2000) throw new Error('INVALID_SELECTION_REVISION')
        const writer = request.writer
        if (writer && (!['standard', 'persona'].includes(writer.mode) ||
            (writer.mode === 'persona' && (typeof writer.snapshotId !== 'string' || !/^[\w:.-]{1,160}$/.test(writer.snapshotId))) ||
            (writer.model !== undefined && (typeof writer.model !== 'string' || writer.model.length > 240)) ||
            (writer.executionId !== undefined && (writer.mode !== 'persona' || typeof writer.executionId !== 'string' ||
                !/^[\w-]{1,80}$/.test(writer.executionId))))) throw new Error('INVALID_SELECTION_REVISION')
        const db = requireProjectDatabase(request.projectPath)
        return db.transaction(() => {
            const draft = DraftRepository.getFull(request.draftId)
            const blueprintVersion = request.blueprintVersion
            const baseline = { draftVersion: request.draftVersion, coreVersion: request.coreVersion, blueprintVersion }
            if (!draft || draft.content.length > 50000 || !validDraftRange(draft.content, request.range)) throw new Error('REVISION_STALE')
            const { content } = draft
            const { from, to } = request.range
            if ([from, to].some(offset => content[offset - 1] === '\r' && content[offset] === '\n')) throw new Error('INVALID_SELECTION_REVISION')
            const start = request.operation === 'after' ? to : from
            const end = request.operation === 'before' ? from : to
            const newline = content.includes('\r\n') && !content.replace(/\r\n/g, '').includes('\n') ? '\r\n' : '\n'
            const text = draftDisplayText(request.replacement).replace(/\n/g, newline)
            const insert = request.operation === 'before' && (start === 0 || content[start - 1] === '\n') ? text + newline + newline :
                request.operation === 'after' && (start === content.length || /[\r\n]/.test(content[start])) ? newline + newline + text : text
            const proof: SelectionBaseline = { ...baseline, offset: start, original: content.slice(start, end), insertedLength: insert.length,
                ...(writer && { writer: { mode: writer.mode, model: writer.model, ...(writer.mode === 'persona' && {
                    snapshotId: writer.snapshotId, ...(writer.executionId && { executionId: writer.executionId }),
                }) } }) }
            if (!selectionContextIsCurrent(request.projectPath, draft, proof)) throw new Error('REVISION_STALE')
            const after = content.slice(0, start) + insert + content.slice(end)
            if (after === content || after.length > 50000) throw new Error('INVALID_SELECTION_REVISION')
            const id = this.create({ baseDraftId: draft.id, revisionIndex: this.getNextIndex(draft.id), revisionType: 'refine',
                userPrompt: request.instruction, content: after, wordCount: after.replace(/\s/g, '').length })
            db.prepare('UPDATE revisions SET selection_json = ? WHERE id = ?').run(JSON.stringify(proof), id)
            return id
        }).immediate()
    }

    /** 创建修稿（事务：先入内容池再建元数据） */
    static create(params: {
        baseDraftId: number
        revisionIndex: number
        revisionType: 'refine' | 'review-fix'
        userPrompt?: string
        reviewSourceId?: number
        content: string
        wordCount: number
    }): number {
        const db = getProjectDb()
        if (!db) throw new Error('[RevisionRepository] 数据库未连接')

        const tx = db.transaction(() => {
            const contentId = ContentRepository.create(params.content)
            const result = db.prepare(`
        INSERT INTO revisions (
          base_draft_id, revision_index, revision_type,
          user_prompt, review_source_id, content_id, word_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
                params.baseDraftId,
                params.revisionIndex,
                params.revisionType,
                params.userPrompt ?? '',
                params.reviewSourceId ?? null,
                contentId,
                params.wordCount,
            )
            return Number(result.lastInsertRowid)
        })

        return tx()
    }

    /** 列出某草稿的所有修稿 */
    static listByDraft(baseDraftId: number): RevisionMeta[] {
        const db = getProjectDb()
        if (!db) return []

        const rows = db.prepare(`
      SELECT * FROM revisions
      WHERE base_draft_id = ?
      ORDER BY revision_index ASC
    `).all(baseDraftId) as Record<string, unknown>[]

        return rows.map(rowToMeta)
    }

    /** 获取某草稿的所有 pending 修稿 */
    static getPending(baseDraftId: number): RevisionMeta[] {
        const db = getProjectDb()
        if (!db) return []

        const rows = db.prepare(`
      SELECT * FROM revisions
      WHERE base_draft_id = ? AND status = 'pending'
      ORDER BY revision_index ASC
    `).all(baseDraftId) as Record<string, unknown>[]

        return rows.map(rowToMeta)
    }

    /** 获取修稿完整数据 */
    static getFull(id: number): RevisionFull | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(
            'SELECT * FROM revisions WHERE id = ?'
        ).get(id) as Record<string, unknown> | undefined

        if (!row) return null
        const meta = rowToMeta(row)
        const body = ContentRepository.getBody(meta.contentId)
        return { ...meta, content: body ?? '' }
    }

    /** 获取下一个修稿序号 */
    static getNextIndex(baseDraftId: number): number {
        const db = getProjectDb()
        if (!db) return 1

        const row = db.prepare(`
      SELECT MAX(revision_index) as maxIdx FROM revisions WHERE base_draft_id = ?
    `).get(baseDraftId) as { maxIdx: number | null }

        return (row.maxIdx ?? 0) + 1
    }

    /** 标记为已合并 */
    static markMerged(id: number, mergedToDraftId: number): void {
        const db = getProjectDb()
        if (!db) return

        db.prepare(`
      UPDATE revisions
      SET status = 'merged', merged_to_draft_id = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(mergedToDraftId, id)
    }

    /** 标记为已弃用 */
    static markDiscarded(id: number): void {
        const db = getProjectDb()
        if (!db) return

        db.prepare(`
      UPDATE revisions SET status = 'discarded', updated_at = datetime('now')
      WHERE id = ?
    `).run(id)
    }
}
