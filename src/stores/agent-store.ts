import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import i18n from '../i18n'
import { useProjectStore } from './project-store'
import { useEditorStore } from './editor-store'
import { useLLMStore } from './llm-store'
import { assertStoryProject } from '../services/agent/story-revision-service'
import { buildAgentSystemPrompt } from '../services/agent/context-builder'
import { runAgentLoop, type ToolCallInfo, type LLMMessage } from '../services/agent/agent-engine'
import { registerBuiltinTools } from '../services/agent/tools'
import { skillRegistry } from '../services/agent/skill-registry'
import { parseSlashCommand, parseMentions, mentionsToToolCalls } from '../services/agent/intent-router'
import { toolRegistry, type AgentToolContext } from '../services/agent/tool-registry'
import { parseDraftIdFromPath } from '../services/editor-persistence'
import { threadStorage } from '../services/agent/thread-storage'
import { useSelectionEdit } from '../services/selection-edit'
import type { SavedThreads } from '../shared/author-thread-storage'
import {
  putThreadEvent, recoverInterruptedEvents, restoreThreadEvents,
  type AgentEvent, type AgentThreadStatus, type LegacyAgentMessage,
} from '../services/agent/thread-events'

export type { AgentEvent, AgentThreadStatus } from '../services/agent/thread-events'
export type AgentMode = 'planning' | 'fast'

export interface AgentConversation {
  projectPath?: string
  chapterNumber?: number
  id: string
  title: string
  events: AgentEvent[]
  createdAt: number
  updatedAt: number
  mode: AgentMode
  modelId: string | null
  status?: AgentThreadStatus
}

interface AgentState {
  conversations: AgentConversation[]
  activeConversationId: string | null
  activeByProject: Record<string, string>
  pendingApprovals: Record<string, number>
  queuedByThread: Record<string, boolean>
  showHistory: boolean
  showStoryHistory: boolean
  defaultMode: AgentMode
  generating: boolean
  toolsInitialized: boolean
  getActiveConversation: () => AgentConversation | null
  getComposerConversation: (chapter?: number | null) => AgentConversation | null
  initializeTools: () => void
  createConversation: (chapterNumber?: number) => AgentConversation
  openChapterConversation: (chapterNumber: number) => AgentConversation
  selectConversation: (id: string) => void
  deleteConversation: (id: string) => void
  clearAll: () => void
  toggleHistory: () => void
  setShowHistory: (show: boolean) => void
  setShowStoryHistory: (show: boolean) => void
  setMode: (mode: AgentMode) => void
  setModelId: (modelId: string | null) => void
  sendMessage: (content: string, chapter?: number | null) => Promise<void>
  cancelGeneration: (threadId?: string, queuedOnly?: boolean) => Promise<void>
  resolveToolConfirmation: (toolCallId: string, confirmed: boolean) => void
}

interface QueuedTurn extends AgentToolContext {
  threadId: string
  projectPath?: string
  id: string
  content: string
  modelId?: string
  mode: AgentMode
}

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: 'panels', ...options })
const threadTitle = (chapter?: number) => chapter
  ? t('agentThread.chapter', { chapter })
  : t('agent.newConversation')
const busy = (status?: AgentThreadStatus) => status === 'queued' || status === 'running' || status === 'waiting_approval'
const bookKey = (projectPath?: string) => projectPath ?? ''
const queue: QueuedTurn[] = []
let allowPersist = false
let active: { job: QueuedTurn; controller: AbortController } | undefined
const confirmations = new Map<string, { threadId: string; resolve: (approved: boolean) => void }>()

function patchThread(id: string, update: (thread: AgentConversation) => AgentConversation) {
  useAgentStore.setState(state => ({
    conversations: state.conversations.map(thread => thread.id === id ? update(thread) : thread),
  }))
}

function setApprovalCount(threadId: string, count: number) {
  useAgentStore.setState(state => {
    const pendingApprovals = { ...state.pendingApprovals }
    if (count) pendingApprovals[threadId] = count
    else delete pendingApprovals[threadId]
    return { pendingApprovals }
  })
}

