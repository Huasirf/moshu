export type AuthorJobIntent = 'chat' | 'reference' | 'lesson' | 'sample'
export type AuthorJobStatus = 'queued' | 'running' | 'waiting_input' | 'cancelling' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
export type AuthorJobEventType = 'user' | 'assistant' | 'tool' | 'status' | 'error'
export type AuthorLessonStage = 'learn' | 'transfer-1' | 'transfer-2'

export interface AuthorJobRequest {
  requestId: string
  authorId: string
  conversationId: string
  intent: AuthorJobIntent
  input: string
  attachmentIds?: string[]
  retryOf?: string | null
  lessonId?: string | null
  lessonStage?: AuthorLessonStage | null
}

export interface AuthorJob extends AuthorJobRequest {
  id: string
  modelId: string | null
  attachmentIds: string[]
  retryOf: string | null
  status: AuthorJobStatus
  createdAt: number
  updatedAt: number
}

export interface AuthorJobEvent {
  jobId: string
  sequence: number
  type: AuthorJobEventType
  data: string
  createdAt: number
}

export interface AuthorStudioStatus {
  authorId: string
  proseModelId?: string | null
  modelId: string | null
  modelName: string | null
  plugins: Array<{
    id: string
    version?: string
    status: 'available' | 'disabled' | 'degraded' | 'failed'
    detail?: string
  }>
}

export interface AuthorMemoryDraft {
  title: string
  text: string
  kind: 'technique' | 'preference' | 'knowledge' | 'experience' | 'perspective'
  source?: string
  useWhen?: string
  counterexample?: string
}

export interface AuthorMemoryEntry extends AuthorMemoryDraft {
  id: string
  sourceRef?: string
  style?: AuthorStyleEvidence
  status: 'candidate' | 'active' | 'disabled' | 'deleted'
  revision: number
  createdAt: number
  updatedAt: number
}

export interface AuthorStyleEvidence {
  experienceEvidence?: Array<{ sourceId: string; noteId: string; revision: number; locator: string }>
  evidence: Array<{ locator: string; observation: string; relation: 'supports' | 'exception' | 'conflict' }>
  examplePairs: Array<{ context: string; good: string; bad: string; why: string }>
  readingPractice?: {
    favorite: string
    why: string
    technique: string
    boundary: string
    imitation: string
    outcome: string
    quote?: string
    locator?: string
    sourceId?: string
    tags?: string[]
  }
  verification: 'single' | 'corroborated' | 'preference'
  sceneTags: string[]
  expectedEffect: string
}

export interface AuthorMemoryReviewItem {
  id: string
  expectedRevision: number
  decision: 'approve' | 'reject'
  patch?: Partial<Pick<AuthorMemoryDraft, 'title' | 'text' | 'useWhen' | 'counterexample'>>
}

export interface AuthorMemoryBatchRequest {
  requestId: string
  projectPath?: string
  items: AuthorMemoryReviewItem[]
}

export interface AuthorMemoryBatchResult {
  items: Array<{
    id: string
    status: 'approved' | 'rejected' | 'already_processed' | 'conflict' | 'missing' | 'blocked'
    code?: string
  }>
}

export interface AuthorLessonFeedbackInput {
  requestId: string
  attemptId: string
  responseHash: string
  feedback: string
  selection?: { start: number; end: number }
}

export interface AuthorLessonFeedback extends AuthorLessonFeedbackInput {
  lessonVersion: number
  candidateId: string | null
  createdAt: number
}

export interface AuthorLessonAttempt {
  answer: string
  responseHash: string
  feedback: AuthorLessonFeedback[]
}

export interface AuthorStyleTrialReviewRequest {
  id: string
  expectedRevision: number
  projectPath?: string
  decision: 'approve' | 'reject'
}

export interface AuthorStyleTrialReviewResult {
  decision: 'approve' | 'reject'
  repeated: boolean
  formal: AuthorMemoryEntry | null
}

export interface AuthorMemoryMutation {
  scope: 'author'
  projectPath?: string
  id: string
  expectedRevision: number
  action: 'accept' | 'enable' | 'disable' | 'delete' | 'revise'
  title?: string
  text?: string
  reason?: string
}

export interface AuthorMemoryHistoryRequest {
  id: string
  projectPath?: string
  beforeRevision?: number
  limit?: number
}

export interface AuthorMemoryRestoreRequest {
  id: string
  projectPath?: string
  expectedRevision: number
  fromRevision: number
}

export interface AuthorMemoryHistoryPage {
  items: Array<{
    revision: number
    action: 'propose' | 'approve' | 'enable' | 'disable' | 'delete' | 'edit' | 'restore'
    at: number
    reason: string | null
    restoredFromRevision: number | null
    snapshot: {
      title: string
      text: string
      kind: AuthorMemoryDraft['kind']
      sourceLabel: string
      sourceRef: string | null
      useWhen: string | null
      counterexample: string | null
      style?: AuthorStyleEvidence
      status: 'candidate' | 'effective' | 'disabled'
    } | null
  }>
  nextBeforeRevision: number | null
}

export interface AuthorReferenceDraft {
  kind: 'style' | 'fiction' | 'reality'
  title: string
  abstract: string
  source: string
  coverage: string
  locator: string
  certainty: 'verified' | 'reported' | 'fictional' | 'unknown'
}

export interface AuthorReferenceEntry extends AuthorReferenceDraft {
  id: string
  createdAt: number
  status?: 'candidate' | 'active'
}

export interface AuthorReferenceEdit {
  id: string
  expectedTitle: string
  expectedAbstract: string
  title: string
  abstract: string
}
