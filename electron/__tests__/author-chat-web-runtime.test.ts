import Database from 'better-sqlite3'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthorRuntimeService, defaultAuthorRuntime, normalizeConversationUrl } from '../services/author-runtime-service'

const now = () => Date.parse('2026-11-28T10:15:00Z')
const signal = new AbortController().signal
const url = 'https://example.com/open'
const step = (stepKey: string) => ({ jobId: 'fixture-job', stepKey, medium: 'web' as const, onActivity: vi.fn() })
const { revision: _revision, ...baseline } = defaultAuthorRuntime

describe('foreground author web permissions', () => {
  let directory: string
  let configPath: string
  let db: Database.Database
  let runtime: AuthorRuntimeService
  const search = vi.fn(async () => [url])
  const read = vi.fn(async (input: { url: string }) => ({ ok: true, receipt: { version: 1, createdAt: '', sources: [{
    kind: 'web', source: input.url, status: 'ok' as const, coverage: { read: ['正文'], unread: [] },
    evidence: [{ locator: 'body', text: '公开内容。' }], gaps: [], error: null,
  }] } }))

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'moshu-chat-web-test-'))
    configPath = join(directory, 'runtime.json')
    db = new Database(':memory:')
    search.mockClear()
    read.mockClear()
    runtime = new AuthorRuntimeService(db, { configPath, now, read, search, searchConfigured: () => true })
  })

  afterEach(() => {
    runtime.close()
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })

  it('defaults legacy settings to off, then intersects the two modes and records blocked operations without quota', async () => {
    const { conversationWebAccess: _conversation, conversationOutsideWindow: _outside, ...legacy } = baseline
    writeFileSync(configPath, JSON.stringify({ ...legacy, revision: 0 }))
    expect(runtime.settings()).toMatchObject({ conversationWebAccess: 'off', conversationOutsideWindow: true })
    await expect(runtime.readConversation(url, runtime.settings(), signal, step('open-off'))).rejects.toThrow('AUTHOR_NETWORK_NOT_ALLOWED')
    const { settings } = runtime.update({ expectedRevision: 0, settings: { ...baseline, conversationWebAccess: 'search' } })
    await expect(runtime.searchConversation('公开政策', settings, signal, step('search-link-only'))).rejects.toThrow('AUTHOR_NETWORK_NOT_ALLOWED')
    expect(search).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(runtime.state().quotaUsed).toBe(0)
    const opening = step('open-link-only')
    await expect(runtime.readConversation(url, settings, signal, opening)).resolves.toMatchObject({ ok: true })
    expect(opening.onActivity).toHaveBeenCalledWith(expect.any(Number))
    expect(runtime.activity()[0]).toMatchObject({ conversationJobId: 'fixture-job', stepKey: 'open-link-only', action: 'chat-read' })
    expect(runtime.state().quotaUsed).toBe(1)
  })

  it('uses the configured time window and global quota, and refuses duplicate step dispatch', async () => {
    runtime.update({ expectedRevision: 0, settings: { ...baseline, webAccess: 'scheduled', conversationWebAccess: 'search',
      conversationOutsideWindow: false, timeZone: 'UTC', windowStart: '21:00', windowEnd: '23:00', dailyLimit: 1 } })
    const first = runtime.settings()
    await expect(runtime.searchConversation('公开政策', first, signal, step('outside'))).rejects.toThrow('AUTHOR_RESEARCH_OUTSIDE_WINDOW')
    expect(search).not.toHaveBeenCalled()
    expect(runtime.state().quotaUsed).toBe(0)
    const { settings } = runtime.update({ expectedRevision: 1, settings: { ...first, conversationOutsideWindow: true } })
    await expect(runtime.searchConversation('公开政策', settings, signal, step('search'))).resolves.toEqual([url])
    await expect(runtime.searchConversation('公开政策', settings, signal, step('search'))).rejects.toThrow('AUTHOR_CHAT_STEP_ALREADY_RUN')
    await expect(runtime.readConversation(url, settings, signal, step('open'))).rejects.toThrow('AUTHOR_NETWORK_QUOTA')
    expect(search).toHaveBeenCalledTimes(1)
    expect(runtime.state().quotaUsed).toBe(1)
  })

  it('lets users lower conversation permissions when an existing search credential disappears', () => {
    runtime.update({ expectedRevision: 0, settings: { ...baseline, webAccess: 'scheduled', conversationWebAccess: 'search' } })
    runtime.close()
    runtime = new AuthorRuntimeService(db, { configPath, now, searchConfigured: () => false })
    const current = runtime.settings()
    expect(runtime.update({ expectedRevision: current.revision, settings: { ...current, conversationWebAccess: 'link_only' } })
      .settings).toMatchObject({ webAccess: 'scheduled', conversationWebAccess: 'link_only' })
    const lowered = runtime.settings()
    expect(() => runtime.update({ expectedRevision: lowered.revision,
      settings: { ...lowered, searchProvider: 'brave' } })).toThrow('AUTHOR_SEARCH_NOT_CONFIGURED')
    expect(() => runtime.update({ expectedRevision: lowered.revision,
      settings: { ...lowered, conversationWebAccess: 'search' } })).toThrow('AUTHOR_SEARCH_NOT_CONFIGURED')
    const { settings } = runtime.update({ expectedRevision: lowered.revision, settings: { ...lowered, webAccess: 'search' } })
    expect(() => runtime.update({ expectedRevision: settings.revision,
      settings: { ...settings, webAccess: 'scheduled' } })).toThrow('AUTHOR_SEARCH_NOT_CONFIGURED')
  })

  it('rejects private addresses and credentials without rewriting them, and restricts redirects by current policy', async () => {
    expect(normalizeConversationUrl('https://user:secret@example.com/')).toBeUndefined()
    expect(normalizeConversationUrl('https://127.0.0.1/')).toBeUndefined()
    expect(normalizeConversationUrl('https://example.com/%70rivate/room')).toBeUndefined()
    expect(normalizeConversationUrl('https://example.com/%2570rivate/room')).toBeUndefined()
    expect(normalizeConversationUrl('https://example.com/open?token=evidence')).toBeUndefined()
    expect(normalizeConversationUrl('https://example.com/open?page=2#section')).toBe('https://example.com/open?page=2')
    expect(normalizeConversationUrl('https://m.bilibili.com/video/BV1xx411c7mD?p=2')).toBe('https://www.bilibili.com/video/BV1xx411c7mD/?p=2')

    runtime.close()
    let entered!: () => void
    const dispatched = new Promise<void>(resolve => { entered = resolve })
    let observedAbort = false
    runtime = new AuthorRuntimeService(db, { configPath, now, searchConfigured: () => true, read: async (_input, dependencies) => {
      expect(dependencies?.allowUrl?.(new URL('https://example.com/open?token=secret'))).toBe(false)
      expect(dependencies?.allowUrl?.(new URL(url))).toBe(true)
      expect(dependencies?.allowUrl?.(new URL('https://www.example.org/other'))).toBe(true)
      expect(dependencies?.allowUrl?.(new URL('https://127.0.0.1/other'))).toBe(false)
      expect(dependencies?.allowUrl?.(new URL('https://www.bilibili.com/video/BV1xx411c7mD/'))).toBe(false)
      entered()
      await new Promise<void>(resolve => dependencies?.signal?.addEventListener('abort', () => { observedAbort = true; resolve() }, { once: true }))
      return read({ url })
    } })
    const { settings } = runtime.update({ expectedRevision: 0, settings: { ...baseline, conversationWebAccess: 'link_only' } })
    const opening = expect(runtime.readConversation(url, settings, signal, step('open'))).rejects.toBeDefined()
    await dispatched
    runtime.update({ expectedRevision: 1, settings: { ...settings, conversationWebAccess: 'off' } })
    await opening
    expect(observedAbort).toBe(true)
    expect(runtime.activity()[0]).toMatchObject({ status: 'failed', code: 'cancelled' })
    expect(runtime.state().quotaUsed).toBe(1)
  })
})
