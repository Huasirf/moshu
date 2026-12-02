export type AuthorQuotaResource = 'search' | 'video' | 'reading' | 'model'
export type AuthorRequestResource = 'book' | 'work' | 'budget' | AuthorQuotaResource
export type AuthorRequestStatus = 'pending' | 'granted' | 'declined' | 'expired' | 'withdrawn'

export interface AuthorBookRequestInput {
  id: string
  expectedRevision: number
  itemId: string
  usage: import('./author-experience').SourceUse
}

export interface AuthorConversationEvidence {
  sourceId?: string
  noteId?: string
  referenceId?: string
  revision?: number
  locator?: string
}

export interface AuthorResourceRequestItemDraft {
  resource: AuthorRequestResource
  quantity?: number
  target?: string
  budgetResource?: AuthorQuotaResource
}

export interface AuthorResourceRequestDraft {
  purposeKey: string
  items: AuthorResourceRequestItemDraft[]
  expiresAt?: number
}

export interface AuthorResourceRequestItem extends AuthorResourceRequestItemDraft {
  id: string
  quantity: number
  decision: 'pending' | 'granted' | 'declined'
  remaining: number
  sourceId?: string
  workId?: string
  chapterCount?: number
}

export interface AuthorResourceRequest {
  id: string
  purposeKey: string
  day: string
  revision: number
  status: AuthorRequestStatus
  items: AuthorResourceRequestItem[]
  expiresAt: number
  resolvedAt: number | null
}

export interface AuthorConversationEvent {
  id: string
  threadId: string
  sequence: number
  kind: 'observation' | 'request' | 'question' | 'report' | 'reply'
  sender: 'author' | 'owner'
  text: string
  topic?: string
  evidence: AuthorConversationEvidence[]
  activityId?: string
  replyToEventId?: string
  createdAt: number
  readAt: number | null
  removed?: boolean
  answered?: boolean
  request?: AuthorResourceRequest
  reminder?: AuthorInboxReminder
  replies?: Array<Pick<AuthorConversationEvent, 'id' | 'text' | 'createdAt'>>
}

export interface AuthorConversationAppend {
  key: string
  kind: AuthorConversationEvent['kind']
  text: string
  topic?: string
  evidence?: AuthorConversationEvidence[]
  activityId?: string
  replyToEventId?: string
  request?: AuthorResourceRequestDraft
  at?: number
  timeZone?: string
}

export interface AuthorConversationPageQuery {
  beforeSequence?: number
  limit?: number
  inbox?: AuthorInboxMode
}

export interface AuthorConversationPage {
  threadId: string
  events: AuthorConversationEvent[]
  nextBeforeSequence: number | null
  unread: number
  pending?: number
}

export interface AuthorResourceRequestDecision {
  id: string
  expectedRevision: number
  decision: 'grant' | 'decline' | 'withdraw'
  itemIds?: string[]
  neverAskAgain?: boolean
}

export type AuthorInboxMode = 'all' | 'pending' | 'snoozed' | 'request' | 'question' | 'report' | 'observation'

export interface AuthorInboxReminder {
  remindAt: number | null
  lastRemindedAt: number | null
  dismissed: boolean
  canRemind: boolean
  reminderCount: number
}

export interface AuthorInboxReminderChange {
  eventId: string
  action: 'later' | 'remind' | 'dismiss' | 'resume'
  delayMinutes?: 15 | 60 | 240 | 1440
}

export interface AuthorProposalStart {
  requestId: string
  kind: 'work' | 'budget'
  topic: string
  budgetResource?: AuthorQuotaResource
  quantity?: number
  activityId?: string
}

export interface AuthorProposalApprove {
  id: string
  expectedRevision: number
  itemId: string
}

export interface AuthorApprovedWorkProposal {
  requestId: string
  workId: string
  title: string
  sample: string
  chapterCount: number
  status: 'approved'
}

export interface AuthorConversationInvokeChannels {
  'author-core:inbox-reminder': { args: [input: AuthorInboxReminderChange]; return: AuthorConversationEvent }
  'author-core:proposal-start': { args: [input: AuthorProposalStart]; return: AuthorConversationEvent | null }
  'author-core:proposal-approve': { args: [input: AuthorProposalApprove]; return: AuthorConversationEvent }
  'author-core:proposal-project': { args: [requestId: string]; return: { path: string } | null }
}

export const authorConversationInvokeChannels = [
  'author-core:inbox-reminder', 'author-core:proposal-start', 'author-core:proposal-approve',
  'author-core:proposal-project',
] as const satisfies readonly (keyof AuthorConversationInvokeChannels)[]