function selectPatch(state: AgentState, thread: AgentConversation | undefined, projectPath?: string) {
  const activeByProject = { ...state.activeByProject }
  if (thread) activeByProject[bookKey(projectPath)] = thread.id
  else delete activeByProject[bookKey(projectPath)]
  return { activeConversationId: thread?.id ?? null, activeByProject, showHistory: false }
}

function markStopped(job: QueuedTurn, message: string) {
  const anotherActive = active?.job.threadId === job.threadId && !active.controller.signal.aborted
  const stillQueued = queue.some(turn => turn.threadId === job.threadId)
  patchThread(job.threadId, thread => {
    const events = thread.events.flatMap(event => {
      if (event.turnId !== job.id) return [event]
      if (event.type === 'user') return [{ ...event, queued: false, cancelled: true }]
      return recoverInterruptedEvents([event], message)
    })
    return {
      ...thread,
      status: anotherActive ? thread.status : stillQueued ? 'queued' : 'cancelled',
      updatedAt: Date.now(),
      events: putThreadEvent(events, { id: crypto.randomUUID(), turnId: job.id, type: 'error', content: message, createdAt: Date.now() }),
    }
  })
}

function setQueued(threadId: string, value: boolean) {
  useAgentStore.setState(state => {
    const queuedByThread = { ...state.queuedByThread }
    if (value) queuedByThread[threadId] = true
    else delete queuedByThread[threadId]
    return { queuedByThread }
  })
}

function stopTurns(matches: (turn: QueuedTurn) => boolean, reason: string, scope: 'all' | 'queued' | 'active' = 'all') {
  if (scope !== 'active') {
    for (const job of queue.filter(matches)) {
      queue.splice(queue.indexOf(job), 1)
      setQueued(job.threadId, false)
      markStopped(job, reason)
    }
  }
  if (scope !== 'queued' && active && !active.controller.signal.aborted && matches(active.job)) {
    active.controller.abort()
    markStopped(active.job, reason)
    for (const [id, value] of confirmations) {
      if (value.threadId !== active.job.threadId) continue
      confirmations.delete(id)
      value.resolve(false)
    }
    setApprovalCount(active.job.threadId, 0)
  }
}

function makeHistory(events: AgentEvent[], turnId: string): LLMMessage[] {
  const history: LLMMessage[] = []
  let assistant: string[] = []
  const flush = () => {
    if (assistant.length) history.push({ role: 'assistant', content: JSON.stringify({ message: assistant.join('\n\n'), toolCall: null }) })
    assistant = []
  }
  for (const event of events) {
    if (event.turnId === turnId) break
    if (event.type === 'user') {
      if (!event.queued && !event.cancelled) {
        flush()
        history.push({ role: 'user', content: event.content })
      }
    } else if (event.type === 'assistant') {
      assistant.push(event.content.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim())
    }
  }
  flush()
  return history.slice(-16)
}

function generateHelpText() {
  return [
    t('agent.helpTitle'), '', t('agent.availableCommands'),
    ...['cmdClear', 'cmdNew', 'cmdHelp', 'cmdStatus'].map(key => '- ' + t('agent.' + key)),
    '', t('agent.mentions'), t('agent.mentionsDesc'), '', t('agent.skillCommands'),
    ...skillRegistry.listAll().map(skill => '- /' + skill.metadata.name + ' · ' + skill.metadata.description),
    '', t('agent.helpFooter'),
  ].join('\n')
}

function generateStructuredReply(messages: LLMMessage[], modelId: string, signal: AbortSignal): Promise<string> {
  const llm = useLLMStore.getState()
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    let requestId: string | undefined
    const onAbort = () => {
      if (requestId) void llm.cancelGeneration(requestId).catch(() => {})
      reject(signal.reason)
    }
    const cleanup = () => signal.removeEventListener('abort', onAbort)
    signal.addEventListener('abort', onAbort, { once: true })
    void llm.generateStream(messages, {
      onDone: text => { cleanup(); resolve(text) },
      onError: error => { cleanup(); reject(new Error(error)) },
    }, modelId, {
      maxTokens: Math.min(32768, llm.models.find(model => model.id === modelId)?.maxTokens || 4096),
      thinking: false, responseFormat: { type: 'json_object' },
    }).then(id => {
      requestId = id
      if (signal.aborted && requestId) void llm.cancelGeneration(requestId).catch(() => {})
    }).catch(error => {
      cleanup()
      reject(error)
    })
  })
}

