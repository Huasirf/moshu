import type { SourceUse } from './author-experience'

export type LearningOrigin = 'txt' | 'web' | 'bilibili' | 'style' | 'lesson' | 'habit'
export type LearningKind = 'observation' | 'experience' | 'counterexample' | 'impression' | 'habit'
export type LearningOutcome = 'admit' | 'admit_as_counterexample' | 'defer' | 'discard'

export interface LearningProposal {
  sourceId: string
  origin: LearningOrigin
  locator: string
  usage: SourceUse
  verified: boolean
  observation: string
  reason?: string
  kind?: LearningKind
  inference?: boolean
  evidenceSourceIds?: string[]
  conflict?: boolean
  useWhen?: string
  exception?: string
}

export interface LearningAssessment {
  outcome: LearningOutcome
  code: string
  kind: LearningKind
  reason: string
}

export interface LearningDecision extends LearningAssessment {
  id: number
  sourceId: string | null
  locator: string | null
  origin: LearningOrigin
  usage: SourceUse
  targetId: string | null
  targetRevision: number | null
  createdAt: number
  version: number
}

export interface LearningDecisionQuery {
  cursor?: number
  limit?: number
  sourceId?: string
}

export interface LearningDecisionPage {
  items: LearningDecision[]
  nextCursor: number | null
}

export type OwnerDirectiveScope = 'author' | 'book' | 'chapter' | 'task'

export interface OwnerDirectiveContext {
  bookId?: string | null
  chapterNumber?: number
  taskId?: string
}

export interface OwnerDirective extends OwnerDirectiveContext {
  id: string
  revision: number
  messageId: string
  quote: string
  guidance: string
  topic: string
  scope: OwnerDirectiveScope
  active: boolean
  at: number
  supersedes: string | null
}

export interface OwnerDirectiveCapture extends OwnerDirectiveContext {
  messageId: string
  text: string
}

export interface OwnerDirectiveChange extends OwnerDirectiveContext {
  id: string
  expectedRevision: number
  requestId: string
  action: 'disable' | 'scope'
  scope?: OwnerDirectiveScope
}
