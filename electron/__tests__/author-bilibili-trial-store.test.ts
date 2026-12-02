import { describe, expect, it } from 'vitest'
import { BilibiliSubtitleTrialStore } from '../services/bilibili-subtitle-trial-store'
import type { BilibiliSubtitleResult } from '../services/author-bilibili-subtitles'

const available: BilibiliSubtitleResult = {
  status: 'ready', bvid: 'BV1GJ411x7h7', part: 1, language: 'zh-CN', kind: 'manual',
  cues: [{ startMs: 100, endMs: 900, text: '核对末班船票。' }],
}

describe('BilibiliSubtitleTrialStore', () => {
  it('returns only the exact result to the renderer that requested it', () => {
    const store = new BilibiliSubtitleTrialStore()
    const token = store.remember(7, available)!

    expect(store.get(8, token)).toBeNull()
    expect(store.get(7, token)).toEqual(available)
  })

  it('does not issue import tokens for unavailable or empty subtitle results', () => {
    const store = new BilibiliSubtitleTrialStore()
    expect(store.remember(7, { ...available, status: 'unavailable', cues: [] })).toBeNull()
    expect(store.remember(7, { ...available, cues: [] })).toBeNull()
  })

  it('expires results and bounds the short-lived cache', () => {
    let now = 10
    const store = new BilibiliSubtitleTrialStore(() => now, 100)
    const token = store.remember(7, available)!
    now = 111
    expect(store.get(7, token)).toBeNull()

    const tokens = Array.from({ length: 21 }, () => store.remember(7, available)!)
    expect(store.get(7, tokens[0])).toBeNull()
    expect(store.get(7, tokens.at(-1)!)).toEqual(available)
  })
})
