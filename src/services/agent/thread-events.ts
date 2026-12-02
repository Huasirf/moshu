import type { ToolCallInfo } from './agent-engine'
import type { ToolArtifact } from './tool-registry'

interface EventIdentity {
  id: string
  turnId: string
  createdAt: number
}

interface EventContents {
  user: { content: string; queued?: boolean; cancelled?: boolean }
  assistant: { content: string }
  error: { content: string }
  tool: { toolCall: ToolCallInfo }
  approval: { toolCall: ToolCallInfo }
  artifact: { artifact: ToolArtifact }
}

export type AgentEvent = {
  [Type in keyof EventContents]: EventIdentity & { type: Type } & EventContents[Type]
}[keyof EventContents]

export type AgentThreadStatus = 'queued' | 'running' | 'waiting_approval' | 'done' | 'failed' | 'cancelled'

export interface LegacyAgentMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  createdAt: number
  toolCalls?: ToolCallInfo[]
  artifacts?: ToolArtifact[]
}

export function restoreThreadEvents(messages: LegacyAgentMessage[]): AgentEvent[] {
  let turnId = ''
  return messages.flatMap((message): AgentEvent[] => {
    const { id, role, content, createdAt } = message
    if (role === 'system') return []
    if (role === 'user') turnId = id
    const identity = { turnId: turnId || id, createdAt }
    return [
      ...(content ? [{ ...identity, id, type: role, content }] : []),
      ...(message.toolCalls ?? []).map((toolCall): AgentEvent => ({ ...identity, id: toolCall.id, type: 'tool', toolCall })),
      ...(message.artifacts ?? []).map((artifact, index): AgentEvent => ({ ...identity, id: `${id}:artifact:${index}`, type: 'artifact', artifact })),
    ]
  })
}

export function putThreadEvent(events: AgentEvent[], event: AgentEvent): AgentEvent[] {
  const index = events.findIndex(item => item.id === event.id)
  if (index === -1) {
    const last = events.at(-1)
    return last?.type === 'user' && last.queued && last.turnId !== event.turnId
      ? [...events.slice(0, -1), event, last]
      : [...events, event]
  }
  const next = events.slice()
  next[index] = event
  return next
}

export function recoverInterruptedEvents(events: AgentEvent[], reason: string): AgentEvent[] {
  return events.map(event => {
    if (event.type === 'user' && event.queued) return { ...event, queued: false, cancelled: true }
    if (event.type !== 'tool' && event.type !== 'approval') return event
    const { toolCall } = event
    if (event.type === 'tool' && (toolCall.status === 'completed' || toolCall.status === 'failed')) return event
    return { ...event, type: 'tool', toolCall: { ...toolCall, status: 'failed', error: reason } }
  })
}
