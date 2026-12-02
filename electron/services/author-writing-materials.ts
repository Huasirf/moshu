import { BlueprintRepository } from '../repositories/blueprint-repository'
import { AssetRepository } from '../repositories/asset-repository'
import type { AssetData, AssetRef } from '../repositories/asset-repository'
import type { BlueprintData } from '../repositories/blueprint-repository'
import type { WritingMaterialRef } from '../../src/shared/author-experience'
import { formatWritingMaterial, resolveVisibleMaterial } from '../../src/services/scene-writing-materials'

/** Linked material counts only when its permitted rendering occurs in the actual request. */
export function identifySentMaterials(blueprint: BlueprintData | null, assets: AssetData[], sceneIds: string[], prompt: string) {
  if (!blueprint) return []
  const selected = new Set(sceneIds)
  const byId = new Map(assets.map(asset => [asset.entityType + ':' + asset.id, asset.name]))
  const identified = new Map<string, WritingMaterialRef>()
  const inspect = (refs: AssetRef[] | undefined, scene: boolean) => {
    for (const ref of refs ?? []) {
      const material = resolveVisibleMaterial(ref, byId)
      if (!material || typeof ref.id !== 'string' || !ref.id || ref.id.length > 160) continue
      const formatted = formatWritingMaterial(material)
      const inText = ('\n' + prompt + '\n').includes(scene ? '\n  本场素材：' + formatted + '\n' : '\n' + formatted + '\n')
      const serialized = JSON.stringify(material, null, 2).replace(/\n/g, '\n    ')
      if (inText || !scene && prompt.includes(serialized)) {
        identified.set(ref.type + ':' + ref.id, { type: ref.type, id: ref.id, label: material.name.slice(0, 160) })
      }
    }
  }
  inspect(blueprint.assetRefs, false)
  blueprint.scenes?.forEach((scene, index) => {
    if (selected.has('scene-' + (index + 1))) inspect(scene.assetRefs, true)
  })
  return [...identified.values()].slice(0, 64)
}

export function sentBookMaterials(chapterNumber: number, sceneIds: string[], prompt: string) {
  const blueprint = BlueprintRepository.getByChapter(chapterNumber)
  if (!blueprint?.assetRefs?.length && !blueprint?.scenes?.some(scene => scene.assetRefs?.length)) return []
  return identifySentMaterials(blueprint, AssetRepository.getAll(), sceneIds, prompt)
}
