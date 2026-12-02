import type { AssetData } from '../../../electron/repositories/asset-repository'
import type { BlueprintData } from '../../../electron/repositories/blueprint-repository'
import type { CharacterData } from '../../../electron/repositories/character-repository'
import { ipc } from '../../services/ipc-client'
import { isFindingForDraft } from '../../services/review/finding-scope'
import { EVENT_ASSET_FIELDS } from '../../shared/asset-event'
import i18n from '../../i18n'

export const loadReferenceCore = () => ipc.invoke('db:project-core-get')
export const loadReferenceRules = () => Promise.all([loadReferenceCore(), ipc.invoke('db:rule-items-list')])
export const loadReferenceMaterials = () => Promise.all([ipc.invoke('db:asset-list'), ipc.invoke('db:character-get-all')])

/** Scene-level IDs and legacy scene names are both in circulation. Match names within their entity type. */
export function materialReferences(blueprint?: BlueprintData) {
  const refs = new Set<string>()
  function include(type: string, id: string) {
    if (typeof id === 'string' && id.trim()) refs.add(type + ':' + id.trim())
  }
  for (const ref of blueprint?.assetRefs ?? []) if (ref) include(ref.type, ref.id)
  for (const name of Array.isArray(blueprint?.characters) ? blueprint.characters : []) include('character', name)
  for (const scene of Array.isArray(blueprint?.scenes) ? blueprint.scenes : []) {
    if (!scene) continue
    if (scene.location) include('location', scene.location)
    for (const name of Array.isArray(scene.characters) ? scene.characters : []) include('character', name)
    for (const name of Array.isArray(scene.props) ? scene.props : []) include('item', name)
    for (const ref of Array.isArray(scene.assetRefs) ? scene.assetRefs : []) if (ref) include(ref.type, ref.id)
  }
  return refs
}

export function materialCards(assets: AssetData[], characters: CharacterData[], blueprint?: BlueprintData) {
  const refs = materialReferences(blueprint)
  const characterNames = new Set(characters.map(c => c.name))
  const assetTypeData = (asset: AssetData) => asset.entityType === 'event'
    ? EVENT_ASSET_FIELDS.map(field => {
      const value = asset.typeData?.[field.key]
      return typeof value === 'string' && value.trim()
        ? i18n.t(field.labelKey, { ns: 'panels' }) + ' · ' + value
        : ''
    }).filter(Boolean)
    : Object.entries(asset.typeData ?? {}).map(([key, value]) => key + ' · ' + (typeof value === 'object' ? JSON.stringify(value) : String(value)))
  const cards = [
    ...characters.map(c => ({
      key: 'character:' + c.name, name: c.name, type: 'character',
      body: [c.appearance, c.personality, c.motivation, c.background, c.abilities, c.relationships, c.arc, c.speechStyle, c.notes].filter(Boolean).join('\n\n'),
      referenced: refs.has('character:' + c.name),
    })),
    ...assets.filter(a => a.entityType !== 'character' || !characterNames.has(a.name)).map(a => ({
      key: 'asset:' + a.id, name: a.name, type: a.entityType,
      body: [...new Set([a.summary, a.description].filter(Boolean)),
        ...assetTypeData(a),
      ].join('\n\n'),
      referenced: refs.has(a.entityType + ':' + a.id) || refs.has(a.entityType + ':' + a.name),
    })),
  ]
  return cards
}

/** A manuscript URI and a draft URI can point to the same version. Never substitute a newer review for an open older draft. */
export async function loadChapterReview(chapter: number, openDraftId: number | null) {
  const draftId = openDraftId ?? (await ipc.invoke('db:draft-get-latest', chapter))?.id ?? null
  const [all, report] = await Promise.all([
    ipc.invoke('db:review-finding-list', chapter, 'open'),
    draftId !== null ? ipc.invoke('db:review-get-latest', draftId) : Promise.resolve(null),
  ])
  return { draftId, findings: all.filter(f => isFindingForDraft(f, draftId ?? '')), report }
}