async function runTurn(job: QueuedTurn, controller: AbortController) {
  const thread = useAgentStore.getState().conversations.find(item => item.id === job.threadId)
  if (!thread) return
  const signal = controller.signal
  const assertContext = () => {
    signal.throwIfAborted()
    if (job.projectPath) assertStoryProject(job.projectPath)
    else if (useProjectStore.getState().currentProject || useProjectStore.getState().loading) {
      throw new Error(t('agentThread.projectSwitch'))
    }
  }
  const identity = () => ({ id: crypto.randomUUID(), turnId: job.id, createdAt: Date.now() })
  const emit = (event: AgentEvent) => {
    if (!signal.aborted) patchThread(job.threadId, item => ({
      ...item, events: putThreadEvent(item.events, event),
    }))
  }
  const updateStatus = (status: AgentThreadStatus) => {
    if (!signal.aborted) patchThread(job.threadId, item => ({
      ...item, status, updatedAt: busy(status) ? item.updatedAt : Date.now(),
    }))
  }
  const emitTool = (toolCall: ToolCallInfo) => emit({
    ...identity(), id: toolCall.id, type: toolCall.status === 'waiting_confirm' ? 'approval' : 'tool',
    // The engine mutates its instance as execution progresses. Store snapshots instead.
    toolCall: { ...toolCall },
  })
  const fail = (content: string) => {
    emit({ ...identity(), type: 'error', content })
    updateStatus('failed')
  }

  try {
    assertContext()
    const modelId = job.modelId ?? useLLMStore.getState().defaultModelId
    if (!modelId) return fail(t('agent.needModel'))
    let input = job.content
    const { command, args } = parseSlashCommand(input)
    if (command?.source === 'skill' && command.skill) {
      const skillContent = command.skill.content.replace(/\$\{args\}|\$1/g, () => args)
      input = '[用户使用了 Skill: ' + (command.skill.metadata.displayName ?? command.name) + ']\n\n用户输入: ' + args + '\n\n' + skillContent
    }
    const context = {
      chapterNumber: job.chapterNumber, draftId: job.draftId, selectionId: job.selectionId, lockEditor: true, modelId, signal,
    }
    const references: string[] = []
    for (const call of mentionsToToolCalls(parseMentions(job.content), job.chapterNumber, job.content, job.draftId)) {
      assertContext()
      const tool = toolRegistry.get(call.toolName)
      if (!tool?.isReadOnly || tool.requiresConfirmation) continue
      const toolCall: ToolCallInfo = {
        id: crypto.randomUUID(), toolName: tool.name, displayName: tool.userFacingName, source: tool.source,
        arguments: call.args, status: 'running',
      }
      emitTool(toolCall)
      try {
        const result = await tool.execute(call.args, context)
        assertContext()
        const excerpt = result.content.slice(0, tool.maxResultChars ?? 6000)
        emitTool({ ...toolCall, status: result.success ? 'completed' : 'failed', result: excerpt, error: result.error })
        if (result.success && excerpt) references.push('[' + (tool.userFacingName ?? tool.name) + ']\n' + excerpt)
      } catch {
        assertContext()
        emitTool({ ...toolCall, status: 'failed', error: t('agentThread.referenceError') })
      }
    }
    if (references.length) input += '\n\n---\n' + t('agent.contextReference') + '\n\n' + references.join('\n\n')

    await runAgentLoop(
      buildAgentSystemPrompt(job.mode, job.content, context),
      makeHistory(thread.events, job.id),
      input,
      modelId,
      (messages, id) => generateStructuredReply(messages, id, signal),
      {
        onTextChunk: content => emit({ ...identity(), type: 'assistant', content }),
        onToolCallStart: emitTool,
        onToolCallComplete: emitTool,
        onToolArtifacts: artifacts => {
          for (const artifact of artifacts) emit({ ...identity(), type: 'artifact', artifact })
        },
        onToolCallConfirmRequired: toolCall => new Promise(resolve => {
          confirmations.set(toolCall.id, { threadId: job.threadId, resolve })
          setApprovalCount(job.threadId, 1)
          updateStatus('waiting_approval')
        }),
        onDone: (_text, toolCalls) => updateStatus(toolCalls.length > 0 && toolCalls.every(call => call.status === 'failed') ? 'failed' : 'done'),
        onError: error => fail(t('agent.generationFailed', { error })),
      },
      signal, assertContext, true, context,
    )
  } catch (error) {
    if (!signal.aborted) fail(t('agent.generationError', { error: String(error) }))
  }
}

