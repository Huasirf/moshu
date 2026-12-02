import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '../../../stores/agent-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useProjectStore } from '../../../stores/project-store'
import { ipc } from '../../ipc-client'
import { buildAgentTool, toolRegistry } from '../tool-registry'

const firstBook = 'F:/mock/book A'
const secondBook = 'F:/mock/book B'
const setBook = (path: string) => useProjectStore.setState({
  currentProject: { path, name: path, novelConfig: {} } as never,
  loading: false,
})
const getThread = (id: string) => useAgentStore.getState().conversations.find(thread => thread.id === id)!
const finished = (text: string) => JSON.stringify({ message: text, toolCall: null })
const requests: Array<{
  messages: Parameters<ReturnType<typeof useLLMStore.getState>['generateStream']>[0]
  complete: (text: string) => void
}> = []
const persisted = vi.hoisted(() => ({
  state: undefined as unknown,
  load: undefined as Promise<unknown> | undefined,
  writes: [] as unknown[],
}))
vi.mock('../thread-storage', () => ({
  threadStorage: {
    getItem: async () => ({ version: 0, state: persisted.load ? await persisted.load : persisted.state }),
    setItem: (_key: string, value: unknown) => { persisted.writes.push(value) },
    removeItem: () => {},
  },
}))

beforeEach(() => {
  setBook(firstBook)
  useAgentStore.setState({ conversations: [], activeConversationId: null, activeByProject: {}, pendingApprovals: {}, queuedByThread: {} })
  useLLMStore.setState({ defaultModelId: 'test' })
  requests.length = 0
  persisted.state = undefined
  persisted.load = undefined
  persisted.writes.length = 0
  vi.spyOn(ipc, 'invoke').mockResolvedValue(null as never)
  vi.spyOn(useLLMStore.getState(), 'generateStream').mockImplementation(async (messages, callbacks) => {
    requests.push({ messages, complete: text => callbacks.onDone?.(text) })
    return 'request-' + requests.length
  })
})

afterEach(async () => {
  useProjectStore.setState({ loading: true })
  await vi.waitFor(() => expect(useAgentStore.getState().generating).toBe(false))
  useEditorStore.setState({ tabs: [], activeTabId: null })
  vi.restoreAllMocks()
})

