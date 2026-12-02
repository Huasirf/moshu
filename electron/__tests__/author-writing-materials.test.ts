import { describe, expect, it } from 'vitest'
import type { AssetData } from '../repositories/asset-repository'
import type { BlueprintData } from '../repositories/blueprint-repository'
import { identifySentMaterials } from '../services/author-writing-materials'
import { projectChapterMaterials, formatWritingMaterial } from '../../src/services/scene-writing-materials'
import { renderScenePlan } from '../../src/services/blueprint-scenes'

describe('per-request linked material evidence', () => {
  const outline: BlueprintData = {
    chapterNumber: 1, title: '交接', role: '', purpose: '', keyEvents: '', characters: [],
    suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
    assetRefs: [{ type: 'item', id: '1', expect: 'use', excerpt: '夹住第三页。' }],
    scenes: [
      { title: '头一场', assetRefs: [{ type: 'secret', id: '2', expect: 'mention', excerpt: '她看见一张旧票。' }] },
      { title: '后一场', assetRefs: [{ type: 'item', id: '3', expect: 'use', excerpt: '拿起值班表。' }] },
    ],
  }
  const assets = [
    { id: 1, entityType: 'item', name: '夹子' },
    { id: 2, entityType: 'secret', name: '车房是谁开的' },
    { id: 3, entityType: 'item', name: '值班表' },
  ] as AssetData[]
  const { assetRefs: _refs, scenes: _scenes, ...chapterInfo } = outline
  const chapter = projectChapterMaterials(chapterInfo, outline, assets)

  it('reports only visible material that was sent, with no underlying secret labels', () => {
    const shared = chapter.assetRefs!.map(formatWritingMaterial).join('\n')
    const firstPrompt = shared + '\n\n' + renderScenePlan(chapter.scenes!.slice(0, 1), 400)
    expect(identifySentMaterials(outline, assets, ['scene-1'], firstPrompt)).toEqual([
      { type: 'item', id: '1', label: '夹子' }, { type: 'secret', id: '2', label: '线索' },
    ])
    expect(identifySentMaterials(outline, assets, ['scene-2'], firstPrompt)).toEqual([{ type: 'item', id: '1', label: '夹子' }])
    expect(identifySentMaterials(outline, assets, ['scene-1', 'scene-2'], '夹子不是重点。')).toEqual([])
  })

  it('recognizes the chapter projection serialized as JSON in the single-call path', () => {
    const prompt = JSON.stringify({ ...chapter, scenes: undefined }, null, 2) + '\n' + renderScenePlan(chapter.scenes!, 800)
    expect(identifySentMaterials(outline, assets, ['scene-1', 'scene-2'], prompt).map(row => row.id)).toEqual(['1', '2', '3'])
    expect(prompt).not.toContain('车房是谁开的')
  })
})
