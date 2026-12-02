export type LegacyArchiveKind = 'diary' | 'report' | 'work'

export interface LegacyArchiveFile {
  key: string
  kind: LegacyArchiveKind
  title: string
  bytes: number
  alreadyImported: boolean
}

export interface LegacyImportPreview {
  token: string
  files: LegacyArchiveFile[]
  diaryVisible: boolean
  limited: boolean
  skipped: number
  expiresAt: number
}

export interface LegacyImportCommit {
  token: string
  keys: string[]
}

export interface LegacyArchiveEntry {
  id: string
  key: string
  kind: LegacyArchiveKind
  title: string
  importedAt: number
  bytes: number
}

export interface LegacyArchiveQuery {
  page?: number
  kind?: LegacyArchiveKind
}

export interface LegacyImportInvokeChannels {
  'author-legacy:choose': { args: []; return: LegacyImportPreview | null }
  'author-legacy:commit': { args: [input: LegacyImportCommit]; return: { imported: number; alreadyImported: number } }
  'author-legacy:list': { args: [query?: LegacyArchiveQuery]; return: { entries: LegacyArchiveEntry[]; hasMore: boolean } }
  'author-legacy:detail': { args: [id: string]; return: (LegacyArchiveEntry & { body: string }) | null }
}

export const legacyImportChannels = [
  'author-legacy:choose', 'author-legacy:commit', 'author-legacy:list', 'author-legacy:detail',
] as const satisfies readonly (keyof LegacyImportInvokeChannels)[]
