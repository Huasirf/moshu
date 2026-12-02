import { describe, expect, it } from 'vitest'
import { projectChapterMaterials } from '../scene-writing-materials'
import type { AssetData } from '../../../electron/repositories/asset-repository'
import type { ChapterInfo } from '../workflows/chapter-workflow'

const eventAsset = {
  id: 91,
  entityType: 'event',
  name: '夜半换票的秘密全貌',
  summary: '只供规划查看的摘要',
  description: '只供作者与规划查看的事件全貌',
  status: 'active',
  firstChapter: 1,
  lastChapter: 2,
  tags: [],
  typeData: {
    motivation: '避开名单',
    process: '调换票根',
    consequences: '目的地被掩盖',
    presentAndInformed: '墨砚、检票员',
    visibleClues: '返程联上的盐渍',
  },
  createdAt: '',
  updatedAt: '',
} as AssetData

function chapter(scenes: NonNullable<ChapterInfo['scenes']>, assetRefs?: ChapterInfo['assetRefs']): ChapterInfo {
  return {
    chapterNumber: 1,
    title: '开航',
    role: '建置',
    purpose: '离港',
    characters: [],
    keyEvents: '换票',
    scenes,
    assetRefs,
  }
}

describe('writer projection for event assets', () => {
  it('sends only the explicit visible excerpt, never the event name or full dossier', () => {
    const projected = projectChapterMaterials(chapter([{
      title: '撕票',
      assetRefs: [{ type: 'event', id: String(eventAsset.id), expect: 'mention', excerpt: '返程联上的盐渍' }],
    }]), null, [eventAsset])

    expect(projected.scenes?.[0].materials).toEqual(['线索（mention） · 返程联上的盐渍'])
    const payload = JSON.stringify(projected)
    expect(payload).not.toContain(eventAsset.name)
    expect(payload).not.toContain(eventAsset.description)
    expect(payload).not.toContain('只供规划查看的摘要')
    expect(payload).not.toContain('避开名单')
    expect(payload).not.toContain('调换票根')
  })

  it('omits an event reference entirely when the author leaves the excerpt empty', () => {
    const projected = projectChapterMaterials(chapter([{
      title: '撕票',
      assetRefs: [{ type: 'event', id: String(eventAsset.id), expect: 'mention', excerpt: '   ' }],
    }], [{ type: 'event', id: String(eventAsset.id), expect: 'mention' }] as unknown as ChapterInfo['assetRefs']), null, [eventAsset])

    expect(projected.scenes?.[0].materials).toEqual([])
    expect(projected.assetRefs).toEqual([])
    expect(JSON.stringify(projected)).not.toContain(eventAsset.name)
  })

  it('keeps the existing secret behavior unchanged', () => {
    const projected = projectChapterMaterials(chapter([{
      title: '密信',
      assetRefs: [{ type: 'secret', id: '密信内容', expect: 'mention', excerpt: '信纸背面有盐粒' }],
    }]), null, [])
    expect(projected.scenes?.[0].materials).toEqual(['线索（mention） · 信纸背面有盐粒'])
  })
})
