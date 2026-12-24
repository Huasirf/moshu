import type { AuthorRuntimeSettings } from './author-runtime'
import type { ResearchMediaReceipt, VideoDiscoveryOrigin } from './author-media-connector'
import type { ReadingCraftPractice, ExperienceNote } from './author-experience'

export type ResearchKind = 'fixed' | 'autonomous'
export type ResearchMedium = 'web' | 'bilibili' | 'alternate'

export const AUTONOMOUS_RESEARCH_LIMITS = {
  interests: 8,
  queriesPerDay: 1,
  sourcesPerRun: 3,
  queriesPerMonth: 60,
} as const

export const AUTHOR_AUTONOMY_QUOTA_MAX = 1000

export interface ResearchScheduleDraft {
  id?: string
  expectedRevision?: number
  topic: string
  dailyTime: string
  enabled: boolean
  kind?: ResearchKind
  interests?: string[]
  medium?: ResearchMedium
  useBilibiliAccount?: boolean
}

export interface ResearchSchedule extends ResearchScheduleDraft {
  id: string
  kind: ResearchKind
  interests: string[]
  revision: number
  nextAt: number | null
}

export interface ResearchFinding {
  sourceId: string
  sourceUrl: string
  locator: string
  coverage: 'ok' | 'partial'
  observation: string
  writingUse?: string
  question?: string
  reportNext?: string
  category?: 'favorite_plot' | 'expression' | 'technique'
  evidenceVerified?: boolean
  craft?: ReadingCraftPractice
  craftQuote?: string
  craftEvidence?: ExperienceNote['evidence']
  evidenceKind?: 'bilibili_subtitle' | 'bilibili_danmaku' | 'bilibili_hot_comment' | 'bilibili_frame' | 'bilibili_audio'
}

export interface ResearchSubtitleReceipt {
  bvid: string
  part: number
  cid?: number
  language?: string
  kind?: 'manual' | 'ai' | 'unknown'
  cueCount: number
  fetchedCueCount?: number
  startMs?: number
  endMs?: number
  code?: string
}

export interface ResearchDanmakuReceipt {
  status: 'partial' | 'empty' | 'unavailable'
  part: number
  cid?: number
  fetchedCount: number
  retainedCount: number
  startMs?: number
  endMs?: number
  code?: string
}

export interface ResearchHotCommentsReceipt {
  status: 'partial' | 'empty' | 'unavailable'
  fetchedCount: number
  retainedCount: number
  code?: string
  comments?: Array<{ locator: string; replyId: string; rootId?: string }>
  nestedCode?: string
}

export interface ResearchModelInput {
  kind: 'web' | NonNullable<ResearchFinding['evidenceKind']>
  fragmentCount: number
  locators: string[]
  excerpts?: Array<{ locator: string; text: string }>
}

export interface ResearchSourceReceipt {
  sourceUrl: string
  title?: string
  coverage: 'ok' | 'partial'
  locators: string[]
  subtitle?: ResearchSubtitleReceipt
  danmaku?: ResearchDanmakuReceipt
  hotComments?: ResearchHotCommentsReceipt
  media?: ResearchMediaReceipt
}

export interface ResearchReceipt {
  id: string
  scheduleId: string | null
  topic: string
  kind: ResearchKind
  medium?: Exclude<ResearchMedium, 'alternate'>
  status: 'running' | 'completed' | 'failed' | 'partial' | 'cancelled' | 'interrupted' | 'skipped'
  at: number
  readCount: number
  unreadCount: number
  code: string | null
  referenceIds: string[]
  findings: ResearchFinding[]
  sources: ResearchSourceReceipt[]
}

export interface AuthorResearchState {
  settings: Pick<AuthorRuntimeSettings, 'webAccess' | 'timeZone' | 'windowStart' | 'windowEnd'> & { sources?: AuthorRuntimeSettings['sources'] }
  schedules: ResearchSchedule[]
  receipts: ResearchReceipt[]
  autonomousBudget?: {
    queriesToday: number
    queriesThisMonth: number
  }
}

export interface AuthorAutonomyPolicy {
  revision: number
  enabled: boolean
  readBooks: boolean
  searchWeb: boolean
  watchBilibili: boolean
  useBilibiliAccount: boolean
  readDanmaku?: boolean
  readHotComments?: boolean
  dailyTasks: number
  dailyReadingUnits: number
  dailyVideos: number
  dailyModelCalls: number
  videoQueue: string[]
}

export interface AuthorAutonomyPatch {
  expectedRevision: number
  policy: Omit<AuthorAutonomyPolicy, 'revision'>
}

export type AuthorActivityKind = 'reading' | 'web' | 'bilibili' | 'reflection' | 'mail' | 'writing'
export type AuthorActivityTrigger = 'manual' | 'schedule' | 'free' | 'author'
export type AuthorActivityStatus = ResearchReceipt['status']

export type AuthorFreeActivityAction = 'reading' | 'bilibili' | 'web' | 'reflection' | 'writing' | 'mail' | 'rest'

export interface AuthorFreeActivityChoiceInput {
  choices: AuthorFreeActivityAction[]
  topic: string
  interests: string[]
}

export interface AuthorActivitySummary {
  id: string
  at: number
  finishedAt: number | null
  kind: AuthorActivityKind
  trigger: AuthorActivityTrigger
  title: string
  status: AuthorActivityStatus
  code: string | null
}

export type AuthorActivityEventDraft =
  | { type: 'decision'; reason: string }
  | { type: 'reflection'; text: string; model?: string }
  | { type: 'query'; query: string; provider: 'bocha' | 'brave' }
  | { type: 'discovered'; url: string; origin?: VideoDiscoveryOrigin | 'page' | 'provided'; fromUrl?: string }
  | { type: 'open'; url: string }
  | { type: 'source'; url: string; coverage: 'ok' | 'partial' | 'failed'; locators: string[];
      subtitle?: ResearchSubtitleReceipt; danmaku?: ResearchDanmakuReceipt; hotComments?: ResearchHotCommentsReceipt;
      media?: ResearchMediaReceipt; code?: string; title?: string; visitUrl?: string }
  | { type: 'model'; phase: 'requested' | 'returned'; name?: string; url: string; locators: string[]; fragmentCount: number;
      inputs?: ResearchModelInput[] }
  | { type: 'reading'; sourceId: string; title: string; ordinal: number; chapterTitle?: string; locator?: string; noteIds?: string[] }
  | { type: 'saved'; ids: string[]; skipped?: number }
  | { type: 'learning'; id: string; result: string; reason?: string }
  | { type: 'message'; id: string }
  | { type: 'used'; projectId: string; draftId: string; ids: string[] }

export type AuthorActivityEvent = AuthorActivityEventDraft & { seq: number; at: number }

export interface AuthorActivityQuery {
  before?: { at: number; id: string }
  limit?: number
  kind?: AuthorActivityKind
  status?: AuthorActivityStatus
  text?: string
}

export interface AuthorActivityPage {
  items: AuthorActivitySummary[]
  nextBefore: AuthorActivityQuery['before'] | null
}

export interface AuthorActivityDetail extends AuthorActivitySummary {
  events: AuthorActivityEvent[]
}

export type AuthorAutonomyUsage = Record<'tasks' | 'readingUnits' | 'videos' | 'modelCalls', number>

export interface AuthorAutonomyState {
  policy: AuthorAutonomyPolicy
  online: boolean
  suspended: boolean
  activeId: string | null
  nextAt: number | null
  day: string
  used: AuthorAutonomyUsage
  searchBudget: NonNullable<AuthorResearchState['autonomousBudget']>
}
