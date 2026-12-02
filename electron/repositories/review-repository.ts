/**
 * ReviewRepository — 审稿 (reviews 表 + contents 联动)
 *
 * 审稿是对某版草稿的评审反馈报告。
 */
import { getProjectDb } from '../database'
import { createHash } from 'node:crypto'
import { ContentRepository } from './content-repository'
import { requireProjectDatabase } from './rehearsal-repository'
import { DraftRepository } from './draft-repository'
import { ReviewFindingRepository, type ReviewFindingInput } from './review-finding-repository'
import { PipelineRepository } from './pipeline-repository'
import { CHAPTER_STAGES } from '../../src/shared/chapter-stage'
import { RULE_REVIEW_STAGE, LLM_REVIEW_STAGE, RULE_COMPLIANCE_STAGE } from '../../src/services/review/finding-mapper'
import { normalizeReviewResult } from '../../src/services/workflows/review-result'

export interface ReviewCommitInput {
    projectPath: string
    baseDraftId: number
    chapterNumber: number
    version: number
    expectedBody: string
    reviewIndex: number
    content: string
    findings: ReviewFindingInput[]
}

/** 审稿元数据 */
export interface ReviewMeta {
    id: number
    baseDraftId: number
    reviewIndex: number
    contentId: number
    createdAt: string
}

/** 审稿完整数据（含报告正文） */
export interface ReviewFull extends ReviewMeta {
    content: string
    matchesSavedDraft?: boolean
}

function draftDigest(text: string) {
    return createHash('sha256').update(text).digest('hex')
}

function fullReport(meta: ReviewMeta): ReviewFull {
    const content = ContentRepository.getBody(meta.contentId) ?? ''
    const full: ReviewFull = { ...meta, content }
    // Legacy reports predate source hashes and can include plain text.
    try {
        const hash = JSON.parse(content)?.sourceDraftHash
        if (typeof hash === 'string') {
            const draft = DraftRepository.getFull(meta.baseDraftId)
            full.matchesSavedDraft = !!draft && draftDigest(draft.content) === hash
        }
    } catch { /* keep legacy reports readable */ }
    return full
}

function rowToMeta(row: Record<string, unknown>): ReviewMeta {
    return {
        id: row.id as number,
        baseDraftId: row.base_draft_id as number,
        reviewIndex: row.review_index as number,
        contentId: row.content_id as number,
        createdAt: row.created_at as string,
    }
}

export class ReviewRepository {
    /** Verify and commit one completed review, its findings and its stage together. */
    static commit(input: ReviewCommitInput): number {
        const db = requireProjectDatabase(input.projectPath)
        return db.transaction(() => {
            const draft = DraftRepository.getFull(input.baseDraftId)
            if (!draft || draft.chapterNumber !== input.chapterNumber || draft.version !== input.version ||
                draft.content !== input.expectedBody) throw new Error('稿件已变更，请重新审稿')
            if (ReviewRepository.getNextIndex(draft.id) !== input.reviewIndex) throw new Error('本稿已有更新的审稿报告')
            const stages = [RULE_REVIEW_STAGE, LLM_REVIEW_STAGE, RULE_COMPLIANCE_STAGE]
            if (!input.findings.every(f => f.draftId === String(draft.id) &&
                f.chapterNumber === draft.chapterNumber && stages.includes(f.stage))) throw new Error('审稿意见的来源与本稿不符')
            const report = JSON.parse(input.content)
            if (!normalizeReviewResult(report)) throw new Error('审稿报告缺少有效的检查结果')
            const id = ReviewRepository.create({ ...input, content: JSON.stringify({ ...report, sourceDraftHash: draftDigest(draft.content) }) })
            db.prepare('DELETE FROM review_findings WHERE chapter_number = ? AND draft_id = ? AND stage IN (?, ?, ?)')
                .run(draft.chapterNumber, String(draft.id), ...stages)
            ReviewFindingRepository.addMany(input.findings)
            const latest = DraftRepository.listByChapter(draft.chapterNumber).reverse().find(row => row.status !== 'archived')
            if (latest?.id === draft.id) {
                const stage = PipelineRepository.get(draft.chapterNumber)?.stage ?? 'planned'
                for (const next of CHAPTER_STAGES.slice(CHAPTER_STAGES.indexOf(stage) + 1, CHAPTER_STAGES.indexOf('reviewed') + 1)) {
                    PipelineRepository.setStage(draft.chapterNumber, next)
                }
            }
            return id
        })()
    }

    /** 创建审稿（事务：先入内容池再建元数据） */
    static create(params: {
        baseDraftId: number
        reviewIndex: number
        content: string
    }): number {
        const db = getProjectDb()
        if (!db) throw new Error('[ReviewRepository] 数据库未连接')

        const tx = db.transaction(() => {
            const contentId = ContentRepository.create(params.content)
            const result = db.prepare(`
        INSERT INTO reviews (base_draft_id, review_index, content_id)
        VALUES (?, ?, ?)
      `).run(params.baseDraftId, params.reviewIndex, contentId)
            return Number(result.lastInsertRowid)
        })

        return tx()
    }

    /** 列出某草稿的所有审稿 */
    static listByDraft(baseDraftId: number): ReviewMeta[] {
        const db = getProjectDb()
        if (!db) return []

        const rows = db.prepare(`
      SELECT * FROM reviews
      WHERE base_draft_id = ?
      ORDER BY review_index ASC
    `).all(baseDraftId) as Record<string, unknown>[]

        return rows.map(rowToMeta)
    }

    /** 获取某草稿的最新审稿 */
    static getLatestByDraft(baseDraftId: number): ReviewFull | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(`
      SELECT * FROM reviews
      WHERE base_draft_id = ?
      ORDER BY review_index DESC LIMIT 1
    `).get(baseDraftId) as Record<string, unknown> | undefined

        if (!row) return null
        const meta = rowToMeta(row)
        return fullReport(meta)
    }

    /** 获取审稿完整数据 */
    static getFull(id: number): ReviewFull | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(
            'SELECT * FROM reviews WHERE id = ?'
        ).get(id) as Record<string, unknown> | undefined

        if (!row) return null
        const meta = rowToMeta(row)
        return fullReport(meta)
    }

    /** 获取下一个审稿序号 */
    static getNextIndex(baseDraftId: number): number {
        const db = getProjectDb()
        if (!db) return 1

        const row = db.prepare(`
      SELECT MAX(review_index) as maxIdx FROM reviews WHERE base_draft_id = ?
    `).get(baseDraftId) as { maxIdx: number | null }

        return (row.maxIdx ?? 0) + 1
    }
}
