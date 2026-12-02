import type { AgentConversation, AgentMode } from '../stores/agent-store'
import type { AgentEvent } from '../services/agent/thread-events'

export interface SavedThreads {
  conversations: AgentConversation[]
  activeConversationId: string | null
  activeByProject: Record<string, string>
  defaultMode: AgentMode
}

export interface ThreadStoragePatch {
  settings?: Omit<SavedThreads, 'conversations'>
  remove: string[]
  threads: {
    header: Omit<AgentConversation, 'events'>
    events: { index: number; event: AgentEvent }[]
    remove: string[]
  }[]
}
