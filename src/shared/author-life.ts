import type { AuthorActivityEventDraft, ResearchDanmakuReceipt, ResearchHotCommentsReceipt, ResearchModelInput, ResearchSubtitleReceipt } from './author-research'
import type { ResearchMediaReceipt } from './author-media-connector'

export interface AuthorWakeInput {
  requestId: string
  mode?: 'available' | 'reflection'
  outsideWindow?: boolean
  topic?: string
  trigger?: 'manual' | 'schedule'
}

export interface AuthorWakeResult {
  status: 'started' | 'waiting' | 'unavailable' | 'busy'
  activityId?: string
  code?: string
}

export interface AuthorWakeSettings {
  revision: number
  manualEnabled: boolean
  manualOutsideWindow: boolean
  manualMode: 'available' | 'reflection'
  waitMinutes: number
  appointmentsEnabled: boolean
}

export type AuthorWakeRunStatus = 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'expired'

export interface AuthorWakeRun {
  requestId: string
  appointmentId?: string
  createdAt: number
  expiresAt: number
  updatedAt: number
  status: AuthorWakeRunStatus
  activityId?: string
  code?: string
}

export interface AuthorWakeState {
  settings: AuthorWakeSettings
  recent: AuthorWakeRun[]
  automaticEnabled: boolean
  ready: boolean
  timeZone: string
}

export interface AuthorAppointmentKey {
  id: string
  revision: number
}

export interface AuthorAppointmentInput {
  id?: string
  revision?: number
  title: string
  at: number
}

export interface AuthorAppointment extends AuthorAppointmentKey {
  title: string
  at: number
  status: 'planned' | AuthorWakeRunStatus
  activityId?: string
  code?: string
}

export interface AuthorVisitCursor {
  at: number
  activityId: string
  seq: number
}

export interface AuthorVisitQuery {
  before?: AuthorVisitCursor
  limit?: number
  activityId?: string
  kind?: 'web' | 'bilibili' | 'reading'
  text?: string
}

export interface AuthorVisit extends AuthorVisitCursor {
  kind: NonNullable<AuthorVisitQuery['kind']>
  title: string
  url?: string
  sourceId?: string
  locator?: string
  subtitle?: ResearchSubtitleReceipt
  danmaku?: ResearchDanmakuReceipt
  hotComments?: ResearchHotCommentsReceipt
  media?: ResearchMediaReceipt[]
  discovery?: Pick<Extract<AuthorActivityEventDraft, { type: 'discovered' }>, 'origin' | 'fromUrl'>
  coverage?: 'ok' | 'partial' | 'failed'
  locators: string[]
  model?: {
    name?: string
    requestedAt: number
    returnedAt?: number
    locators: string[]
    fragmentCount: number
    inputs?: ResearchModelInput[]
  }
  notes: Array<{ id: string; title: string; text: string; locator?: string }>
}

export interface AuthorVisitPage {
  items: AuthorVisit[]
  nextBefore: AuthorVisitCursor | null
}

export interface AuthorDiarySettings {
  revision: number
  time: string
  visible: boolean
}

export interface AuthorDiaryEntry {
  day: string
  status: 'pending' | 'writing' | 'written'
  writtenAt: number | null
  text: string | null
  model: string | null
  code: string | null
  revision: number
}

export interface AuthorDiaryQuery {
  before?: string
  limit?: number
}

export interface AuthorDiaryPage {
  timeZone: string
  today: string
  enabled: boolean
  ready: boolean
  settings: AuthorDiarySettings
  entries: AuthorDiaryEntry[]
  nextBefore: string | null
}

export interface AuthorDiaryWriteInput {
  day?: string
}

export interface AuthorLifeReplyInput {
  eventId: string
  requestId: string
  text: string
}
