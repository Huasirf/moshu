/**
 * DraftRepository — 草稿 (drafts 表 + contents 联动)
 *
 * 草稿是创作栈的主线。status='finalized' 代表定稿。
 * 正文统一存储在 contents 表中，drafts 只持有 content_id 外键。
 */
import { getProjectDb } from '../database'
import { ContentRepository } from './content-repository'
import { isDeepStrictEqual } from 'node:util'
import { BlueprintRepository, type BlueprintData } from './blueprint-repository'
import { PipelineRepository } from './pipeline-repository'
import type { DraftWriterRecord } from '../../src/shared/author-core'
import type { ExperienceReceipt } from '../../src/shared/author-experience'

/** 草稿元数据（不含正文，适合列表查询） */
export interface DraftMeta {
    id: number
    chapterNumber: number
    version: number
    status: string
    source: string
    contentId: number
    wordCount: number
    createdAt: string
    updatedAt: string
    /** 草稿作者快照；旧草稿没有记录时为 undefined */
    writer?: DraftWriterRecord
}

/** 草稿完整数据（含正文） */
export interface DraftFull extends DraftMeta {
    content: string
}

export interface DraftCreateInput {
    chapterNumber: number
    version: number
    source: 'write' | 'rewrite'
    content: string
    wordCount: number
    writer?: DraftWriterRecord
    experienceRunId?: string
    /** Only create a candidate for this exact outline if the chapter is still unwritten. */
    unwrittenOutline?: BlueprintData
}

export interface CandidateDraftState {
    draftIds: number[]
    existing: DraftMeta | null
}

const WRITER_SNAPSHOT_ID_RE = /^[\w:.-]{1,160}$/

function normalizeExperience(value: unknown, snapshotId?: string): ExperienceReceipt | undefined {
    const record = value as Partial<ExperienceReceipt> | null
    const isId = (id: unknown): id is string => typeof id === 'string' && WRITER_SNAPSHOT_ID_RE.test(id)
    if (record?.protocolVersion !== 1 || !isId(record.runId) || !snapshotId || record.snapshotId !== snapshotId ||
        typeof record.outlineDigest !== 'string' || !/^[a-f0-9]{64}$/.test(record.outlineDigest) ||
        (record.status !== 'ready' && record.status !== 'empty' && record.status !== 'disabled') ||
        !Array.isArray(record.presented) || record.presented.length > 6 || !Array.isArray(record.adopted) || record.adopted.length > 6 ||
        !Array.isArray(record.prose) || !record.prose.length || record.prose.length > 24) return undefined
    const references = (items: ExperienceReceipt['presented']) => items.flatMap(item =>
        isId(item?.id) && Number.isSafeInteger(item.revision) && item.revision > 0 ? [{ id: item.id, revision: item.revision }] : [])
    const presented = references(record.presented)
    const adopted = references(record.adopted).filter(item => presented.some(p => item.id === p.id && item.revision === p.revision))
    const guidance = Array.isArray(record.guidance) ? references(record.guidance) : undefined
    const prose = record.prose.flatMap(item => {
        if (!item || !['prose', 'continuation', 'compression'].includes(item.stage) || !Array.isArray(item.sceneIds) ||
            item.sceneIds.length > 20 || !Array.isArray(item.viaChoice) || item.viaChoice.length > 6) return []
        const materials = Array.isArray(item.materials) ? item.materials.slice(0, 64).flatMap(material =>
            material && typeof material.type === 'string' && /^[a-z]{1,24}$/.test(material.type) &&
            typeof material.id === 'string' && material.id.trim() && material.id.length <= 160 &&
            typeof material.label === 'string' && material.label.trim() && material.label.length <= 160
                ? [{ type: material.type, id: material.id, label: material.label }] : []) : undefined
        const referenceIds = Array.isArray(item.referenceIds) ? item.referenceIds.slice(0, 3).filter(isId) : undefined
        const callGuidance = Array.isArray(item.guidance) ? references(item.guidance) : undefined
        return [{ stage: item.stage, sceneIds: item.sceneIds.filter(isId), viaChoice: item.viaChoice.filter(id => adopted.some(note => note.id === id)),
            ...(materials ? { materials } : {}), ...(referenceIds ? { referenceIds } : {}), ...(callGuidance ? { guidance: callGuidance } : {}) }]
    })
    if (!prose.length) return undefined
    return { protocolVersion: 1, runId: record.runId, snapshotId, status: record.status,
        outlineDigest: record.outlineDigest, presented, adopted, ...(guidance ? { guidance } : {}), prose }
}

