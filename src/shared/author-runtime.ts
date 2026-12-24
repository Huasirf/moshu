export type AuthorWebAccess = 'off' | 'link_only' | 'search' | 'scheduled'
export type AuthorConversationWebAccess = Exclude<AuthorWebAccess, 'scheduled'>
export type AuthorRuntimeSource = 'web' | 'bilibili'
export type AuthorSearchProvider = 'auto' | 'bocha' | 'brave'

export interface AuthorRuntimeSettings {
  revision: number
  webAccess: AuthorWebAccess
  /** Access granted to the author's foreground conversation. Disabled for legacy configs. */
  conversationWebAccess?: AuthorConversationWebAccess
  conversationOutsideWindow?: boolean
  sources: AuthorRuntimeSource[]
  dailyLimit: number
  maxQueries: number
  maxSources: number
  timeoutSeconds: number
  timeZone: string
  windowStart: string
  windowEnd: string
  maxVideoFrames: number
  searchProvider?: AuthorSearchProvider
}

export interface AuthorRuntimePatch {
  expectedRevision: number
  settings: Omit<AuthorRuntimeSettings, 'revision'>
}

export interface AuthorRuntimePlugin {
  id: string
  version: string
  status: 'available' | 'disabled' | 'degraded' | 'failed' | 'not_configured'
  capabilities: string[]
  dependencies: string[]
  checkedAt: number | null
  lastSuccessAt: number | null
  errorCode: string | null
}

export interface AuthorRuntimeState {
  settings: AuthorRuntimeSettings
  plugins: AuthorRuntimePlugin[]
  quotaUsed: number
  searchBudget?: { provider: 'bocha'; used: number; limit: number }
}

export interface AuthorRuntimeActivity {
  id: number
  pluginId: string
  action: string
  status: 'running' | 'ok' | 'partial' | 'failed' | 'blocked'
  at: number
  durationMs: number
  host: string | null
  code: string | null
  readCount: number
  unreadCount: number
  researchRunId?: string | null
  conversationJobId?: string | null
  stepKey?: string | null
}

export const AUTHOR_RUNTIME_LIMITS = {
  dailyLimit: [1, 100],
  maxQueries: [1, 3],
  maxSources: [1, 5],
  timeoutSeconds: [5, 120],
  maxVideoFrames: [0, 12],
} as const
