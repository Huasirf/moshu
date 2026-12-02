export function validatePublicHttpsUrl(rawUrl: string): URL
export function isPublicAddress(address: string, family?: number): boolean

export function collect(
  options: { url: string },
  dependencies?: { signal?: AbortSignal; allowUrl?: (url: URL) => boolean; includeLinks?: boolean },
): Promise<{
  ok: boolean
  receipt: {
    version: number
    createdAt: string
    sources: Array<{
      kind: string
      source: string
      status: 'ok' | 'partial' | 'failed'
      coverage: { read: string[]; unread: string[] }
      evidence: Array<{ locator: string; text: string }>
      links?: string[]
      gaps: string[]
      error: { code: string; message: string } | null
    }>
  }
}>