/** 只保留 writer 的合法字段，避免把请求里的任意内容写进草稿或回传给渲染层 */
function normalizeWriterRecord(value: unknown): DraftWriterRecord | undefined {
    if (!value || typeof value !== 'object') return undefined
    const record = value as Record<string, unknown>
    if (record.mode !== 'standard' && record.mode !== 'persona') return undefined
    const writer: DraftWriterRecord = { mode: record.mode }
    if (typeof record.authorName === 'string' && record.authorName.trim() && record.authorName.length <= 200) {
        writer.authorName = record.authorName
    }
    if (typeof record.model === 'string' && record.model.trim() && record.model.length <= 200) {
        writer.model = record.model
    }
    if (typeof record.snapshotId === 'string' && WRITER_SNAPSHOT_ID_RE.test(record.snapshotId)) {
        writer.snapshotId = record.snapshotId
    }
    if (Array.isArray(record.referenceIds)) {
        writer.referenceIds = record.referenceIds.slice(0, 3).filter(id => typeof id === 'string' && WRITER_SNAPSHOT_ID_RE.test(id))
    }
    if (Array.isArray(record.bookMemoryVersions)) {
        writer.bookMemoryVersions = record.bookMemoryVersions.slice(0, 24).flatMap(memory =>
            typeof memory?.id === 'string' && WRITER_SNAPSHOT_ID_RE.test(memory.id) &&
            Number.isSafeInteger(memory.revision) && memory.revision > 0 ? [{ id: memory.id, revision: memory.revision }] : [])
    }
    if (writer.mode === 'persona') {
        if (typeof record.executionId === 'string' && /^[\w-]{1,80}$/.test(record.executionId)) writer.executionId = record.executionId
        const experience = normalizeExperience(record.experienceRun, writer.snapshotId)
        if (experience) writer.experienceRun = experience
    }
    return writer
}

function parseWriterJson(value: unknown): DraftWriterRecord | undefined {
    if (typeof value !== 'string' || !value) return undefined
    try {
        return normalizeWriterRecord(JSON.parse(value))
    } catch {
        return undefined
    }
}

function serializeWriter(writer: DraftWriterRecord | undefined): string | null {
    if (writer === undefined) return null
    const normalized = normalizeWriterRecord(writer)
    if (!normalized) throw new Error('[DraftRepository] writer 记录格式无效')
    return JSON.stringify(normalized)
}

/** DB 行 → DraftMeta */
function rowToMeta(row: Record<string, unknown>): DraftMeta {
    return {
        id: row.id as number,
        chapterNumber: row.chapter_number as number,
        version: row.version as number,
        status: row.status as string,
        source: row.source as string,
        contentId: row.content_id as number,
        wordCount: row.word_count as number,
        createdAt: row.created_at as string,
        updatedAt: row.updated_at as string,
        writer: parseWriterJson(row.writer_json),
    }
}

export class DraftRepository {
    /**
     * 创建草稿（先写 contents 再建 draft 记录）
     * 返回新建的 draft ID
     */
    static create(params: {
        chapterNumber: number
        version: number
        source: 'write' | 'rewrite'
        content: string
        wordCount: number
        writer?: DraftWriterRecord
    }): number {
        return DraftRepository.createWithVersion(params).id
    }

