/**
 * Event asset type data shared by the renderer form and main-process validation.
 *
 * Events reuse `canon_items.type_data_json`; only these author-facing text
 * fields are interpreted structurally. Empty strings are valid.
 */
export const EVENT_ASSET_FIELDS = [
  { key: 'motivation', labelKey: 'assets.eventFields.motivation' },
  { key: 'process', labelKey: 'assets.eventFields.process' },
  { key: 'consequences', labelKey: 'assets.eventFields.consequences' },
  { key: 'presentAndInformed', labelKey: 'assets.eventFields.presentAndInformed' },
  { key: 'visibleClues', labelKey: 'assets.eventFields.visibleClues' },
] as const

export const EVENT_ASSET_FIELD_KEYS = EVENT_ASSET_FIELDS.map(field => field.key)
export type EventAssetFieldKey = (typeof EVENT_ASSET_FIELDS)[number]['key']
export type EventAssetTypeData = Partial<Record<EventAssetFieldKey, string>>

/** Return the first structured event field that is present but not text. */
export function invalidEventAssetField(data: Record<string, unknown>): EventAssetFieldKey | null {
  for (const key of EVENT_ASSET_FIELD_KEYS) {
    if (data[key] !== undefined && typeof data[key] !== 'string') return key
  }
  return null
}

/** Keeps only string-valued event fields for a controlled form. */
export function readEventAssetFields(data: Record<string, unknown> | null | undefined): Record<EventAssetFieldKey, string> {
  const source = data ?? {}
  return Object.fromEntries(EVENT_ASSET_FIELD_KEYS.map(key => [
    key,
    typeof source[key] === 'string' ? source[key] as string : '',
  ])) as Record<EventAssetFieldKey, string>
}
