export const BEAT_KINDS = ['action', 'dialogue', 'setting', 'thought', 'memory', 'transition'] as const
export type BeatKind = typeof BEAT_KINDS[number]

/** visibleAction is the action/thought a reader may learn during this beat. */
export interface SceneBeat {
  id: string
  kind: BeatKind
  viewpoint: string
  visibleAction: string
  words?: number
}

export function readSceneBeats(raw: unknown): SceneBeat[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  return raw.flatMap((beat, i) => {
    if (!beat || !BEAT_KINDS.includes(beat.kind) || typeof beat.visibleAction !== 'string') return []
    let id = typeof beat.id === 'string' && beat.id.trim() ? beat.id.trim() : 'beat-' + (i + 1)
    while (seen.has(id)) id += '-'
    seen.add(id)
    return [{ id, kind: beat.kind, viewpoint: typeof beat.viewpoint === 'string' ? beat.viewpoint : '', visibleAction: beat.visibleAction,
      words: Number.isSafeInteger(beat.words) && beat.words > 0 ? beat.words : undefined }]
  })
}
