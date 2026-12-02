import type {
  AuthorApprovedWorkProposal, AuthorConversationEvent, AuthorConversationPage, AuthorConversationPageQuery,
  AuthorInboxReminderChange,
} from '../../src/shared/author-conversation'
import type { AuthorConversationRepository } from '../repositories/author-conversation-repository'
import { AuthorConversationProposals } from './author-conversation-proposals'

interface AuthorConversationOptions {
  timeZone: () => string
  generate: (system: string, input: string, signal: AbortSignal) => Promise<{ text: string; model: string }>
  notify: (id: string, reminder?: boolean) => void
  canRemind: () => boolean
  conversation: () => AuthorConversationRepository
  shelf: () => import('../repositories/author-shelf-repository').AuthorShelfRepository
  now?: () => number
}

export class AuthorConversationService {
  private readonly proposals: AuthorConversationProposals
  private readonly timer: ReturnType<typeof setInterval>
  private closed = false
  private suspended = false

  constructor(private readonly options: AuthorConversationOptions) {
    this.proposals = new AuthorConversationProposals(options)
    this.timer = setInterval(() => this.tick(), 60_000)
    this.timer.unref()
  }

  page(query?: AuthorConversationPageQuery): AuthorConversationPage {
    this.ensureOpen()
    this.options.conversation().importLegacy()
    return this.options.conversation().page(query, this.now())
  }

  reminder(input: AuthorInboxReminderChange): AuthorConversationEvent {
    this.ensureOpen()
    const result = this.options.conversation().reminder(input, this.now())
    if (input.action === 'remind') this.options.notify(input.eventId, true)
    return result
  }

  startProposal(input: Parameters<AuthorConversationProposals['start']>[0]) {
    this.ensureOpen()
    return this.proposals.start(input)
  }

  approveProposal(input: Parameters<AuthorConversationProposals['approve']>[0]) {
    this.ensureOpen()
    return this.proposals.approve(input)
  }

  approvedWork(requestId: string): AuthorApprovedWorkProposal | null {
    this.ensureOpen()
    return this.proposals.approvedWork(requestId)
  }

  approvedWorkForProject(requestId: string) {
    return this.approvedWork(requestId)
  }

  lifecycle(input: { suspended?: boolean }) {
    if (input.suspended !== undefined) this.suspended = input.suspended
    if (!this.suspended) this.tick()
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    this.proposals.close()
  }

  private tick() {
    if (this.closed || this.suspended || !this.options.canRemind()) return
    try {
      const event = this.options.conversation().dueReminder(this.now())
      if (event) this.options.notify(event.id, true)
    } catch { console.warn('[AuthorConversation] Reminder scheduler unavailable') }
  }

  private ensureOpen() {
    if (this.closed) throw new Error('AUTHOR_CONVERSATION_CLOSED')
  }

  private now() { return this.options.now?.() ?? Date.now() }
}
