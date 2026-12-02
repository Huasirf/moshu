export interface AuthorCycleInventory {
  books: string[]
  memories: number
  experiences: number
  conversations: number
  messages: number
  requests: number
  snapshots: number
  diaries: number
  works: number
  notes: number
  appointments: number
  onlineActivity: number
  archivedImports: number
}

export interface AuthorCycleState {
  id: string
  inventory: AuthorCycleInventory
  pending: boolean
  previousInventory: string | null
}

export interface AuthorCycleArchive {
  cycle: string
  archivedAt: string
  inventory: AuthorCycleInventory
  books: Array<{ title: string; usage: string; startOrdinal: number; nextOrdinal: number; endOrdinal: number }>
  memories: Array<{ id: string; title: string; kind: string; status: string; revision: number; bookId: string | null }>
  messages: Array<{ day: string; kind: string; readAt: number | null }>
}

export interface AuthorCycleLearningMigrationCounts {
  units: number
  experienceVersions: number
  experiences: number
  learningDecisions: number
  memories: number
  memoryRevisions: number
  plans: number
}

export interface AuthorCycleLearningMigrationPreview {
  token: string
  sourceCycle: string
  targetCycle: string
  source: {
    id: string
    title: string
    sha256: string
    startOrdinal: number
    nextOrdinal: number
    endOrdinal: number
    state: string
  }
  counts: AuthorCycleLearningMigrationCounts
  classifications: Array<{
    kind: string
    count: number
    status: 'import' | 'identical' | 'conflict' | 'rejected'
    reason?: string
  }>
  blocked: boolean
  problems: string[]
}

export interface AuthorCycleLearningMigrationResult extends AuthorCycleLearningMigrationBatch {
  alreadyCommitted: boolean
}

export interface AuthorCycleLearningMigrationRollback {
  batchId: string
  rolledBack: boolean
  alreadyRolledBack: boolean
}

export interface AuthorCycleLearningMigrationBatch {
  batchId: string
  sourceCycle: string
  targetCycle: string
  sourceDigest: string
  status: 'committed' | 'rolled_back'
  createdAt: number
  rolledBackAt?: number | null
  sourceTitle?: string
  counts: AuthorCycleLearningMigrationCounts
}

export interface AuthorCycleInvokeChannels {
  'author-core:cycle-status': { args: []; return: AuthorCycleState }
  'author-core:cycle-schedule': { args: [expectedId: string]; return: AuthorCycleState }
  'author-core:cycle-cancel': { args: []; return: AuthorCycleState }
  'author-core:cycle-open-inventory': { args: []; return: void }
  'author-core:cycle-previous-inventory': { args: []; return: AuthorCycleArchive | null }
  'author-core:learning-migration-preview': { args: []; return: AuthorCycleLearningMigrationPreview | null }
  'author-core:learning-migration-commit': { args: [token: string]; return: AuthorCycleLearningMigrationResult }
  'author-core:learning-migration-batches': { args: []; return: AuthorCycleLearningMigrationBatch[] }
  'author-core:learning-migration-rollback': { args: [batchId: string]; return: AuthorCycleLearningMigrationRollback }
}

export const cycleChannels = ['author-core:cycle-status', 'author-core:cycle-schedule',
  'author-core:cycle-cancel', 'author-core:cycle-open-inventory', 'author-core:cycle-previous-inventory',
  'author-core:learning-migration-preview', 'author-core:learning-migration-commit',
  'author-core:learning-migration-batches', 'author-core:learning-migration-rollback'] as const satisfies readonly (keyof AuthorCycleInvokeChannels)[]
