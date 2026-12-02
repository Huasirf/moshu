import type { AuthorVisit, AuthorVisitCursor } from './author-life'

export type AuthorRoomKind = 'home' | 'private' | 'group' | 'outing'
export type AuthorRoomOrigin = 'owner' | 'relay' | 'bridge' | 'author'

export interface AuthorRoom {
  id: string
  kind: AuthorRoomKind
  title: string
  createdAt: number
  archivedAt: number | null
}

export interface AuthorRoomMember {
  id: string
  name: string
  createdAt: number
}

export interface AuthorRoomMessage {
  id: string
  sequence: number
  actorId: string
  name: string | null
  origin: AuthorRoomOrigin
  text: string
  createdAt: number
  replyTo: string | null
  model: string | null
}

export interface AuthorRoomHandoff {
  fromRoomId: string
  summary: string
  carryAppointments: boolean
  createdAt: number
  consumedAt: number | null
}

export interface AuthorRoomStance {
  id: string
  actorId: string
  text: string
  evidenceId: string
  model: string
  createdAt: number
  supersedes: string | null
}

export interface AuthorRoomDream {
  id: string
  day: string
  seed: string | null
  text: string
  model: string
  createdAt: number
}

export interface AuthorRoomKeepsake {
  id: string
  roomId: string
  sourceId: string
  excerpt: string
  createdAt: number
  decidedAt: number | null
  status: 'pending' | 'accepted' | 'declined'
}

export interface AuthorRoomsState {
  homeId: string
  activeRoomId: string
  awayFromId: string | null
  revision: number
  rooms: AuthorRoom[]
  today: string
  timeZone: string
  dreams: AuthorRoomDream[]
  keepsakes: AuthorRoomKeepsake[]
}

export interface AuthorRoomPage {
  room: AuthorRoom
  messages: AuthorRoomMessage[]
  nextBefore: number | null
  members: AuthorRoomMember[]
  handoff: AuthorRoomHandoff | null
  stances: Array<AuthorRoomStance & { evidence: { text: string } }>
  pressure: { messages: number; characters: number; suggested: boolean; nextReplyCharacters: number }
  keepsakes: AuthorRoomKeepsake[]
}

export interface AuthorRoomDayQuery {
  day: string
  visitsBefore?: AuthorVisitCursor
}

export interface AuthorRoomDay {
  visits: Array<Pick<AuthorVisit, 'kind' | 'title' | 'at' | 'activityId' | 'seq' | 'coverage' | 'locators' | 'url'>>
  nextVisitsBefore: AuthorVisitCursor | null
  statements: Array<{
    id: string
    at: number
    roomId: string
    text: string
    activityId?: string
  }>
  statementsLimited: boolean
}

export type AuthorRoomChange =
  | { action: 'create'; revision: number; requestId: string; title: string; kind: 'private' | 'group'; handoff?: string; carryAppointments?: boolean }
  | { action: 'select'; revision: number; roomId: string }
  | { action: 'leave'; revision: number; requestId: string; title: string }
  | { action: 'return'; revision: number }
  | { action: 'member'; roomId: string; requestId: string; name: string }
  | { action: 'post'; roomId: string; requestId: string; text: string; actorId?: string }
  | { action: 'reply'; roomId: string; requestId: string; messageId: string }
  | { action: 'stance'; roomId: string; requestId: string; messageId: string; priorStanceId?: string }
  | { action: 'dream'; requestId: string; seed?: string }
  | { action: 'keepsake'; roomId: string; messageId: string }
  | { action: 'decide-keepsake'; id: string; accept: boolean }

export interface AuthorRoomInvokeChannels {
  'author-rooms:state': { args: []; return: AuthorRoomsState }
  'author-rooms:page': { args: [roomId: string, before?: number]; return: AuthorRoomPage }
  'author-rooms:day': { args: [query: AuthorRoomDayQuery]; return: AuthorRoomDay }
  'author-rooms:change': { args: [input: AuthorRoomChange]; return: void }
}

export const authorRoomInvokeChannels = [
  'author-rooms:state', 'author-rooms:page', 'author-rooms:day', 'author-rooms:change',
] as const satisfies readonly (keyof AuthorRoomInvokeChannels)[]