async function runQueue() {
  if (active) return
  const job = queue.shift()
  if (!job) return
  const controller = new AbortController()
  active = { job, controller }
  useAgentStore.setState({ generating: true })
  setQueued(job.threadId, false)
  patchThread(job.threadId, thread => {
    const userEvent = thread.events.find(event => event.id === job.id && event.type === 'user')
    return {
      ...thread, status: 'running',
      events: userEvent?.type === 'user'
        ? putThreadEvent(thread.events, { ...userEvent, queued: false })
        : thread.events,
    }
  })
  try {
    await runTurn(job, controller)
  } finally {
    active = undefined
    if (queue.length) void runQueue()
    else useAgentStore.setState({ generating: false })
  }
}

type PersistedConversation = Omit<AgentConversation, 'events'> & { events?: AgentEvent[]; messages?: LegacyAgentMessage[] }
type SavedAgentState = {
  conversations?: PersistedConversation[]
  activeConversationId?: string | null
  activeByProject?: Record<string, string>
  defaultMode?: AgentMode
}

function restoreState(savedValue: unknown, state: AgentState): AgentState {
  const saved = savedValue as SavedAgentState | undefined
  if (!saved) return state
  const reason = t('agentThread.pendingRunsStopped')
  const restoredConversations = (saved.conversations ?? []).map(({ messages, events, ...thread }): AgentConversation => {
    const restored = recoverInterruptedEvents(events ?? restoreThreadEvents(messages ?? []), reason)
    if (!busy(thread.status) && !events?.some(event => event.type === 'user' && event.queued)) {
      return { ...thread, events: restored }
    }
    return {
      ...thread,
      status: 'cancelled',
      events: [...restored, {
        id: crypto.randomUUID(), turnId: restored.at(-1)?.turnId ?? thread.id,
        type: 'error', content: reason, createdAt: thread.updatedAt,
      }],
    }
  })
  const currentIds = new Set(state.conversations.map(thread => thread.id))
  const conversations = [...state.conversations, ...restoredConversations.filter(thread => !currentIds.has(thread.id))]
  const activeByProject = { ...saved.activeByProject, ...state.activeByProject }
  const previous = restoredConversations.find(thread => thread.id === saved.activeConversationId)
  if (previous) activeByProject[bookKey(previous.projectPath)] ??= previous.id
  return {
    ...state, conversations, activeByProject, defaultMode: saved.defaultMode ?? state.defaultMode,
    activeConversationId: activeByProject[bookKey(useProjectStore.getState().currentProject?.path)] ?? null,
  }
}

