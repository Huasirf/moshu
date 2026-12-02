export interface AuthorGrowthProfile {
  revision: number
  values: string[]
  interests: string[]
  diaryEnabled: boolean
  mailEnabled: boolean
  desktopMailEnabled?: boolean
  proactiveDailyLimit?: number
  proactiveQuietHours?: number
  autoCollectHosts?: string[]
  autoCollectDailyLimit?: number
}

export interface AuthorGrowthExperienceEvidence {
  sourceId: string
  noteId: string
  revision: number
  locator: string
}

export interface AuthorGrowthObservation {
  topic: string
  text: string
  referenceIds: string[]
  experienceEvidence?: AuthorGrowthExperienceEvidence[]
}

export interface AuthorGrowthState {
  profile: AuthorGrowthProfile
  diary: Array<{ id: string; day: string; entries: AuthorGrowthObservation[] }>
  inbox: Array<AuthorGrowthObservation & { id: string; createdAt: number; readAt: number | null }>
  progress?: { stage: 'calibrate' | 'test' | 'explore' | 'stable'; feedbackCount: number; observations: number;
    transferCount: number; published: boolean }
}
