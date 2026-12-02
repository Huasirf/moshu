export const AUTHOR_MEDIA_CONNECTOR_CHANNELS = [
  'author-media:state',
  'author-media:settings',
  'author-media:probe',
  'author-media:study',
  'author-connector:save',
  'author-connector:remove',
  'author-connector:probe',
  'author-connector:deliver',
  'author-connector:receive',
  'author-connector:group-replies',
  'author-connector:bilibili-publish',
  'author-connector:bilibili-authorize',
] as const

export type VideoDiscoveryOrigin = 'home' | 'search' | 'related'
export interface VideoDiscoveryInput {
  origin: VideoDiscoveryOrigin
  topic?: string
  bvid?: string
}
export interface VideoDiscoveryResult {
  origin: VideoDiscoveryOrigin
  urls: string[]
  code?: string
}

export interface AuthorMediaSettings {
  revision: number
  discoverBilibili: boolean
  readVideoFrames: boolean
  audioModel: string
  visionModelId?: string
  audioProfileId?: string
  allowBilibiliPublish: boolean
}

export interface ResearchMediaReceipt {
  kind: 'frame' | 'audio'
  status: 'unavailable' | 'captured' | 'dispatched' | 'returned'
  part: number
  cid?: number
  locator?: string
  sha256?: string
  startMs?: number
  endMs?: number
  model?: string
  modelVersion?: string
  callId?: string
  dispatchedAt?: number
  returnedAt?: number
  code?: string
}

export interface AuthorMediaProbe {
  ffmpeg: 'available' | 'unavailable'
  vision: 'disabled' | 'ready_to_test' | 'model_unavailable'
  audio: 'disabled' | 'ready_to_test' | 'model_unavailable'
  biliPublish: 'disabled' | 'account_authorization_required' | 'ready_to_test'
}

export interface AuthorConnectorConfig {
  id: string
  name: string
  endpoint: string
  audience: string
  roomId?: string
  enabled: boolean
  revision: number
  hasSecret: boolean
}

export type AuthorConnectorDraft = Omit<AuthorConnectorConfig, 'id' | 'hasSecret'> & {
  id?: string
  secret?: string
}

export interface AuthorConnectorDelivery {
  id: string
  kind: 'bridge' | 'bilibili'
  target: string
  status: 'sending' | 'delivered' | 'rejected' | 'unknown'
  at: number
  finishedAt?: number
  externalId?: string
  code?: string
}

export interface AuthorConnectorDeliverInput {
  connectorId: string
  expectedRevision: number
  requestId: string
  text?: string
  messageId?: string
}

export interface AuthorConnectorReceiveInput {
  connectorId: string
  expectedRevision: number
}

export interface AuthorConnectorIncoming {
  id: string
  at: number
  audience: string
  senderId: string
  senderName: string
  text: string
}

export interface AuthorBilibiliPublishInput {
  sourceUrl: string
  requestId: string
  text: string
  rootId?: string
  parentId?: string
  mention?: { name: string; userId: string }
}

export interface AuthorMediaConnectorState {
  settings: AuthorMediaSettings
  connectors: AuthorConnectorConfig[]
  deliveries: AuthorConnectorDelivery[]
  models: Array<{ id: string; label: string; modelName: string; protocol: 'openai' | 'gemini' }>
}

export interface AuthorManualVideoStudy {
  sourceUrl: string
  requestId: string
}

export interface MediaConnectorInvokeChannels {
  'author-media:state': { args: []; return: AuthorMediaConnectorState }
  'author-media:settings': { args: [input: AuthorMediaSettings]; return: AuthorMediaConnectorState }
  'author-media:probe': { args: []; return: AuthorMediaProbe }
  'author-media:study': { args: [input: AuthorManualVideoStudy]; return: import('./author-life').AuthorWakeResult }
  'author-connector:save': { args: [input: AuthorConnectorDraft]; return: AuthorMediaConnectorState }
  'author-connector:remove': { args: [input: { id: string; revision: number }]; return: AuthorMediaConnectorState }
  'author-connector:probe': { args: [input: AuthorConnectorReceiveInput]; return: { status: 'connected' } }
  'author-connector:deliver': { args: [input: AuthorConnectorDeliverInput]; return: AuthorConnectorDelivery | null }
  'author-connector:receive': { args: [input: AuthorConnectorReceiveInput]; return: AuthorConnectorIncoming[] }
  'author-connector:group-replies': { args: [input: AuthorConnectorReceiveInput]; return: { id: string; text: string }[] }
  'author-connector:bilibili-publish': { args: [input: AuthorBilibiliPublishInput]; return: AuthorConnectorDelivery | null }
  'author-connector:bilibili-authorize': {
    args: [];
    return: import('../../electron/services/author-bilibili-account').BilibiliAccountStatus
  }
}
