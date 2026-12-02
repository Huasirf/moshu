import type { StyleBookSource, StyleTextSource } from '../../electron/services/style-learning-source'

export type StyleLearningInput = { kind: 'txt' } | { kind: 'book'; projectPath: string }
export interface StyleLearningCommit {
  previewId: string
  selectedExcerptStarts?: number[]
  trial?: boolean
  upgrade?: { id: string; expectedRevision: number }
}
export interface StyleLearningPreview {
  id: string
  modelName: string | null
  source: StyleTextSource | StyleBookSource
}