describe('chapter conversation queue', () => {
  it('runs submitted threads in order while preserving each submitted chapter context', async () => {
    const state = useAgentStore.getState()
    const first = state.openChapterConversation(3)
    await state.sendMessage('核对本章')
    const second = state.openChapterConversation(8)
    await state.sendMessage('核对下一章')
    expect(getThread(first.id).status).toBe('running')
    expect(getThread(second.id).status).toBe('queued')
    expect(requests[0].messages[0].content).toContain('第 3 章')
    expect(requests).toHaveLength(1)
    requests[0].complete(finished('第三章已核对'))
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1].messages[0].content).toContain('第 8 章')
    requests[1].complete(finished('第八章已核对'))
    await vi.waitFor(() => expect(getThread(second.id).status).toBe('done'))
    expect(getThread(first.id).events.map(event => event.type)).toEqual(['user', 'assistant'])
  })

  it('cannot approve the previous task from another thread and retains the real tool result', async () => {
    const execute = vi.fn(async () => ({ success: true, content: '已完成' }))
    toolRegistry.register(buildAgentTool({
      name: 'test_approve', description: '确认测试', source: 'builtin', requiresConfirmation: true,
      inputSchema: { type: 'object', properties: {} }, execute,
    }))
    try {
      const state = useAgentStore.getState()
      const first = state.openChapterConversation(3)
      await state.sendMessage('提交操作')
      requests[0].complete(JSON.stringify({ message: '需要确认', toolCall: { name: 'test_approve', arguments: {} } }))
      await vi.waitFor(() => expect(getThread(first.id).status).toBe('waiting_approval'))
      const approval = getThread(first.id).events.find(event => event.type === 'approval')!
      state.openChapterConversation(6)
      state.resolveToolConfirmation(approval.id, true)
      expect(execute).not.toHaveBeenCalled()
      expect(useAgentStore.getState().pendingApprovals[first.id]).toBe(1)
      state.selectConversation(first.id)
      state.resolveToolConfirmation(approval.id, true)
      await vi.waitFor(() => expect(requests).toHaveLength(2))
      expect(execute).toHaveBeenCalledTimes(1)
      requests[1].complete(finished('修改已完成'))
      await vi.waitFor(() => expect(getThread(first.id).status).toBe('done'))
      expect(getThread(first.id).events.find(event => event.id === approval.id)).toMatchObject({
        type: 'tool', toolCall: { status: 'completed', result: '已完成' },
      })
    } finally {
      toolRegistry.unregister('test_approve')
    }
  })

  it('keeps a follow-up queued when the author stops the current turn', async () => {
    const state = useAgentStore.getState()
    const thread = state.openChapterConversation(3)
    await state.sendMessage('处理这一章')
    await state.sendMessage('先检查第二段')
    expect(useAgentStore.getState().queuedByThread[thread.id]).toBe(true)
    expect(getThread(thread.id).status).toBe('running')
    await state.cancelGeneration(thread.id)
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1].messages.at(-1)?.content).toBe('先检查第二段')
    expect(requests[1].messages.some(message => message.content === '处理这一章')).toBe(false)
    requests[1].complete(finished('已检查第二段'))
    await vi.waitFor(() => expect(getThread(thread.id).status).toBe('done'))
  })

  it('passes the completed first turn into the follow-up in chronological order', async () => {
    const state = useAgentStore.getState()
    const thread = state.openChapterConversation(3)
    await state.sendMessage('处理这一章')
    await state.sendMessage('再列出设定')
    requests[0].complete(finished('看过第一段'))
    await vi.waitFor(() => expect(requests).toHaveLength(2))
    expect(requests[1].messages.slice(1).map(message => message.role)).toEqual(['user', 'assistant', 'user'])
    requests[1].complete(finished('设定已经列出'))
    await vi.waitFor(() => expect(getThread(thread.id).status).toBe('done'))
    expect(getThread(thread.id).events.map(event => event.type)).toEqual(['user', 'assistant', 'user', 'assistant'])
  })

  it('stops active and queued work before the database switches and restores the previous thread', async () => {
    const state = useAgentStore.getState()
    const first = state.openChapterConversation(1)
    await state.sendMessage('核对开头')
    const queued = state.openChapterConversation(2)
    await state.sendMessage('继续核对')
    useProjectStore.setState({ loading: true })
    setBook(secondBook)
    requests[0].complete(finished('过期回复'))
    await vi.waitFor(() => expect(useAgentStore.getState().generating).toBe(false))
    expect(requests).toHaveLength(1)
    expect(getThread(first.id).status).toBe('cancelled')
    expect(getThread(queued.id).status).toBe('cancelled')
    expect(getThread(first.id).events.some(event => event.type === 'assistant')).toBe(false)
    expect(state.getActiveConversation()).toBeNull()
    setBook(firstBook)
    expect(state.getActiveConversation()?.id).toBe(queued.id)
  })

  it('migrates existing conversations and interrupts unfinished state after reopening', async () => {
    const legacy = {
      id: 'original', projectPath: firstBook, createdAt: 1, updatedAt: 2,
      mode: 'fast', modelId: null, title: '原对话', status: 'waiting_approval',
      messages: [
        { id: 'u', role: 'user', content: '审稿', createdAt: 1 },
        { id: 'a', role: 'assistant', content: '请确认', createdAt: 2, toolCalls: [
          { id: 'tool', toolName: 'mock', arguments: {}, status: 'waiting_confirm' },
        ] },
      ],
    }
    persisted.state = { conversations: [legacy], activeConversationId: legacy.id, defaultMode: 'planning' }
    await useAgentStore.persist.rehydrate()
    expect(useAgentStore.getState().getActiveConversation()).toMatchObject({
      id: legacy.id, status: 'cancelled', events: [
        { id: 'u', type: 'user', content: '审稿' },
        { id: 'a', type: 'assistant', content: '请确认' },
        { id: 'tool', type: 'tool', toolCall: { status: 'failed' } },
        { type: 'error' },
      ],
    })
  })

  it('does not persist a cold empty store over stored history while hydration is pending', async () => {
    let finishRead!: (value: unknown) => void
    persisted.load = new Promise(resolve => { finishRead = resolve })
    const hydrating = useAgentStore.persist.rehydrate()
    useAgentStore.getState().setShowStoryHistory(true)
    expect(persisted.writes).toHaveLength(0)
    const events = Array.from({ length: 140 }, (_, index) => ({
      id: String(index), turnId: String(index), type: 'assistant', content: '旧事件' + index, createdAt: 1,
    }))
    finishRead({ conversations: [{
      id: 'saved-long', projectPath: firstBook, title: '长会话', events,
      mode: 'planning', modelId: null, createdAt: 1, updatedAt: 1, status: 'done',
    }], activeConversationId: 'saved-long', defaultMode: 'fast' })
    await hydrating
    expect(useAgentStore.getState().getActiveConversation()?.events).toHaveLength(140)
    expect(persisted.writes).toHaveLength(1)
    expect(persisted.writes[0]).toMatchObject({ state: { conversations: [{ id: 'saved-long' }] } })
  })
})
