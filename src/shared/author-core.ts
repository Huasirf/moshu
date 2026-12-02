import { EXPERIENCE_CAPABILITY, type ExperienceProjection, type ExperienceProseReceipt, type ExperienceReceipt } from './author-experience'

export const DEFAULT_AUTHOR_ENDPOINT = 'http://127.0.0.1:43117'
export const AUTHOR_MODEL_ROLES = 'write.model-roles'

export interface AuthorWritingExecution {
  id: string
  dailyModel: string
  proseModel: string
}

export type AuthorWritingStage = 'materials' | 'prose' | 'continuation' | 'compression' | 'revision'

export interface AuthorWritingReceipt {
  id: string
  executionId: string
  snapshotId: string
  stage: AuthorWritingStage
  chapterNumber?: number
  provider: string
  model: string
  status: 'running' | 'returned' | 'failed' | 'cancelled' | 'interrupted'
  startedAt: number
  finishedAt?: number
  error?: string
  tokens?: number
  referenceCount: number
  memoryCount: number
}

export function authorEndpoint(input: string): string {
  const url = new URL(input)
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
    url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('作者服务地址应为本机 HTTP 地址，例如 ' + DEFAULT_AUTHOR_ENDPOINT)
  }
  return url.origin
}

export interface DraftWriterRecord {
  mode: 'standard' | 'persona'
  authorName?: string
  model?: string
  snapshotId?: string
  referenceIds?: string[]
  bookMemoryVersions?: Array<{ id: string; revision: number }>
  experienceRun?: ExperienceReceipt
  executionId?: string
}

export interface AuthorCoreSnapshot {
  protocolVersion: 1
  capabilities: string[]
  snapshotId: string
  authorName: string
  model: string
}

export interface AuthorCoreConfig {
  mode: 'standard' | 'persona'
  endpoint: string
  runtime?: 'internal'
  growth?: 'follow' | 'fixed'
  snapshot?: AuthorCoreSnapshot
}

export function readAuthorConfig(input: unknown): AuthorCoreConfig {
  const config = input as Partial<AuthorCoreConfig> | null
  if (config?.mode !== 'standard' && config?.mode !== 'persona') throw new Error('无效的写手配置。')
  const endpoint = authorEndpoint(config.endpoint || DEFAULT_AUTHOR_ENDPOINT)
  return config.mode === 'persona'
    ? { mode: 'persona', endpoint, ...(config.runtime === 'internal' ? {
      runtime: 'internal', ...(config.growth === 'follow' ? { growth: 'follow' as const } : {}),
    } : {}), snapshot: readAuthorSnapshot(config.snapshot) }
    : { mode: 'standard', endpoint }
}

export interface AuthorDraftRequest {
  protocolVersion: 1
  snapshotId: string
  system: string
  prompt: string
  maxTokens?: number
  referenceIds?: string[]
  experience?: ExperienceProjection
  executionId?: string
  chapterNumber?: number
  stage?: Exclude<AuthorWritingStage, 'materials'>
}

export interface AuthorDraftResponse {
  snapshotId: string
  text: string
  model: string
  referenceIds?: string[]
  bookMemoryVersions?: Array<{ id: string; revision: number }>
  sent?: ExperienceProseReceipt
  executionId?: string
}

export function readAuthorSnapshot(value: unknown): AuthorCoreSnapshot {
  const info = value as Partial<AuthorCoreSnapshot> | null
  if (info?.protocolVersion !== 1 || !Array.isArray(info.capabilities) || !info.capabilities.includes('write.prose') ||
    typeof info.snapshotId !== 'string' || !/^[\w:.-]{1,160}$/.test(info.snapshotId) ||
    typeof info.authorName !== 'string' || !info.authorName.trim() || info.authorName.length > 200 ||
    typeof info.model !== 'string' || !info.model.trim() || info.model.length > 200) {
    throw new Error('作者服务未提供兼容的 write.prose 能力或有效的作者快照。')
  }
  return { protocolVersion: 1, capabilities: ['write.prose', ...[EXPERIENCE_CAPABILITY, AUTHOR_MODEL_ROLES].filter(capability => info.capabilities!.includes(capability))],
    snapshotId: info.snapshotId, authorName: info.authorName, model: info.model }
}
