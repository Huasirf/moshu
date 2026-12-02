import { AUTHOR_MODEL_ROLES, readAuthorSnapshot, type AuthorCoreConfig, type AuthorCoreSnapshot, type AuthorDraftRequest, type AuthorDraftResponse, type AuthorWritingExecution } from '../shared/author-core'
import { EXPERIENCE_CAPABILITY, type ExperiencePlanInput, type ExperienceProjection } from '../shared/author-experience'
import { useProjectStore } from '../stores/project-store'
import type { WorkflowContext } from '../stores/workflow-store'
import { ipc } from './ipc-client'
import { throwIfCancelled, WorkflowCancelledError } from './workflows/workflow-errors'

export class AuthorCoreError extends Error {
  constructor(reason: unknown) {
    super('人格写手本次写稿已停止。可以重新连接，或在本书配置中选择标准写手后重新生成。' +
      (reason instanceof Error ? reason.message : String(reason)))
    this.name = 'AuthorCoreError'
  }
}

export interface ActiveAuthor {
  projectPath: string
  endpoint: string
  runtime?: 'internal'
  snapshot: AuthorCoreSnapshot
  execution?: AuthorWritingExecution
}

export const authorProseModel = (author: ActiveAuthor) => author.execution?.proseModel ?? author.snapshot.model

export function openConfiguredProse(config: AuthorCoreConfig | undefined, path: string) {
  return config?.runtime === 'internal' && config.snapshot?.capabilities.includes(AUTHOR_MODEL_ROLES)
    ? openBookAuthor(config, path) : Promise.resolve(null)
}

export function authorWriter(author: ActiveAuthor) {
  return { mode: 'persona' as const, authorName: author.snapshot.authorName, model: authorProseModel(author),
    snapshotId: author.snapshot.snapshotId, ...(author.execution ? { executionId: author.execution.id } : {}) }
}

export async function openBookAuthor(config: AuthorCoreConfig | undefined, projectPath: string): Promise<ActiveAuthor | null> {
  if (config?.mode !== 'persona') return null
  try {
    const pinned = readAuthorSnapshot(config.snapshot)
    const live = readAuthorSnapshot(config.runtime === 'internal'
      ? config.growth === 'follow'
        ? await ipc.invoke('author-core:snapshot-get', pinned.snapshotId, true)
        : await ipc.invoke('author-core:snapshot-get', pinned.snapshotId)
      : await ipc.invoke('author-core:inspect', config.endpoint))
    if (config.growth !== 'follow' && pinned.snapshotId !== live.snapshotId ||
      pinned.authorName !== live.authorName || pinned.model !== live.model) {
      throw new Error('快照已改变，请重新选择作者版本。')
    }
    if (useProjectStore.getState().currentProject?.path !== projectPath) throw new Error('项目已切换。')
    const split = config.runtime === 'internal' && live.capabilities.includes(AUTHOR_MODEL_ROLES)
    const execution = split ? await ipc.invoke('author-core:execution-open', projectPath, live.snapshotId) : undefined
    if (split && (!execution?.id || !execution.proseModel || !execution.dailyModel)) throw new Error('正文模型配置不可用。')
    if (useProjectStore.getState().currentProject?.path !== projectPath) throw new Error('项目已切换。')
    return { projectPath, endpoint: config.endpoint, runtime: config.runtime, snapshot: live, ...(execution ? { execution } : {}) }
  } catch (error) {
    throw new AuthorCoreError(error)
  }
}

async function runAuthorRequest<T>(author: ActiveAuthor, context: WorkflowContext | undefined, invoke: (id: string) => Promise<T>): Promise<T> {
  throwIfCancelled(context)
  const sameBook = () => useProjectStore.getState().currentProject?.path === author.projectPath
  if (!sameBook()) throw new AuthorCoreError('项目已切换。')
  const id = crypto.randomUUID()
  let cancelled = false
  const timer = setInterval(() => {
    if (!cancelled && (context?.cancelled || !sameBook())) {
      cancelled = true
      void ipc.invoke('author-core:cancel', id).catch(() => {})
    }
  }, 160)
  try {
    const result = await invoke(id)
    if (context?.cancelled) throw new WorkflowCancelledError()
    if (cancelled || !sameBook()) throw new Error('项目已切换。')
    return result
  } catch (error) {
    throwIfCancelled(context)
    throw new AuthorCoreError(error)
  } finally {
    clearInterval(timer)
  }
}

export function supportsExperience(author: ActiveAuthor | null): author is ActiveAuthor {
  return author?.runtime === 'internal' && author.snapshot.capabilities.includes(EXPERIENCE_CAPABILITY)
}

export async function preparePersonaExperience(author: ActiveAuthor, input: Omit<ExperiencePlanInput, 'snapshotId'>, context?: WorkflowContext) {
  if (!supportsExperience(author)) throw new AuthorCoreError('当前作者版本不支持阅历构思。')
  const result = await runAuthorRequest(author, context, id => ipc.invoke('author-core:experience-plan', author.projectPath, id, {
    ...input, snapshotId: author.snapshot.snapshotId,
    ...(author.execution ? { executionId: author.execution.id } : {}),
  }))
  if (!result || typeof result.runId !== 'string' || !result.runId || !Array.isArray(result.choices) || !Array.isArray(result.presented) ||
    !['ready', 'empty', 'disabled'].includes(result.status)) {
    throw new AuthorCoreError('作者服务返回的构思无效。')
  }
  return result
}

export async function writePersonaProse(author: ActiveAuthor, prompt: string, system: string, maxTokens?: number, context?: WorkflowContext,
  references?: { ids?: string[]; record: (result: AuthorDraftResponse) => void }, experience?: ExperienceProjection,
  step?: Pick<AuthorDraftRequest, 'chapterNumber' | 'stage'>) {
  const request: AuthorDraftRequest = {
    protocolVersion: 1, snapshotId: author.snapshot.snapshotId, prompt, system, maxTokens,
    ...(author.runtime === 'internal' && references?.ids?.length ? { referenceIds: references.ids } : {}),
    ...(supportsExperience(author) && experience ? { experience } : {}),
    ...(author.execution ? { executionId: author.execution.id, ...step } : {}),
  }
  const result = await runAuthorRequest(author, context, id => author.runtime === 'internal'
    ? ipc.invoke('author-core:write-internal', author.projectPath, id, request)
    : ipc.invoke('author-core:write', author.projectPath, author.endpoint, id, request))
  if (result?.snapshotId !== author.snapshot.snapshotId || result.model !== authorProseModel(author) ||
    result.executionId !== author.execution?.id || !result.text?.trim()) {
    throw new AuthorCoreError('返回正文与已选作者版本不符。')
  }
  references?.record(result)
  return result.text
}
