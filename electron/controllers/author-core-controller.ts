import { BrowserWindow, dialog, ipcMain } from 'electron'
import { rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { requireProjectDatabase } from '../repositories/rehearsal-repository'
import { authorEndpoint, readAuthorSnapshot, type AuthorDraftRequest, type AuthorDraftResponse } from '../../src/shared/author-core'
import type { AuthorJobRequest, AuthorMemoryDraft, AuthorMemoryHistoryRequest, AuthorMemoryMutation, AuthorMemoryRestoreRequest, AuthorReferenceDraft, AuthorStyleTrialReviewRequest } from '../../src/shared/author-studio'
import { authorStudio } from '../services/author-studio-service'
import { registerAuthorRoomIpc } from './author-room-ipc'
import { registerTransferHandlers } from './author-transfer-controller'
import { registerLegacyImportHandlers } from './author-legacy-import-controller'
import { registerAuthorMediaConnectorHandlers } from './author-media-connector-controller'
import type { AuthorAppointmentInput, AuthorAppointmentKey, AuthorWakeSettings } from '../../src/shared/author-life'
import type { AuthorDiaryQuery, AuthorDiarySettings, AuthorDiaryWriteInput, AuthorLifeReplyInput, AuthorVisitQuery, AuthorWakeInput } from '../../src/shared/author-life'
import type { AuthorInboxReminderChange, AuthorProposalApprove, AuthorProposalStart } from '../../src/shared/author-conversation'
import type { AuthorShelfNoteInput, AuthorShelfQuery, AuthorShelfStatusInput, AuthorShelfWorkInput } from '../../src/shared/author-shelf'
import type { AuthorLessonFeedbackInput, AuthorMemoryBatchRequest } from '../../src/shared/author-studio'
import type { AuthorGrowthProfile } from '../../src/shared/author-growth'
import { ProjectCoreRepository } from '../repositories/project-core-repository'
import type { AuthorRuntimePatch } from '../../src/shared/author-runtime'
import type { AuthorActivityQuery, AuthorAutonomyPatch, ResearchScheduleDraft } from '../../src/shared/author-research'
import { authorBilibiliAccountFor } from '../services/author-bilibili-account'
import type { BilibiliSubtitleInput } from '../services/author-bilibili-subtitles'
import { prepareStyleTextSource } from '../services/style-learning-source'
import type { StyleLearningCommit, StyleLearningInput } from '../../src/shared/style-learning'
import type { ExperienceFeedback, ExperiencePlanInput, ReadingEnroll, ReadingMutation, ReadingPlanKind, ReadingPlanMutation, ReadingPreview, ReadingStep, SourceUse } from '../../src/shared/author-experience'

async function readResponse(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    if (response.status === 409) throw new Error('作者快照已改变，请在本书配置中重新连接并选用。')
    throw new Error('作者服务返回 HTTP ' + response.status)
  }
  const chunks: Uint8Array[] = []
  let bytes = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel()
        throw new Error('作者服务返回的数据超过大小限制。')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function inspectAuthor(endpoint: string) {
  const res = await fetch(authorEndpoint(endpoint) + '/v1/capabilities', {
    redirect: 'error', signal: AbortSignal.timeout(6000),
  })
  return readAuthorSnapshot(await readResponse(res, 16_384))
}

export async function writeWithAuthor(endpoint: string, draft: AuthorDraftRequest, signal: AbortSignal): Promise<AuthorDraftResponse> {
  if (draft?.protocolVersion !== 1 || typeof draft.snapshotId !== 'string' || typeof draft.prompt !== 'string' ||
    !draft.prompt.trim() || typeof draft.system !== 'string' || draft.prompt.length + draft.system.length > 500_000 ||
    (draft.maxTokens !== undefined && (!Number.isSafeInteger(draft.maxTokens) || draft.maxTokens <= 0))) {
    throw new Error('无效的作者写稿请求。')
  }
  const res = await fetch(authorEndpoint(endpoint) + '/v1/draft', {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(draft), signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
  })
  const data = await readResponse(res, 2_000_000) as Partial<AuthorDraftResponse> | null
  if (data?.snapshotId !== draft.snapshotId || typeof data.text !== 'string' || !data.text.trim() ||
    typeof data.model !== 'string' || !data.model.trim()) throw new Error('作者服务返回了无效正文或错误的快照。')
  return { snapshotId: data.snapshotId, text: data.text, model: data.model }
}

export function registerAuthorCoreController() {
  registerAuthorRoomIpc(() => authorStudio.rooms())
  registerAuthorMediaConnectorHandlers()
  registerTransferHandlers(() => authorStudio.transfers())
  registerLegacyImportHandlers(() => authorStudio.legacyImport())
  ipcMain.handle('author-core:main-thread-event', (_event, id: string) => authorStudio.conversation().get(id, Date.now(), true))
  ipcMain.handle('author-core:inbox-reminder', (_event, input: AuthorInboxReminderChange) => authorStudio.changeInboxReminder(input))
  ipcMain.handle('author-core:proposal-start', (_event, input: AuthorProposalStart) => authorStudio.conversationProposals().startProposal(input))
  ipcMain.handle('author-core:proposal-approve', (_event, input: AuthorProposalApprove) => authorStudio.conversationProposals().approveProposal(input))
  ipcMain.handle('author-core:wake-prefs-get', () => authorStudio.life().wakeSettings())
  ipcMain.handle('author-core:wake-prefs-update', (_event, input: AuthorWakeSettings) => authorStudio.life().updateWakeSettings(input))
  ipcMain.handle('author-core:appointment-page', () => authorStudio.life().appointments())
  ipcMain.handle('author-core:appointment-save', (_event, input: AuthorAppointmentInput) => authorStudio.life().saveAppointment(input))
  ipcMain.handle('author-core:appointment-cancel', (_event, input: AuthorAppointmentKey) => authorStudio.life().cancelAppointment(input))
  ipcMain.handle('author-core:main-thread-reply', (_event, input: AuthorLifeReplyInput) => authorStudio.conversation().reply(input))
  ipcMain.handle('author-core:wake', (_event, input: AuthorWakeInput) => authorStudio.life().wake(input))
  ipcMain.handle('author-core:visit-page', (_event, input?: AuthorVisitQuery) => authorStudio.research().visitsPage(input))
  ipcMain.handle('author-core:diary-page', (_event, input?: AuthorDiaryQuery) => authorStudio.life().diary(input))
  ipcMain.handle('author-core:diary-settings', (_event, input: AuthorDiarySettings) => authorStudio.life().updateDiary(input))
  ipcMain.handle('author-core:diary-write', (_event, input?: AuthorDiaryWriteInput) => authorStudio.life().writeDiary(input))
  ipcMain.handle('author-core:shelf-page', (_event, query: AuthorShelfQuery) => authorStudio.shelf().page(query))
  ipcMain.handle('author-core:shelf-history', (_event, id: string, before?: number) => authorStudio.shelf().history(id, before))
  ipcMain.handle('author-core:shelf-note', (_event, input: AuthorShelfNoteInput) => authorStudio.shelf().saveNote(input))
  ipcMain.handle('author-core:shelf-save-work', (_event, input: AuthorShelfWorkInput) => authorStudio.saveShelfWork(input))
  ipcMain.handle('author-core:shelf-status', (_event, input: AuthorShelfStatusInput) => authorStudio.shelf().changeStatus(input))
  const requests = new Map<string, AbortController>()
  const pickTxt = async (sender: Electron.WebContents) => {
    const window = BrowserWindow.fromWebContents(sender)
    if (!window) return undefined
    const selected = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'TXT', extensions: ['txt'] }] })
    return selected.canceled || sender.isDestroyed() ? undefined : selected.filePaths[0]
  }
  const confirmReenrollment = async (sender: Electron.WebContents, preview: ReadingPreview) => {
    if (sender.isDestroyed()) return false
    if (!preview.previouslyRemoved) return true
    const window = BrowserWindow.fromWebContents(sender)
    if (!window) return false
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      message: '重新加入以前移除的 TXT？',
      detail: `《${preview.title}》会从头建立阅读记录，已删除的进度和笔记不会恢复。`,
      buttons: ['取消', '重新加入'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    return response === 1 && !sender.isDestroyed()
  }
  ipcMain.handle('author-core:reading-pick', async event => {
    const path = await pickTxt(event.sender)
    return path ? authorStudio.reading().preview(path, event.sender.id) : null
  })
  ipcMain.handle('author-core:reading-enroll', (event, input: ReadingEnroll) => authorStudio.reading().enroll(input, event.sender.id))
  const studyFull = async (sender: Electron.WebContents, sourceId: string) => {
    if (sender.isDestroyed()) throw new Error('AUTHOR_READING_WINDOW_CLOSED')
    const reader = authorStudio.reading()
    const controller = new AbortController()
    const stop = () => controller.abort()
    sender.once('destroyed', stop)
    try { return await authorStudio.writing(() => reader.studyToCompletion(sourceId, controller.signal)) }
    finally { sender.removeListener('destroyed', stop) }
  }
  ipcMain.handle('author-core:reading-study-resume', (event, input: ReadingMutation) => {
    authorStudio.reading().repository.current(input)
    return studyFull(event.sender, input.sourceId)
  })
  ipcMain.handle('author-core:reading-study-full', async (event, usage: SourceUse) => {
    if (!['private', 'trial', 'writing'].includes(usage)) throw new Error('AUTHOR_READING_INVALID_USAGE')
    const path = await pickTxt(event.sender)
    if (!path) return null
    const preview = await authorStudio.reading().preview(path, event.sender.id)
    if (!await confirmReenrollment(event.sender, preview)) return null
    const first = preview.chapters[0]
    const last = preview.chapters.at(-1)
    if (!first || !last) throw new Error('AUTHOR_READING_EMPTY_SOURCE')
    const sourceId = authorStudio.reading().enroll({
      token: preview.token, startOrdinal: first.startOrdinal, endOrdinal: last.endOrdinal, usage, extend: true,
      reenrollRemoved: preview.previouslyRemoved,
    }, event.sender.id)
    return studyFull(event.sender, sourceId)
  })
  ipcMain.handle('author-core:reading-study-plan', async (event, kind: ReadingPlanKind, usage: SourceUse) => {
    if (!['trial12', 'full'].includes(kind) || !['private', 'trial', 'writing'].includes(usage)) {
      throw new Error('AUTHOR_READING_INVALID_PLAN')
    }
    const path = await pickTxt(event.sender)
    if (!path) return null
    const preview = await authorStudio.reading().preview(path, event.sender.id)
    if (!await confirmReenrollment(event.sender, preview)) return null
    const first = preview.chapters[0]
    const last = preview.chapters.at(-1)
    if (!first || !last) throw new Error('AUTHOR_READING_EMPTY_SOURCE')
    const sourceId = authorStudio.reading().enroll({ token: preview.token, startOrdinal: first.startOrdinal,
      endOrdinal: last.endOrdinal, usage, extend: true, reenrollRemoved: preview.previouslyRemoved }, event.sender.id)
    const plan = authorStudio.reading().createPlan({ sourceId, kind })
    const controller = new AbortController()
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    try { return await authorStudio.writing(() => authorStudio.reading().studyPlan(plan.id, controller.signal)) }
    finally { event.sender.removeListener('destroyed', stop) }
  })
  ipcMain.handle('author-core:reading-plan-list', (_event, sourceId?: string) => authorStudio.reading().listPlans(sourceId))
  ipcMain.handle('author-core:reading-plan-create', (_event, input) => authorStudio.reading().createPlan(input))
  ipcMain.handle('author-core:reading-plan-run', async (event, input: ReadingPlanMutation) => {
    const controller = new AbortController()
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    try { return await authorStudio.writing(() => authorStudio.reading().studyPlan(input, controller.signal)) }
    finally { event.sender.removeListener('destroyed', stop) }
  })
  ipcMain.handle('author-core:reading-plan-pause', (_event, input: ReadingPlanMutation) => authorStudio.reading().pausePlan(input))
  ipcMain.handle('author-core:reading-list', () => authorStudio.reading().list())
  ipcMain.handle('author-core:reading-notes', (_event, id: string) => authorStudio.reading().repository.notes(id))
  ipcMain.handle('author-core:reading-step', async (event, input: ReadingStep) => {
    const controller = new AbortController()
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    try { await authorStudio.reading().step(input, controller.signal) }
    finally { event.sender.removeListener('destroyed', stop) }
  })
  ipcMain.handle('author-core:learning-list', (_event, input) => authorStudio.learning().list(input))
  ipcMain.handle('author-core:directive-list', () => authorStudio.directives().list())
  ipcMain.handle('author-core:directive-change', (_event, input) => authorStudio.changeDirective(input))
  ipcMain.handle('author-core:main-thread-page', (_event, input) => authorStudio.conversationPage(input))
  ipcMain.handle('author-core:main-thread-id', () => authorStudio.getMainThreadId())
  ipcMain.handle('author-core:main-thread-read', (_event, id: string) => authorStudio.markConversationRead(id))
  ipcMain.handle('author-core:request-decide', (_event, input) => authorStudio.decideResourceRequest(input))
  ipcMain.handle('author-core:request-book', async (event, input: { id: string; expectedRevision: number; itemId: string; usage: SourceUse }) => {
    const before = authorStudio.conversation().get(input?.id)
    if (!before?.request || before.request.revision !== input.expectedRevision ||
      !before.request.items.some(item => item.id === input.itemId && item.resource === 'book' && item.decision === 'pending')) {
      throw new Error('AUTHOR_CONVERSATION_REQUEST_CLOSED')
    }
    const picker = BrowserWindow.fromWebContents(event.sender)
    if (!picker) return null
    const dialogResult = await dialog.showOpenDialog(picker, {
      properties: ['openFile'], filters: [{ name: 'TXT', extensions: ['txt'] }],
    })
    if (dialogResult.canceled || !dialogResult.filePaths[0] || event.sender.isDestroyed()) return null
    const preview = await authorStudio.reading().preview(dialogResult.filePaths[0], event.sender.id)
    const endOrdinal = preview.chapters.at(-1)?.endOrdinal
    if (!endOrdinal) throw new Error('AUTHOR_READING_INVALID_RANGE')
    if (!await confirmReenrollment(event.sender, preview)) return null
    return authorStudio.reading().enrollApproved({ token: preview.token,
      startOrdinal: preview.chapters[0].startOrdinal, endOrdinal, usage: input.usage, extend: true,
      reenrollRemoved: preview.previouslyRemoved }, event.sender.id,
    enroll => authorStudio.conversation().resolve({
      id: input.id, expectedRevision: input.expectedRevision, decision: 'grant', itemIds: [input.itemId],
    }, { bindBook: enroll }))
  })
  ipcMain.handle('author-core:reading-pause', (_event, input: ReadingMutation) => authorStudio.reading().pause(input))
  ipcMain.handle('author-core:reading-rebind', async (event, input: ReadingMutation) => {
    const path = await pickTxt(event.sender)
    if (path) await authorStudio.reading().rebind(input, path)
  })
  ipcMain.handle('author-core:reading-remove', (_event, input: ReadingMutation) => authorStudio.reading().remove(input))
  ipcMain.handle('author-core:reading-usage', (_event, input: ReadingMutation & { usage: SourceUse }) => authorStudio.reading().setUsage(input))
  ipcMain.handle('author-core:reading-schedule', (_event, input: ReadingMutation & { scheduled: boolean }) =>
    authorStudio.reading().repository.setSchedule(input))
  ipcMain.handle('author-core:reading-feedback', (_event, input: ExperienceFeedback) => authorStudio.reading().feedback(input))
  ipcMain.handle('author-core:inspect', (_event, endpoint: string) => inspectAuthor(endpoint))
  ipcMain.handle('author-core:status', () => authorStudio.status())
  ipcMain.handle('author-core:set-model', (_event, id: string | null, role?: 'daily' | 'prose') => authorStudio.setModel(id, role))
  ipcMain.handle('author-core:job-list', (_event, id: string) => authorStudio.list(id))
  ipcMain.handle('author-core:job-start', (_event, input: AuthorJobRequest) => authorStudio.start(input))
  ipcMain.handle('author-core:job-events', (_event, id: string, afterSequence: number) => authorStudio.events(id, afterSequence))
  ipcMain.handle('author-core:job-stop', (_event, id: string) => authorStudio.stop(id))
  ipcMain.handle('author-core:memory-query', (_event, input: { scope: 'author'; projectPath?: string; query?: string; includeInactive?: boolean }) => authorStudio.listMemories(input))
  ipcMain.handle('author-core:memory-propose', (_event, input: AuthorMemoryDraft) => authorStudio.proposeMemory(input))
  ipcMain.handle('author-core:memory-mutate', (_event, input: AuthorMemoryMutation) => authorStudio.mutateMemory(input))
  ipcMain.handle('author-core:memory-review-batch', (_event, input: AuthorMemoryBatchRequest) => authorStudio.reviewMemoryBatch(input))
  ipcMain.handle('author-core:lesson-feedback-attempt', (_event, id: string) => authorStudio.lessonFeedback().attempt(id))
  ipcMain.handle('author-core:lesson-feedback-submit', async (event, input: AuthorLessonFeedbackInput) => {
    const controller = new AbortController()
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    try { return await authorStudio.submitLessonFeedback(input, AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])) }
    finally { event.sender.removeListener('destroyed', stop) }
  })
  ipcMain.handle('author-core:growth-state', () => authorStudio.growthState())
  ipcMain.handle('author-core:growth-unread', () => authorStudio.growth().unreadCount())
  ipcMain.handle('author-core:growth-settings', (_event, input: AuthorGrowthProfile) => authorStudio.updateGrowth(input))
  ipcMain.handle('author-core:growth-read', (_event, id: string) => authorStudio.growth().markRead(id))
  ipcMain.handle('author-core:memory-history', (_event, input: AuthorMemoryHistoryRequest) => authorStudio.historyMemory(input))
  ipcMain.handle('author-core:memory-restore', (_event, input: AuthorMemoryRestoreRequest) => authorStudio.restoreMemory(input))
  ipcMain.handle('author-core:memory-index-rebuild', () => authorStudio.rebuildMemoryIndex())
  ipcMain.handle('author-core:reference-list', (_event, input: { kind?: AuthorReferenceDraft['kind']; query?: string }) => authorStudio.listReferences(input))
  ipcMain.handle('author-core:reference-get', (_event, id: string) => authorStudio.getReference(id))
  ipcMain.handle('author-core:reference-edit', (_event, input) => authorStudio.editReference(input))
  ipcMain.handle('author-core:reference-create', (_event, input: AuthorReferenceDraft) => authorStudio.createReference(input))
  ipcMain.handle('author-core:reference-remove', (_event, id: string) => authorStudio.removeReference(id))
  ipcMain.handle('author-core:reference-candidates', (_event, input?: { kind?: AuthorReferenceDraft['kind']; query?: string }) =>
    authorStudio.candidateReferences(input))
  ipcMain.handle('author-core:reference-adopt', (_event, id: string) => authorStudio.adoptReference(id))
  ipcMain.handle('author-core:runtime-get', () => authorStudio.runtime().state())
  ipcMain.handle('author-core:runtime-update', (_event, patch: AuthorRuntimePatch) => authorStudio.updateRuntime(patch))
  ipcMain.handle('author-core:plugin-check', (_event, id: string) => authorStudio.runtime().check(id))
  ipcMain.handle('author-core:activity-list', () => authorStudio.runtime().activity())
  ipcMain.handle('author-core:activity-export', async event => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return false
    const result = await dialog.showSaveDialog(window, {
      defaultPath: 'moshu-author-activity.json', filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, JSON.stringify(authorStudio.runtime().activity(), null, 2), 'utf8')
    return true
  })
  ipcMain.handle('author-core:research-list', () => authorStudio.research().list())
  ipcMain.handle('author-core:activity-detail', (_event, id: string) => authorStudio.research().activityDetail(id))
  ipcMain.handle('author-core:autonomy-get', () => authorStudio.research().autonomyState())
  ipcMain.handle('author-core:autonomy-update', (_event, input: AuthorAutonomyPatch) => authorStudio.research().updateAutonomy(input))
  ipcMain.handle('author-core:activity-page', (_event, input: AuthorActivityQuery) => authorStudio.research().activityPage(input))
  ipcMain.handle('author-core:research-start', (_event, input: { topic?: string; scheduleId?: string }) => authorStudio.research().start(input))
  ipcMain.handle('author-core:research-stop', (_event, id: string) => authorStudio.research().stop(id))
  ipcMain.handle('author-core:research-schedule-save', (_event, input: ResearchScheduleDraft) => authorStudio.research().saveSchedule(input))
  ipcMain.handle('author-core:research-schedule-remove', (_event, id: string, revision: number) => authorStudio.research().removeSchedule(id, revision))
  const accountNetworkAllowed = () => {
    const settings = authorStudio.runtime().settings()
    return settings.webAccess !== 'off' && settings.sources.includes('bilibili')
  }
  const accountBlocked = { state: 'error', errorCode: 'bili_access_disabled' } as const
  ipcMain.handle('author-core:account-begin', () => accountNetworkAllowed() ? authorBilibiliAccountFor(authorStudio.authorHome).begin() : accountBlocked)
  ipcMain.handle('author-core:account-status', (_event, id?: string) =>
    id === undefined || accountNetworkAllowed() ? authorBilibiliAccountFor(authorStudio.authorHome).status(id) : accountBlocked)
  ipcMain.handle('author-core:account-confirm', (_event, id: string) => accountNetworkAllowed() ? authorBilibiliAccountFor(authorStudio.authorHome).confirm(id) : accountBlocked)
  ipcMain.handle('author-core:account-check', () => accountNetworkAllowed() ? authorBilibiliAccountFor(authorStudio.authorHome).check() : accountBlocked)
  ipcMain.handle('author-core:account-disconnect', () => {
    authorStudio.research().accountDisconnected()
    authorStudio.runtime().disconnectBilibiliAccount()
    return authorBilibiliAccountFor(authorStudio.authorHome).disconnect()
  })
  ipcMain.handle('author-core:envoy-configure', async event => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return null
    const selected = await dialog.showOpenDialog(window, {
      title: '选择允许墨枢启动的 Envoy 程序', properties: ['openFile'],
      ...(process.platform === 'win32' ? { filters: [{ name: '可执行文件', extensions: ['exe'] }] } : {}),
    })
    if (selected.canceled || !selected.filePaths[0] || event.sender.isDestroyed()) return null
    return authorStudio.runtime().configureEnvoy(selected.filePaths[0], AbortSignal.timeout(15_000))
  })
  ipcMain.handle('author-core:envoy-read', async (event, url: string) => {
    const controller = new AbortController()
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    try { return await authorStudio.runtime().readEnvoy(url, controller.signal) }
    finally { event.sender.removeListener('destroyed', stop) }
  })
  ipcMain.handle('author-core:envoy-disable', () => authorStudio.runtime().disableEnvoy())
  ipcMain.handle('author-core:bilibili-subtitles', async (event, input: BilibiliSubtitleInput, useAccount: boolean) => {
    const controller = new AbortController()
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    try {
      const result = await authorStudio.runtime().readBilibiliSubtitles(controller.signal, useAccount === true,
        signal => authorBilibiliAccountFor(authorStudio.authorHome).readSubtitles(input, useAccount === true, signal))
      return authorStudio.rememberBilibiliSubtitleRead(event.sender.id, result)
    } finally { event.sender.removeListener('destroyed', stop) }
  })
  ipcMain.handle('author-core:bilibili-subtitles-import', (event, input: { referenceToken: string; cueIndexes: number[] }) =>
    authorStudio.importBilibiliSubtitleCues(event.sender.id, input))
  ipcMain.handle('author-core:backup-create', async event => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return null
    const selected = await dialog.showSaveDialog(window, {
      defaultPath: `moshu-author-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`,
      filters: [{ name: 'SQLite', extensions: ['sqlite'] }],
    })
    if (selected.canceled || !selected.filePath || event.sender.isDestroyed()) return null
    return authorStudio.backup(selected.filePath)
  })
  ipcMain.handle('author-core:backup-preview', async event => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return null
    const selected = await dialog.showOpenDialog(window, {
      properties: ['openFile'], filters: [{ name: 'SQLite', extensions: ['sqlite', 'db'] }],
    })
    if (selected.canceled || !selected.filePaths[0] || event.sender.isDestroyed()) return null
    const { stagePath, stagingDirectory, ...preview } = await authorStudio.previewRestore(selected.filePaths[0], tmpdir())
    await rm(stagePath, { force: true })
    await rmdir(stagingDirectory)
    return preview
  })
  ipcMain.handle('author-core:style-trial-list', (_event, path?: string) => authorStudio.listTrialStyle(path))
  ipcMain.handle('author-core:style-trial-review', (_event, input: AuthorStyleTrialReviewRequest) => authorStudio.reviewTrialStyle(input))
  ipcMain.handle('author-core:style-import-preview', async (event, input: StyleLearningInput) => {
    if (input?.kind === 'book') return authorStudio.previewStyle(authorStudio.bookStyleSource(input.projectPath), event.sender.id, input.projectPath)
    if (input?.kind !== 'txt') throw new Error('AUTHOR_STYLE_INVALID_SOURCE')
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return null
    const selected = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'TXT', extensions: ['txt'] }] })
    if (selected.canceled || !selected.filePaths[0] || event.sender.isDestroyed()) return null
    const source = await prepareStyleTextSource(selected.filePaths[0])
    return authorStudio.previewStyle(source, event.sender.id)
  })
  ipcMain.handle('author-core:style-import-commit', async (event, input: StyleLearningCommit | string) => {
    const controller = new AbortController()
    const stop = () => controller.abort()
    event.sender.once('destroyed', stop)
    try { return await authorStudio.importStyle(input, event.sender.id, AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])) }
    finally { event.sender.removeListener('destroyed', stop) }
  })
  ipcMain.handle('author-core:snapshot-get', (_event, id?: string, followGrowth = false) => {
    if (!followGrowth) return authorStudio.getSnapshot(id)
    const config = ProjectCoreRepository.get()?.authorCore
    if (!id || config?.growth !== 'follow' || config.snapshot?.snapshotId !== id || !authorStudio.bookSnapshotMatches(config, id)) {
      throw new Error('AUTHOR_BOOK_SNAPSHOT_MISMATCH')
    }
    return authorStudio.publishSnapshot(id)
  })
  ipcMain.handle('author-core:snapshot-publish', () => authorStudio.publishSnapshot())
  ipcMain.handle('author-core:execution-open', (event, path: string, snapshotId: string) => {
    requireProjectDatabase(path)
    if (!authorStudio.bookSnapshotMatches(ProjectCoreRepository.get()?.authorCore, snapshotId)) {
      throw new Error('AUTHOR_BOOK_SNAPSHOT_MISMATCH')
    }
    return authorStudio.openWritingExecution(snapshotId, path, event.sender.id)
  })
  ipcMain.handle('author-core:writing-receipts', (_event, path: string) => {
    requireProjectDatabase(path)
    return authorStudio.writingReceipts(path)
  })
  ipcMain.handle('author-core:cancel', (event, id: string) => {
    requests.get(event.sender.id + ':' + id)?.abort()
  })
  const withDraft = async <T>(sender: Electron.WebContents, path: string, id: string, write: (signal: AbortSignal) => Promise<T>) => {
    const db = requireProjectDatabase(path)
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) throw new Error('INVALID_REQUEST_ID')
    const key = sender.id + ':' + id
    if (requests.has(key)) throw new Error('DUPLICATE_REQUEST_ID')
    const controller = new AbortController()
    requests.set(key, controller)
    const abort = () => controller.abort()
    sender.once('destroyed', abort)
    try {
      const result = await write(controller.signal)
      if (requireProjectDatabase(path) !== db) throw new Error('PROJECT_CHANGED')
      controller.signal.throwIfAborted()
      return result
    } finally {
      requests.delete(key)
      sender.removeListener('destroyed', abort)
    }
  }
  ipcMain.handle('author-core:write', (event, path: string, endpoint: string, id: string, draft: AuthorDraftRequest) => {
    return withDraft(event.sender, path, id, signal => writeWithAuthor(endpoint, draft, signal))
  })
  ipcMain.handle('author-core:experience-plan', (event, path: string, id: string, input: ExperiencePlanInput) =>
    withDraft(event.sender, path, id, signal => {
      const config = ProjectCoreRepository.get()?.authorCore
      if (!authorStudio.bookSnapshotMatches(config, input?.snapshotId)) {
        throw new Error('AUTHOR_BOOK_SNAPSHOT_MISMATCH')
      }
      return authorStudio.writing(() => authorStudio.planExperience(input, path, event.sender.id,
        AbortSignal.any([signal, AbortSignal.timeout(120_000)])))
    }))
  ipcMain.handle('author-core:write-internal', (event, path: string, id: string, draft: AuthorDraftRequest) => {
    return withDraft(event.sender, path, id, signal => {
      const config = ProjectCoreRepository.get()?.authorCore
      if (!authorStudio.bookSnapshotMatches(config, draft?.snapshotId)) {
        throw new Error('AUTHOR_BOOK_SNAPSHOT_MISMATCH')
      }
      return authorStudio.writing(() => authorStudio.write(draft, signal, path, event.sender.id))
    })
  })
}
