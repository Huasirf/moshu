import { describe, expect, it } from 'vitest'
import {
  EVENT_ASSET_FIELD_KEYS,
  invalidEventAssetField,
  readEventAssetFields,
} from '../asset-event'

describe('event asset schema', () => {
  it('accepts all structured fields as text, including empty strings', () => {
    const data = Object.fromEntries(EVENT_ASSET_FIELD_KEYS.map(key => [key, ''])) as Record<string, unknown>
    expect(invalidEventAssetField(data)).toBeNull()
    expect(readEventAssetFields(data)).toEqual(Object.fromEntries(EVENT_ASSET_FIELD_KEYS.map(key => [key, ''])))
  })

  it('rejects non-text structured fields without touching unrelated legacy keys', () => {
    expect(invalidEventAssetField({ motivation: 1 })).toBe('motivation')
    expect(invalidEventAssetField({ visibleClues: ['clue'] })).toBe('visibleClues')
    expect(invalidEventAssetField({ legacyOwner: 7 })).toBeNull()
  })

  it('reads only known text fields for the controlled form', () => {
    expect(readEventAssetFields({
      motivation: '护住票根',
      process: '',
      legacyOwner: '巡渊卫',
      consequences: 3,
    })).toEqual({
      motivation: '护住票根',
      process: '',
      consequences: '',
      presentAndInformed: '',
      visibleClues: '',
    })
  })
})
