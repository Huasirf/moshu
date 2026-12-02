export type PlatformPolicyKind = 'prose' | 'review'

export interface PlatformPolicyEntry {
  id: string
  kind: PlatformPolicyKind
  text: string
  publishedAt: string
}

export interface PlatformPolicyDraft {
  projectPath: string
  kind: PlatformPolicyKind
  text: string
}

export interface PlatformPolicyProposal {
  id: string
  kind: PlatformPolicyKind
  text: string
  existing: PlatformPolicyEntry[]
}
