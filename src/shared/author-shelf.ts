export type AuthorShelfKind = 'note' | 'work'
export type AuthorShelfStatus = 'open' | 'done' | 'shelved'

export interface AuthorShelfSummary {
  id: string
  kind: AuthorShelfKind
  title: string
  status: AuthorShelfStatus
  dueDay: string | null
  revision: number
  updatedAt: number
  preview: string
}

export interface AuthorShelfRevision {
  revision: number
  title: string
  status: AuthorShelfStatus
  dueDay: string | null
  text: string
  jobId: string | null
  model: string | null
  editor: 'owner' | 'author'
  at: number
}

export interface AuthorShelfItem extends AuthorShelfSummary {
  current: AuthorShelfRevision
}

export interface AuthorShelfQuery {
  kind: AuthorShelfKind
  status?: AuthorShelfStatus
  before?: { updatedAt: number; id: string }
  limit?: number
}

export interface AuthorShelfPage {
  items: AuthorShelfSummary[]
  next: AuthorShelfQuery['before'] | null
}

export interface AuthorShelfHistory {
  item: AuthorShelfItem
  revisions: AuthorShelfRevision[]
  nextBeforeRevision: number | null
}

interface ShelfWrite {
  requestId: string
  id?: string
  expectedRevision?: number
}

export interface AuthorShelfNoteInput extends ShelfWrite {
  title?: string
  text: string
  dueDay?: string | null
}

export interface AuthorShelfWorkInput extends ShelfWrite {
  title: string
  jobId: string
}

export interface AuthorShelfStatusInput {
  requestId: string
  id: string
  expectedRevision: number
  status: AuthorShelfStatus
}
