import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlatformPolicyService } from '../../../../electron/services/platform-policy-service'
import type { NovelConfig } from '../../../shared/ipc-channels'
import type { PlatformPolicyEntry } from '../../../shared/platform-policy'
import { ipc } from '../../ipc-client'
import { loadBookStyle } from '../book-style'
import { loadPlatformPolicy } from '../writing-policy'

function fixture() {
  let book = 'book-a'
  let opened = {}
  let entries: PlatformPolicyEntry[] = []
  const storage = {
    list: () => entries,
    save: (next: PlatformPolicyEntry[]) => { entries = next },
    projectPath: () => book,
    projectIdentity: () => opened,
  }
  const service = createPlatformPolicyService(storage)
  vi.spyOn(ipc, 'invoke').mockImplementation(async (channel, ..._args: unknown[]) => {
    if (channel === 'policy:list') return service.list() as never
    if (channel === 'db:style-get-active') return null as never
    throw new Error(channel)
  })
  return { service, switchBook(next: string) { book = next; opened = {} } }
}

afterEach(() => vi.restoreAllMocks())

describe('platform policy publication', () => {
  it('keeps book preferences in each book and applies an explicitly published entry in both books', async () => {
    const { service, switchBook } = fixture()
    const a = { writingStyle: '本书由检票员讲述' } as NovelConfig
    const b = { writingStyle: '本书用书信体' } as NovelConfig
    const preview = service.prepare({ projectPath: 'book-a', kind: 'prose', text: '  对话要有自己的目的。  ' })
    expect(preview.text).toBe('对话要有自己的目的。')
    expect(service.list()).toEqual([])
    expect((await loadBookStyle(a)).text).toContain(a.writingStyle)
    expect((await loadBookStyle(a)).text).not.toContain(preview.text)
    service.publish(preview.id)
    expect((await loadBookStyle(a)).text).toContain(preview.text)
    switchBook('book-b')
    expect((await loadBookStyle(b)).text).toContain(preview.text)
    expect((await loadBookStyle(b)).text).not.toContain(a.writingStyle)
    expect(await loadPlatformPolicy('review')).toBe('')
    const review = service.prepare({ projectPath: 'book-b', kind: 'review', text: '引用条款及其例外。' })
    service.publish(review.id)
    expect(await loadPlatformPolicy('review')).toContain(review.text)
    expect((await loadBookStyle(b)).text).not.toContain(review.text)
    service.remove(review.id)
    expect(await loadPlatformPolicy('review')).toBe('')
  })

  it('rejects cancelled, reused and stale proposals even after switching back to the original book', () => {
    const { service, switchBook } = fixture()
    const draft = { projectPath: 'book-a', kind: 'prose' as const, text: '保留有意的留白' }
    const cancelled = service.prepare(draft)
    service.cancel(cancelled.id)
    expect(() => service.publish(cancelled.id)).toThrow('已失效')
    const switched = service.prepare(draft)
    switchBook('book-b')
    switchBook('book-a')
    expect(() => service.publish(switched.id)).toThrow('已失效')
    const confirmed = service.prepare(draft)
    const outdated = service.prepare({ ...draft, kind: 'review' })
    service.publish(confirmed.id)
    expect(() => service.publish(confirmed.id)).toThrow('已失效')
    expect(() => service.publish(outdated.id)).toThrow('已有更新')
    expect(service.list()).toHaveLength(1)
  })
})