export const useAgentStore = create<AgentState>()(persist<AgentState, [], [], SavedThreads>((set, get) => ({
  conversations: [],
  activeConversationId: null,
  activeByProject: {},
  pendingApprovals: {},
  queuedByThread: {},
  showHistory: false,
  showStoryHistory: false,
  defaultMode: 'planning',
  generating: false,
  toolsInitialized: false,

  getActiveConversation: () => {
    const path = useProjectStore.getState().currentProject?.path
    const { activeConversationId, activeByProject, conversations } = get()
    return conversations.find(thread => thread.id === activeConversationId && thread.projectPath === path)
      ?? conversations.find(thread => thread.id === activeByProject[bookKey(path)] && thread.projectPath === path)
      ?? null
  },
  getComposerConversation: chapter => {
    if (chapter === undefined) return get().getActiveConversation()
    const path = useProjectStore.getState().currentProject?.path
    const activeThread = get().getActiveConversation()
    if (activeThread && activeThread.chapterNumber === (chapter ?? undefined)) return activeThread
    return get().conversations.find(thread => thread.projectPath === path && thread.chapterNumber === (chapter ?? undefined)) ?? null
  },
  initializeTools: () => {
    if (get().toolsInitialized) return
    registerBuiltinTools()
    const loadSkills = () => void skillRegistry.loadAll().catch(error => console.warn('[Agent] Skill:', error))
    useProjectStore.subscribe((next, previous) => {
      const path = next.currentProject?.path
      if ((next.loading && !previous.loading) || path !== previous.currentProject?.path) {
        stopTurns(() => true, t('agentThread.projectSwitch'))
      }
      if (path !== previous.currentProject?.path) {
        set({ activeConversationId: get().activeByProject[bookKey(path)] ?? null, showHistory: false, showStoryHistory: false })
        loadSkills()
      }
    })
    loadSkills()
    set({ toolsInitialized: true, activeConversationId: get().getActiveConversation()?.id ?? null })
  },
  createConversation: chapterNumber => {
    get().initializeTools()
    const projectPath = useProjectStore.getState().currentProject?.path
    const timestamp = Date.now()
    const thread: AgentConversation = {
      id: crypto.randomUUID(), projectPath, chapterNumber, title: threadTitle(chapterNumber), events: [],
      createdAt: timestamp, updatedAt: timestamp, mode: get().defaultMode, modelId: null,
    }
    set(state => ({
      conversations: [thread, ...state.conversations], ...selectPatch(state, thread, projectPath),
    }))
    return thread
  },
  openChapterConversation: chapterNumber => {
    const thread = get().getComposerConversation(chapterNumber)
    if (!thread) return get().createConversation(chapterNumber)
    get().selectConversation(thread.id)
    return thread
  },
  selectConversation: id => {
    const path = useProjectStore.getState().currentProject?.path
    const thread = get().conversations.find(item => item.id === id && item.projectPath === path)
    if (thread) set(state => selectPatch(state, thread, path))
  },
  deleteConversation: id => {
    const path = useProjectStore.getState().currentProject?.path
    const target = get().conversations.find(item => item.id === id && item.projectPath === path)
    if (!target || busy(target.status)) return
    set(state => {
      const conversations = state.conversations.filter(item => item.id !== id)
      return {
        conversations,
        ...(state.activeConversationId === id
          ? selectPatch(state, conversations.find(item => item.projectPath === path), path)
          : {}),
      }
    })
  },
  clearAll: () => {
    const path = useProjectStore.getState().currentProject?.path
    stopTurns(job => job.projectPath === path, t('agent.generationStopped'))
    set(state => ({
      conversations: state.conversations.filter(item => item.projectPath !== path),
      ...selectPatch(state, undefined, path),
    }))
  },
  toggleHistory: () => set(state => ({ showHistory: !state.showHistory })),
  setShowHistory: showHistory => set({ showHistory }),
  setShowStoryHistory: showStoryHistory => set({ showStoryHistory }),
  setMode: mode => {
    const thread = get().getActiveConversation()
    set({ defaultMode: mode })
    if (thread) patchThread(thread.id, item => ({ ...item, mode }))
  },
  setModelId: modelId => {
    const thread = get().getActiveConversation() ?? get().createConversation()
    patchThread(thread.id, item => ({ ...item, modelId }))
  },
  sendMessage: async (content, chapter) => {
    const project = useProjectStore.getState()
    const clean = content.trim()
    if (!clean || project.loading) return
    get().initializeTools()
    const { command } = parseSlashCommand(clean)
    if (command?.name === 'new' && command.source === 'builtin_command') {
      get().createConversation(chapter ?? undefined)
      return
    }
    const thread = get().getComposerConversation(chapter) ?? get().createConversation(chapter ?? undefined)
    if (get().queuedByThread[thread.id]) return
    get().selectConversation(thread.id)
    if (command?.source === 'builtin_command') {
      if (command.name === 'clear') {
        if (busy(thread.status)) return
        patchThread(thread.id, item => ({ ...item, events: [], status: undefined }))
        return
      }
      if (command.name === 'help') {
        const id = crypto.randomUUID()
        const createdAt = Date.now()
        patchThread(thread.id, item => ({
          ...item, updatedAt: createdAt,
          events: [...item.events, { id, turnId: id, type: 'user', content: clean, createdAt },
            { id: crypto.randomUUID(), turnId: id, type: 'assistant', content: generateHelpText(), createdAt }],
        }))
        return
      }
    }
    const editor = useEditorStore.getState()
    const tab = editor.tabs.find(tab => tab.id === editor.activeTabId && tab.type === 'chapter')
    const openChapter = tab?.chapterNumber
    const chapterNumber = thread.chapterNumber ?? openChapter
    const draftId = tab?.filePath && (thread.chapterNumber === undefined || openChapter === thread.chapterNumber)
      ? parseDraftIdFromPath(tab.filePath) ?? undefined
      : undefined
    const selection = useSelectionEdit.getState().task
    const selectionId = selection && selection.projectPath === project.currentProject?.path ? selection.id : undefined
    const id = crypto.randomUUID()
    const createdAt = Date.now()
    const title = clean.replace(/\s+/g, ' ')
    patchThread(thread.id, item => ({
      ...item, status: busy(item.status) ? item.status : 'queued',
      title: item.events.length === 0 && item.chapterNumber === undefined && !command
        ? (title.length > 34 ? title.slice(0, 34) + '…' : title)
        : item.title,
      updatedAt: createdAt,
      events: [...item.events, { id, turnId: id, type: 'user', content: clean, createdAt, queued: true }],
    }))
    queue.push({
      threadId: thread.id, projectPath: thread.projectPath, id, content: clean, chapterNumber, draftId, selectionId,
      modelId: thread.modelId ?? useLLMStore.getState().defaultModelId ?? undefined, mode: thread.mode,
    })
    setQueued(thread.id, true)
    void runQueue()
  },
  cancelGeneration: async (threadId, queuedOnly = false) => {
    const id = threadId ?? get().getActiveConversation()?.id
    const stopActive = !queuedOnly && !!active && active.job.threadId === id && !active.controller.signal.aborted
    if (id) stopTurns(job => job.threadId === id, t('agent.generationStopped'), stopActive ? 'active' : 'queued')
  },
  resolveToolConfirmation: (toolCallId, approved) => {
    const pending = confirmations.get(toolCallId)
    if (!pending || active?.controller.signal.aborted || pending.threadId !== get().getActiveConversation()?.id) return
    confirmations.delete(toolCallId)
    setApprovalCount(pending.threadId, 0)
    patchThread(pending.threadId, thread => ({ ...thread, status: 'running' }))
    pending.resolve(approved)
  },
}), {
  name: 'moshu-author-conversations-v1',
  storage: {
    ...threadStorage,
    setItem: (name, value) => {
      if (allowPersist) return threadStorage.setItem(name, value)
    },
  },
  onRehydrateStorage: () => {
    allowPersist = false
    return (_state, error) => {
      if (error) return
      allowPersist = true
      // Persist recovered statuses only after loaded data has been merged into the store.
      queueMicrotask(() => useAgentStore.setState(state => state))
    }
  },
  partialize: state => ({
    conversations: state.conversations,
    activeConversationId: state.activeConversationId,
    activeByProject: state.activeByProject,
    defaultMode: state.defaultMode,
  }),
  merge: restoreState,
}))
