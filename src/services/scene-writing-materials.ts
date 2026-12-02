import type { AssetData, AssetRef } from '../../electron/repositories/asset-repository'
import type { BlueprintData } from '../../electron/repositories/blueprint-repository'
import type { ChapterAssetRef, ChapterInfo } from './workflows/chapter-workflow'
import { toChapterScenes, type ChapterScene } from './blueprint-scenes'

/** Project a snapshot for the writer. Full cards and opaque reference IDs belong to the planning UI. */
export function projectChapterMaterials(info: ChapterInfo, blueprint: BlueprintData | null, assets: AssetData[]): ChapterInfo {
  const byId = new Map(assets.map(asset => [asset.entityType + ':' + asset.id, asset.name]))
  const resolve = (ref: AssetRef | ChapterAssetRef) => resolveVisibleMaterial(ref, byId) ?? []
  const rawScenes = info.scenes?.length ? info.scenes : toChapterScenes(blueprint?.scenes)
  const scenes = rawScenes.map(scene => {
    const { assetRefs, ...visible } = scene
    const materials = (assetRefs ?? []).flatMap(resolve).map(formatWritingMaterial)
    return { ...visible, materials }
  })
  const assetRefs = (info.assetRefs ?? blueprint?.assetRefs ?? []).flatMap(resolve)
  return { ...info, assetRefs, scenes }
}

export function resolveVisibleMaterial(ref: AssetRef | ChapterAssetRef, byId: Map<string, string>): ChapterAssetRef | undefined {
  if (!ref || typeof ref !== 'object') return undefined
  const excerpt = typeof ref.excerpt === 'string' ? ref.excerpt.trim() : ''
  if (ref.type === 'secret' || ref.type === 'event') return excerpt ? { type: ref.type, name: '线索', expect: ref.expect, excerpt } : undefined
  const name = 'name' in ref ? ref.name : byId.get(ref.type + ':' + ref.id) ?? (ref.type === 'character' ? ref.id : undefined)
  return name ? { type: ref.type, name, expect: ref.expect, ...(excerpt ? { excerpt } : {}) } : undefined
}

export function formatWritingMaterial(ref: ChapterAssetRef): string {
  return ref.name + (ref.expect ? '（' + ref.expect + '）' : '') + (ref.excerpt ? ' · ' + ref.excerpt : '')
}

/** The planner can link a known name. It can only reuse a visible excerpt already authored for this chapter. */
export function linkPlannedScenes(scenes: ChapterScene[], assets: AssetData[], characterNames: string[], chapterRefs: AssetRef[]) {
  const people = new Set(characterNames)
  const matches = new Map<string, string | null>()
  for (const asset of assets) {
    const key = asset.entityType + ':' + asset.name
    matches.set(key, matches.has(key) ? null : String(asset.id))
  }
  return scenes.map(scene => {
    const links = new Map<string, AssetRef>()
    function add(type: 'character' | 'location' | 'item', name: string, expect: AssetRef['expect']) {
      const id = type === 'character' ? (people.has(name) ? name : null) : matches.get(type + ':' + name)
      if (!id) return
      const previous = chapterRefs.find(ref => ref.type === type && ref.id === id)
      links.set(type + ':' + id, previous ?? { type, id, expect })
    }
    if (scene.location) add('location', scene.location, 'enter')
    for (const name of scene.characters ?? []) add('character', name, 'appear')
    for (const name of scene.props ?? []) add('item', name, 'use')
    return { ...scene, assetRefs: [...links.values()] }
  })
}
