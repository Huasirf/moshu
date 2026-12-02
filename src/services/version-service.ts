/**
 * version-service — 版本历史数据访问服务
 *
 * 封装 VersionHistory 中的所有 IPC 调用，
 * 避免组件直接与 IPC 通信。
 */

import { ipc } from './ipc-client'
import i18n from '../i18n'
import { countDraftWords } from './text-integrity'
import type { DraftWriterRecord } from '../shared/author-core'

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'dialogs', ...opts })

/** 章节元数据（从数据库返回） */
export interface ChapterRecord {
  chapter_id: string
  file_path: string
  file_name: string
  updated_at: string
  chapter_number: number
  status: string
}

/** 版本记录 */
export interface VersionRecord {
  id: number
  version: number
  type: string
  status: string
  source: string
  word_count: number
  created_at: string
  writer?: DraftWriterRecord
}

/** 获取现有蓝图的章节元数据。 */
export async function getChapters(projectPath?: string): Promise<ChapterRecord[]> {
  const blueprints = await ipc.invoke('db:blueprint-get-all', projectPath)
  return blueprints.map(bp => ({
    chapter_id: String(bp.chapterNumber),
    file_path: '',
    file_name: bp.title || t('versionService.chapterFallback', { number: bp.chapterNumber }),
    updated_at: '',
    chapter_number: bp.chapterNumber,
    status: 'draft',
  }))
}

export async function getVersionChapterPreview(projectPath: string, chapterNumber?: number) {
  const [blueprints, drafts] = await Promise.all([
    ipc.invoke('db:blueprint-get-all', projectPath),
    ipc.invoke('db:draft-list-all'),
  ])
  const titleByNumber = new Map(blueprints.map(blueprint => [blueprint.chapterNumber, blueprint.title]))
  const writtenNumbers = new Set(drafts.filter(draft => draft.status !== 'archived').map(draft => draft.chapterNumber))
  const describe = (number: number) => ({ number, title: titleByNumber.get(number) || '' })
  return {
    recent: [...writtenNumbers].sort((a, b) => b - a).slice(0, 3).map(describe),
    selected: chapterNumber === undefined ? null : describe(chapterNumber),
  }
}

/** 获取章节的版本列表 (草稿列表) */
export async function getChapterVersions(chapterId: string | number): Promise<VersionRecord[]> {
  const chapterNumber = Number(chapterId)
  if (!Number.isSafeInteger(chapterNumber) || chapterNumber < 1) return []
  const drafts = await ipc.invoke('db:draft-list', chapterNumber)
  return drafts.sort((a, b) => b.version - a.version).map(draft => ({
    id: draft.id,
    version: draft.version,
    type: draft.status === 'finalized' ? 'final' : (draft.status === 'revised' ? 'refined' : 'draft'),
    status: draft.status,
    source: draft.source,
    word_count: draft.wordCount,
    created_at: draft.createdAt,
    writer: draft.writer,
  }))
}

export function getCurrentVersion(versions: readonly VersionRecord[]): VersionRecord | undefined {
  return versions.find(version => version.status === 'finalized') ?? versions.find(version => version.status !== 'archived')
}

/** 获取版本内容 */
export async function getVersionContent(versionId: number, projectPath?: string, chapterNumber?: number): Promise<string | null> {
  const draft = await ipc.invoke('db:draft-get-full', versionId, projectPath)
  if (!draft || (chapterNumber !== undefined && draft.chapterNumber !== chapterNumber)) return null
  return draft.content
}

/**
 * 获取章节最新草稿正文；没有草稿或正文为空时返回空字符串。
 * （此前返回「章节尚无内容」之类的提示文案，会被当成正文拿去对比、甚至合并入库）
 */
export async function getChapterLatestContent(chapterNumber: number): Promise<string> {
  const draft = (await ipc.invoke('db:draft-get-latest', chapterNumber)) as { id?: number } | null
  if (!draft || draft.id === undefined) return ''
  const full = (await ipc.invoke('db:draft-get-full', draft.id)) as { content?: string } | null
  return full?.content ?? ''
}

/** 章节尚无可对比内容时的提示文案 */
export function noChapterContentMessage(): string {
  return t('versionService.noContent')
}

/** 以给定正文为该章创建一个新草稿版本（不覆盖任何已有版本） */
export async function createVersionFromContent(
  chapterNumber: number,
  content: string,
  projectPath?: string,
): Promise<{ success: boolean; id?: number; version?: number; error?: string }> {
  // 带项目路径时由主进程在创建事务中分配版本号。
  const version = projectPath === undefined ? await ipc.invoke('db:draft-next-version', chapterNumber) : 1
  const res = await ipc.invoke('db:draft-create', {
    chapterNumber,
    version,
    source: 'rewrite',
    content,
    wordCount: countDraftWords(content),
  }, projectPath)
  return res.success ? { success: true, id: res.id, version: res.version ?? version } : { success: false, error: res.error }
}

/** 回退到某个历史版本，创建新草稿 */
export async function revertToVersion(chapterNumber: number, content: string): Promise<boolean> {
  const res = await createVersionFromContent(chapterNumber, content)
  return res.success
}
