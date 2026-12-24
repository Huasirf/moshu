import type { LearningKind } from './author-learning'

export const EXPERIENCE_CAPABILITY = 'plan.scene.experience'
export type SourceUse = 'private' | 'trial' | 'writing'

export interface ReadingScheduleRun {
  day: string
  ordinal?: number
  startedAt?: number
  finishedAt?: number
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  reason?: string
}

export interface ReadingBatch {
  requestId: string
  sourceId: string
  inputDigest: string
  startOrdinal: number
  count: number
  completedCount: number
  attempt: number
  status: 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled'
  reason?: string
}

export interface ReadingBook {
  id: string
  title: string
  usage: SourceUse
  revision: number
  startOrdinal: number
  nextOrdinal: number
  endOrdinal: number
  state: 'ready' | 'reading' | 'paused' | 'completed' | 'needs_source'
  pendingRepairs?: number
  chapterTitle?: string
  scheduled?: boolean
  lastScheduledRun?: ReadingScheduleRun
}

/** A durable reading goal layered over a source. A trial never changes the
 * source's full range, so a later full-book plan can continue from the same
 * bookmark without importing the TXT again. */
export type ReadingPlanKind = 'trial12' | 'full'
export type ReadingPlanStatus = 'ready' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
export interface ReadingPlan {
  id: string
  sourceId: string
  kind: ReadingPlanKind
  startOrdinal: number
  targetOrdinal: number
  progressOrdinal: number
  status: ReadingPlanStatus
  revision: number
  createdAt: number
  updatedAt: number
  error?: string
}
export type ReadingPlanCreate = { sourceId: string; kind: ReadingPlanKind }
export type ReadingPlanMutation = { id: string; expectedRevision: number }

export interface ReadingPreview {
  token: string
  title: string
  previouslyRemoved?: boolean
  chapters: { title: string; startOrdinal: number; endOrdinal: number }[]
}

export interface ReadingEvidence {
  ordinal: number
  chapterTitle: string
  start: number
  end: number
  startLine: number
  endLine: number
  quote: string
}

export interface ReadingCraftPractice {
  favorite: string
  why: string
  technique: string
  boundary: string
  imitation: string
  outcome: string
  tags?: string[]
}

export interface ReadingRevisit extends ReadingEvidence {
  verdict: 'supports' | 'revises' | 'reopens'
  summary: string
}

export interface ExperienceNote {
  id: string
  revision: number
  sourceId: string
  ordinal: number
  notice: string
  reaction?: string
  question?: string
  resolution?: string
  start: number
  end: number
  startLine: number
  endLine: number
  chapterTitle?: string
  feedback?: string
  learning?: { kind: LearningKind; code: string }
  experience?: { situation: string; choice: string; consequence: string; tags: string[] }
  resolvedAt?: { ordinal: number; start: number; end: number; chapterTitle: string }
  evidence?: ReadingEvidence
  craft?: ReadingCraftPractice
  revisits?: ReadingRevisit[]
  clueTerms?: string[]
  share?: string
}

export type ReadingMutation = { sourceId: string; expectedRevision: number }
export type ReadingStep = ReadingMutation & { requestId: string }
export type ReadingBatchStep = ReadingStep & { units?: number }
export type ReadingBatchResult = { requestId: string; readCount: number; targetCount: number; nextOrdinal: number;
  state: ReadingBook['state']; batch: ReadingBatch['status'] }
export type ReadingEnroll = { token: string; startOrdinal: number; endOrdinal: number; usage: SourceUse; extend?: boolean; scheduled?: boolean; reenrollRemoved?: boolean }
export type ExperienceFeedback = { id: string; expectedRevision: number; text: string; requestId: string; proposePreference?: boolean }

export interface ExperienceScene {
  id: string
  goal: string
  viewpoint?: string
  visibleFacts?: string[]
  endingBoundary?: string
  kind?: string
}

export interface ExperiencePlanInput {
  snapshotId: string
  executionId?: string
  chapterNumber: number
  recall: boolean
  scenes: ExperienceScene[]
  purpose?: 'outline' | 'draft'
}

export type ExperienceVersion = { id: string; revision: number }
export type ExperienceChoice = { sceneId: string; actions: string[]; experienceIds: string[] }

export interface ExperiencePlan {
  runId: string
  status: 'ready' | 'empty' | 'disabled'
  choices: ExperienceChoice[]
  presented: ExperienceVersion[]
}

export interface ExperienceProjection {
  runId: string
  sceneIds: string[]
  stage?: 'prose' | 'continuation' | 'compression'
}

export type WritingMaterialRef = { type: string; id: string; label: string }
export interface ExperienceProseReceipt {
  stage: NonNullable<ExperienceProjection['stage']>
  sceneIds: string[]
  viaChoice: string[]
  materials?: WritingMaterialRef[]
  referenceIds?: string[]
  /** Owner directives delivered to this model call. */
  guidance?: ExperienceVersion[]
}

export interface ExperienceReceipt {
  protocolVersion: 1
  runId: string
  snapshotId: string
  status: ExperiencePlan['status']
  outlineDigest: string
  presented: ExperienceVersion[]
  adopted: ExperienceVersion[]
  /** Owner directives delivered to the planner. */
  guidance?: ExperienceVersion[]
  prose: ExperienceProseReceipt[]
}