    /**
     * 创建草稿并返回实际写入的版本号。
     * allocateVersion=true 时，在同一个 IMMEDIATE 事务里读取当前最大版本，
     * 与请求版本取 max，避免并发写作时两个请求抢到同一个版本号。
     * writer 与正文、草稿行在同一事务内写入，任一失败整体回滚。
     */
    static createWithVersion(params: DraftCreateInput, options?: { allocateVersion?: boolean; markDrafted?: boolean }): { id: number; version: number } {
        const db = getProjectDb()
        if (!db) throw new Error('[DraftRepository] 数据库未连接')
        const writerJson = serializeWriter(params.writer)

        // 事务：先入内容池，再建元数据；版本号与 writer 都必须在同一同步区落库
        const tx = db.transaction(() => {
            if (params.unwrittenOutline !== undefined) {
                if (DraftRepository.candidateState(params.chapterNumber).existing) throw new Error('DRAFT_ALREADY_EXISTS')
                const current = BlueprintRepository.getByChapter(params.chapterNumber)
                if (!current || !isDeepStrictEqual(current, params.unwrittenOutline)) throw new Error('DRAFT_OUTLINE_CHANGED')
                if (!params.content.trim()) throw new Error('候选稿正文为空')
            }
            let version = params.version
            if (options?.allocateVersion) {
                const row = db.prepare(`
          SELECT MAX(version) as maxVer FROM drafts WHERE chapter_number = ?
        `).get(params.chapterNumber) as { maxVer: number | null }
                version = Math.max(params.version, (row.maxVer ?? 0) + 1)
            }
            const contentId = ContentRepository.create(params.content)
            const result = db.prepare(`
        INSERT INTO drafts (chapter_number, version, source, content_id, word_count, writer_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
                params.chapterNumber,
                version,
                params.source,
                contentId,
                params.wordCount,
                writerJson,
            )
            if (options?.markDrafted && (PipelineRepository.get(params.chapterNumber)?.stage ?? 'planned') === 'planned') {
                PipelineRepository.setStage(params.chapterNumber, 'drafted')
            }
            return { id: Number(result.lastInsertRowid), version }
        })

        return tx.immediate()
    }

    /** Imported or old rows may have an incorrect word count. Check the saved body itself. */
    static candidateState(chapterNumber: number): CandidateDraftState {
        const drafts = DraftRepository.listByChapter(chapterNumber).filter(d => d.status !== 'archived').reverse()
        const existing = drafts.find(d => d.status === 'finalized' || ContentRepository.getBody(d.contentId)?.trim()) ?? null
        return { existing, draftIds: drafts.map(d => d.id) }
    }

    /** 列出章节的所有草稿（不含正文，按版本升序） */
    static listByChapter(chapterNumber: number): DraftMeta[] {
        const db = getProjectDb()
        if (!db) return []

        const rows = db.prepare(`
      SELECT * FROM drafts WHERE chapter_number = ? ORDER BY version ASC
    `).all(chapterNumber) as Record<string, unknown>[]

        return rows.map(rowToMeta)
    }

    /**
     * 一次列出全部草稿（不含正文，按章节+版本升序）。
     * 供前端全量装载：按章逐次 IPC 是 N+1，百章项目一次刷新要打 100+ 次往返。
     */
    static listAll(): DraftMeta[] {
        const db = getProjectDb()
        if (!db) return []

        const rows = db.prepare(`
      SELECT * FROM drafts ORDER BY chapter_number ASC, version ASC
    `).all() as Record<string, unknown>[]

        return rows.map(rowToMeta)
    }

    /** 获取草稿元数据 */
    static getMeta(id: number): DraftMeta | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(
            'SELECT * FROM drafts WHERE id = ?'
        ).get(id) as Record<string, unknown> | undefined

        return row ? rowToMeta(row) : null
    }

    /** 获取草稿完整数据（含正文） */
    static getFull(id: number): DraftFull | null {
        const meta = DraftRepository.getMeta(id)
        if (!meta) return null

        const body = ContentRepository.getBody(meta.contentId)
        return { ...meta, content: body ?? '' }
    }

    /** 获取章节最新版本的草稿 */
    static getLatestByChapter(chapterNumber: number): DraftMeta | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(`
      SELECT * FROM drafts
      WHERE chapter_number = ?
      ORDER BY version DESC LIMIT 1
    `).get(chapterNumber) as Record<string, unknown> | undefined

        return row ? rowToMeta(row) : null
    }

    /** 获取章节已定稿的草稿 */
    static getFinalizedByChapter(chapterNumber: number): DraftMeta | null {
        const db = getProjectDb()
        if (!db) return null

        const row = db.prepare(`
      SELECT * FROM drafts
      WHERE chapter_number = ? AND status = 'finalized'
      ORDER BY version DESC LIMIT 1
    `).get(chapterNumber) as Record<string, unknown> | undefined

        return row ? rowToMeta(row) : null
    }

    /** 获取下一个可用版本号 */
    static getNextVersion(chapterNumber: number): number {
        const db = getProjectDb()
        if (!db) return 1

        const row = db.prepare(`
      SELECT MAX(version) as maxVer FROM drafts WHERE chapter_number = ?
    `).get(chapterNumber) as { maxVer: number | null }

        return (row.maxVer ?? 0) + 1
    }

    /** 获取最大的已定稿章节号，如果没有则返回 0 */
    static getMaxFinalizedChapter(): number {
        const db = getProjectDb()
        if (!db) return 0
        const row = db.prepare(`
            SELECT MAX(chapter_number) as maxChapter
            FROM drafts
            WHERE status = 'finalized'
        `).get() as { maxChapter: number | null }
        return row?.maxChapter ?? 0
    }

    /** 更新草稿状态 */
    static updateStatus(id: number, status: string, wordCount?: number): void {
        const db = getProjectDb()
        if (!db) return

        if (wordCount !== undefined) {
            db.prepare(`
        UPDATE drafts SET status = ?, word_count = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(status, wordCount, id)
        } else {
            db.prepare(`
        UPDATE drafts SET status = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(status, id)
        }
    }

    /**
     * 将指定草稿设为该章唯一正式定稿：
     * 同章其他 finalized 自动降级为 archived，避免出现多个「已定稿」。
     * 两步放在同一事务里，任一步失败整体回滚。
     */
    static finalizeExclusive(chapterNumber: number, draftId: number, wordCount: number): void {
        const db = getProjectDb()
        if (!db) return

        db.transaction(() => {
            db.prepare(`
        UPDATE drafts SET status = 'archived', updated_at = datetime('now')
        WHERE chapter_number = ? AND status = 'finalized' AND id != ?
      `).run(chapterNumber, draftId)

            db.prepare(`
        UPDATE drafts SET status = 'finalized', word_count = ?, updated_at = datetime('now')
        WHERE id = ? AND chapter_number = ?
      `).run(wordCount, draftId, chapterNumber)
        })()
    }

    /**
     * 取消本章定稿：已定稿的草稿退回 draft，正文与版本历史保留。
     * 同一章若有多条 finalized（历史脏数据），一并退回，避免残留。
     */
    static unfinalize(chapterNumber: number): number {
      const db = getProjectDb()
      if (!db) return 0

      const r = db.prepare(`
        UPDATE drafts SET status = 'draft', updated_at = datetime('now')
        WHERE chapter_number = ? AND status = 'finalized'
      `).run(chapterNumber)
      return r.changes
    }

    /** 更新草稿正文（同时更新 contents 表） */
    static updateContent(id: number, content: string, wordCount: number): void {
        const meta = DraftRepository.getMeta(id)
        if (!meta) return

        ContentRepository.updateBody(meta.contentId, content)

        const db = getProjectDb()
        if (!db) return

        db.prepare(`
      UPDATE drafts SET word_count = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(wordCount, id)
    }

    /** 删除草稿（级联删除 revisions/reviews，但 contents 需手动清理） */
    static delete(id: number): void {
        const db = getProjectDb()
        if (!db) return

        // 先获取 contentId 以便清理
        const meta = DraftRepository.getMeta(id)
        db.prepare('DELETE FROM drafts WHERE id = ?').run(id)

        // 清理孤立的 content 记录
        if (meta) {
            // 【DB 迁移备注】：如果 contents。id 仍被 revision 或 review 引用，
            // SQLite外键约束会阻止删除（抛出异常）。捕获并吞掉异常是预期的，
            // 这会导致少量不再被草稿引用的内容记录残留，但长期风险极低。
            try { ContentRepository.delete(meta.contentId) } catch { /* 被外键保护 */ }
        }
    }
}
