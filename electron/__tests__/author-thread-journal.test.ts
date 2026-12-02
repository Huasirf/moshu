import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AuthorThreadRepository } from '../repositories/author-thread-repository'
import { threadPatch } from '../../src/services/agent/thread-storage'
import type { AgentEvent } from '../../src/services/agent/thread-events'
import type { AgentConversation } from '../../src/stores/agent-store'
import type { SavedThreads, ThreadStoragePatch } from '../../src/shared/author-thread-storage'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3') as typeof import('better-sqlite3')

const LEGACY_FILE = 'author-agent-state.json'
const JOURNAL_FILE = 'author-threads.sqlite'

function saved(overrides: Partial<SavedThreads> = {}): SavedThreads {
  return {
    conversations: [],
    activeConversationId: null,
    activeByProject: {},
    defaultMode: 'planning',
    ...overrides,
  }
}

function thread(id: string, events: AgentEvent[], overrides: Partial<AgentConversation> = {}): AgentConversation {
  return {
    id,
    title: `线程 ${id}`,
    events,
    createdAt: 1,
    updatedAt: 1,
    mode: 'planning',
    modelId: null,
    ...overrides,
  }
}

function headerOf(item: AgentConversation): Omit<AgentConversation, 'events'> {
  const header: Partial<AgentConversation> = { ...item }
  delete header.events
  return header as Omit<AgentConversation, 'events'>
}

function userEvent(id: string, content: string, createdAt = 1): AgentEvent {
  return { id, turnId: id, createdAt, type: 'user', content }
}

function assistantEvent(id: string, content: string, turnId: string, createdAt = 2): AgentEvent {
  return { id, turnId, createdAt, type: 'assistant', content }
}

function legacyState() {
  return {
    defaultMode: 'fast',
    activeConversationId: 'thread-a',
    activeByProject: { '/books/a': 'thread-a', '/books/b': 'thread-b' },
    conversations: [
      {
        id: 'thread-a',
        projectPath: '/books/a',
        chapterNumber: 1,
        title: '甲书线程',
        createdAt: 100,
        updatedAt: 200,
        mode: 'fast',
        modelId: 'model-a',
        messages: [
          { id: 'ua1', role: 'user', content: '写甲书第一章', createdAt: 110 },
          {
            id: 'aa1',
            role: 'assistant',
            content: '甲书大纲完成',
            createdAt: 120,
            toolCalls: [
              { id: 'ta1', toolName: 'draft', arguments: { chapter: 1 }, status: 'completed', result: 'ok' },
            ],
          },
          { id: 'sa1', role: 'system', content: '系统消息不应进入事件', createdAt: 130 },
        ],
      },
      {
        id: 'thread-b',
        projectPath: '/books/b',
        title: '乙书线程',
        createdAt: 300,
        updatedAt: 400,
        mode: 'planning',
        modelId: null,
        messages: [
          { id: 'ub1', role: 'user', content: '写乙书', createdAt: 310 },
          { id: 'ab1', role: 'assistant', content: '乙书收到', createdAt: 320 },
        ],
      },
    ],
  }
}

describe('AuthorThreadRepository 线程日志', () => {
  let dir: string
  const live = new Set<AuthorThreadRepository>()

  function openJournal() {
    const repo = new AuthorThreadRepository(dir)
    live.add(repo)
    return repo
  }

  function closeJournal(repo: AuthorThreadRepository) {
    if (live.delete(repo)) repo.close()
  }

  function writeLegacy(state: unknown) {
    fs.writeFileSync(path.join(dir, LEGACY_FILE), JSON.stringify({ state, version: 0 }, null, 2), 'utf8')
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-thread-journal-'))
  })

  afterEach(() => {
    for (const repo of live) {
      try { repo.close() } catch { /* 测试内异常时忽略二次关闭 */ }
    }
    live.clear()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  })

  it('把旧 JSON 的 messages/toolCalls 迁移一次，旧源保留，重开结果一致', () => {
    const legacy = legacyState()
    const legacyPath = path.join(dir, LEGACY_FILE)
    const legacyText = JSON.stringify({ state: legacy, version: 0 }, null, 2)
    fs.writeFileSync(legacyPath, legacyText, 'utf8')

    let repo = openJournal()
    const first = repo.read()

    expect(first.defaultMode).toBe('fast')
    expect(first.activeConversationId).toBe('thread-a')
    expect(first.activeByProject).toEqual({ '/books/a': 'thread-a', '/books/b': 'thread-b' })
    expect(first.conversations.map(item => item.id)).toEqual(['thread-b', 'thread-a'])

    const threadA = first.conversations.find(item => item.id === 'thread-a')!
    expect(threadA).toMatchObject({
      projectPath: '/books/a',
      chapterNumber: 1,
      title: '甲书线程',
      createdAt: 100,
      updatedAt: 200,
      mode: 'fast',
      modelId: 'model-a',
    })
    expect('messages' in threadA).toBe(false)
    expect(threadA.events.map(event => ({ id: event.id, type: event.type }))).toEqual([
      { id: 'ua1', type: 'user' },
      { id: 'aa1', type: 'assistant' },
      { id: 'ta1', type: 'tool' },
    ])
    expect(threadA.events[0]).toMatchObject({ content: '写甲书第一章', turnId: 'ua1', createdAt: 110 })
    expect(threadA.events[1]).toMatchObject({ content: '甲书大纲完成', turnId: 'ua1', createdAt: 120 })
    expect(threadA.events[2]).toMatchObject({
      turnId: 'ua1',
      createdAt: 120,
      toolCall: { id: 'ta1', toolName: 'draft', arguments: { chapter: 1 }, status: 'completed', result: 'ok' },
    })

    const threadB = first.conversations.find(item => item.id === 'thread-b')!
    expect(threadB.events.map(event => event.id)).toEqual(['ub1', 'ab1'])
    expect(threadB.events[0]).toMatchObject({ type: 'user', content: '写乙书' })
    expect(threadB.events[1]).toMatchObject({ type: 'assistant', content: '乙书收到' })

    expect(fs.existsSync(legacyPath)).toBe(true)
    expect(fs.readFileSync(legacyPath, 'utf8')).toBe(legacyText)
    expect(fs.existsSync(path.join(dir, JOURNAL_FILE))).toBe(true)

    closeJournal(repo)
    repo = openJournal()
    expect(repo.read()).toEqual(first)
    expect(fs.readFileSync(legacyPath, 'utf8')).toBe(legacyText)
    closeJournal(repo)
  })

  it('已有偏好记录时不会再次导入旧 JSON', () => {
    const legacyPath = path.join(dir, LEGACY_FILE)
    writeLegacy({
      defaultMode: 'planning',
      activeConversationId: 'original',
      activeByProject: {},
      conversations: [{
        id: 'original',
        title: '原始线程',
        createdAt: 1,
        updatedAt: 1,
        mode: 'planning',
        modelId: null,
        messages: [{ id: 'm1', role: 'user', content: '原始消息', createdAt: 1 }],
      }],
    })

    let repo = openJournal()
    expect(repo.read().conversations.map(item => item.id)).toEqual(['original'])
    closeJournal(repo)

    const edited = JSON.parse(fs.readFileSync(legacyPath, 'utf8'))
    edited.state.conversations.push({
      id: 'later',
      title: '后来追加的线程',
      createdAt: 2,
      updatedAt: 2,
      mode: 'planning',
      modelId: null,
      messages: [{ id: 'm2', role: 'user', content: '不应被导入', createdAt: 2 }],
    })
    fs.writeFileSync(legacyPath, JSON.stringify(edited, null, 2), 'utf8')

    repo = openJournal()
    const read = repo.read()
    expect(read.conversations.map(item => item.id)).toEqual(['original'])
    expect(read.conversations[0].events.map(event => event.id)).toEqual(['m1'])
    expect(fs.existsSync(legacyPath)).toBe(true)
    closeJournal(repo)
  })

  it('两本书的线程及同名事件 id 彼此隔离', () => {
    const repo = openJournal()
    const initial = saved({
      conversations: [
        thread('thread-a', [userEvent('shared', 'A 初始')], { projectPath: '/book/a', createdAt: 100 }),
        thread('thread-b', [userEvent('shared', 'B 初始')], { projectPath: '/book/b', createdAt: 200 }),
      ],
      activeConversationId: 'thread-a',
      activeByProject: { '/book/a': 'thread-a', '/book/b': 'thread-b' },
      defaultMode: 'fast',
    })
    repo.write(threadPatch(saved(), initial))

    let read = repo.read()
    expect(read.conversations.find(item => item.id === 'thread-a')!.events[0]).toMatchObject({ content: 'A 初始' })
    expect(read.conversations.find(item => item.id === 'thread-b')!.events[0]).toMatchObject({ content: 'B 初始' })

    const editedA = { ...initial.conversations[0], events: [userEvent('shared', 'A 更新')] }
    const AOnly = { ...initial, conversations: [editedA, initial.conversations[1]] }
    const editPatch = threadPatch(initial, AOnly)
    expect(editPatch.threads.map(item => item.header.id)).toEqual(['thread-a'])
    expect(editPatch.settings).toBeUndefined()
    repo.write(editPatch)

    read = repo.read()
    expect(read.conversations.find(item => item.id === 'thread-a')!.events[0]).toMatchObject({ content: 'A 更新' })
    expect(read.conversations.find(item => item.id === 'thread-b')!.events[0]).toMatchObject({ content: 'B 初始' })
    expect(read.activeByProject).toEqual({ '/book/a': 'thread-a', '/book/b': 'thread-b' })

    const clearedA = {
      ...AOnly,
      conversations: [AOnly.conversations[1]],
      activeConversationId: null,
      activeByProject: { '/book/b': 'thread-b' },
    }
    const clearPatch = threadPatch(AOnly, clearedA)
    expect(clearPatch.remove).toEqual(['thread-a'])
    expect(clearPatch.settings).toEqual({
      defaultMode: 'fast', activeConversationId: null, activeByProject: { '/book/b': 'thread-b' },
    })
    repo.write(clearPatch)

    read = repo.read()
    expect(read.conversations.map(item => item.id)).toEqual(['thread-b'])
    expect(read.conversations[0].events[0]).toMatchObject({ id: 'shared', content: 'B 初始' })

    closeJournal(repo)
    const reopened = openJournal()
    read = reopened.read()
    expect(read.conversations.map(item => item.id)).toEqual(['thread-b'])
    expect(read.conversations[0].events[0]).toMatchObject({ id: 'shared', content: 'B 初始' })
    expect(read.activeByProject).toEqual({ '/book/b': 'thread-b' })
    closeJournal(reopened)
  })

  it('添加、原地改同一事件、清空、删除线程都能跨重开持久化', () => {
    let repo = openJournal()
    const empty = saved()
    expect(repo.read()).toEqual(empty)

    const e1 = userEvent('e1', '第一版')
    const e2 = assistantEvent('a1', '回答', 'e1')
    const added = saved({
      conversations: [thread('thread-1', [e1, e2], { projectPath: '/book/a', chapterNumber: 1, createdAt: 100 })],
      activeConversationId: 'thread-1',
      activeByProject: { '/book/a': 'thread-1' },
    })
    repo.write(threadPatch(empty, added))
    expect(repo.read().conversations[0].events).toMatchObject([
      { id: 'e1', type: 'user', content: '第一版' },
      { id: 'a1', type: 'assistant', content: '回答' },
    ])

    const e1v2 = { ...e1, content: '第二版' } as AgentEvent
    const editedThread = { ...added.conversations[0], events: [e1v2, e2], updatedAt: 200 }
    const edited = { ...added, conversations: [editedThread] }
    const editPatch = threadPatch(added, edited)
    expect(editPatch.threads[0].events).toEqual([{ index: 0, event: e1v2 }])
    expect(editPatch.threads[0].remove).toEqual([])
    repo.write(editPatch)

    const read = repo.read()
    expect(read.conversations[0].events).toMatchObject([
      { id: 'e1', content: '第二版' },
      { id: 'a1', content: '回答' },
    ])
    expect(read.conversations[0].events).toHaveLength(2)

    const emptiedThread = { ...editedThread, events: [] }
    const emptied = { ...edited, conversations: [emptiedThread] }
    const emptyPatch = threadPatch(edited, emptied)
    expect(emptyPatch.threads[0]).toMatchObject({ events: [], remove: ['e1', 'a1'] })
    repo.write(emptyPatch)
    expect(repo.read().conversations).toHaveLength(1)
    expect(repo.read().conversations[0].events).toEqual([])

    closeJournal(repo)
    repo = openJournal()
    expect(repo.read().conversations).toHaveLength(1)
    expect(repo.read().conversations[0].events).toEqual([])

    const removed = { ...emptied, conversations: [], activeConversationId: null, activeByProject: {} }
    const removePatch = threadPatch(emptied, removed)
    expect(removePatch.remove).toEqual(['thread-1'])
    repo.write(removePatch)
    expect(repo.read().conversations).toEqual([])

    closeJournal(repo)
    repo = openJournal()
    expect(repo.read()).toEqual(saved())
    closeJournal(repo)

    const raw = new Database(path.join(dir, JOURNAL_FILE))
    try {
      expect(raw.prepare('SELECT COUNT(*) AS count FROM threads').get()).toEqual({ count: 0 })
      expect(raw.prepare('SELECT COUNT(*) AS count FROM events').get()).toEqual({ count: 0 })
    } finally {
      raw.close()
    }
  })

  it('事务中途失败时整体回滚，重开保持原状', () => {
    const repo = openJournal()
    const t1 = thread('t1', [userEvent('e1', 'one')], { title: '原一', createdAt: 100 })
    const t2 = thread('t2', [userEvent('e2', 'two')], { title: '原二', createdAt: 200 })
    const base = saved({
      conversations: [t1, t2],
      activeConversationId: 't1',
      activeByProject: { '/book/a': 't1', '/book/b': 't2' },
      defaultMode: 'fast',
    })
    repo.write(threadPatch(saved(), base))
    const baseline = repo.read()

    const edited = { ...t1, title: '改一', events: [userEvent('e1', 'one-updated')] }
    const brokenHeader = {
      id: 'broken', title: '坏线程', createdAt: 300, updatedAt: 300, mode: 'planning', modelId: null, marker: 10n,
    } as unknown as Omit<AgentConversation, 'events'>
    const failing: ThreadStoragePatch = {
      remove: ['t2'],
      threads: [
        { header: headerOf(edited), events: [{ index: 0, event: edited.events[0] }], remove: [] },
        { header: brokenHeader, events: [], remove: [] },
      ],
      settings: { defaultMode: 'planning', activeConversationId: null, activeByProject: {} },
    }

    expect(() => repo.write(failing)).toThrow()
    expect(repo.read()).toEqual(baseline)

    closeJournal(repo)
    const reopened = openJournal()
    expect(reopened.read()).toEqual(baseline)
    closeJournal(reopened)

    const raw = new Database(path.join(dir, JOURNAL_FILE))
    try {
      expect((raw.prepare("SELECT COUNT(*) AS count FROM threads WHERE id = 'broken'").get() as { count: number }).count).toBe(0)
      expect((raw.prepare("SELECT COUNT(*) AS count FROM threads WHERE id = 't2'").get() as { count: number }).count).toBe(1)
      const body = (raw.prepare("SELECT body FROM events WHERE thread = 't1' AND id = 'e1'").get() as { body: string }).body
      expect(JSON.parse(body)).toMatchObject({ id: 'e1', content: 'one' })
    } finally {
      raw.close()
    }
  })
})

describe('threadPatch', () => {
  it('快照未变化时返回空补丁', () => {
    const snapshot = saved({ conversations: [thread('t1', [userEvent('e1', 'hi')])] })
    expect(threadPatch(snapshot, snapshot)).toEqual({ remove: [], threads: [] })
  })

  it('只在设置变化时携带 settings', () => {
    const conversations: AgentConversation[] = []
    const previous = saved({ conversations })
    const next = saved({ conversations, defaultMode: 'fast', activeConversationId: 't1', activeByProject: { '/a': 't1' } })
    const patch = threadPatch(previous, next)
    expect(patch.settings).toEqual({ defaultMode: 'fast', activeConversationId: 't1', activeByProject: { '/a': 't1' } })
    expect(patch.remove).toEqual([])
    expect(patch.threads).toEqual([])
  })

  it('新增线程时携带完整 header 和全部事件', () => {
    const event = userEvent('e1', 'hello')
    const item = thread('t1', [event], { projectPath: '/book/a' })
    const patch = threadPatch(saved(), saved({ conversations: [item] }))
    expect(patch.remove).toEqual([])
    expect(patch.threads).toEqual([{ header: headerOf(item), events: [{ index: 0, event }], remove: [] }])
  })

  it('同一事件 id 原地改内容时只推送该事件', () => {
    const e1 = userEvent('e1', 'v1')
    const e2 = userEvent('e2', 'v2')
    const previous = saved({ conversations: [thread('t1', [e1, e2])] })
    const e1v2 = { ...e1, content: 'v1b' } as AgentEvent
    const nextThread = { ...previous.conversations[0], events: [e1v2, e2] }
    const patch = threadPatch(previous, saved({ conversations: [nextThread] }))
    expect(patch.threads).toHaveLength(1)
    expect(patch.threads[0].events).toEqual([{ index: 0, event: e1v2 }])
    expect(patch.threads[0].remove).toEqual([])
  })

  it('事件重排和追加按新位置推送', () => {
    const e1 = userEvent('e1', 'v1')
    const e2 = userEvent('e2', 'v2')
    const e3 = userEvent('e3', 'v3')
    const previous = saved({ conversations: [thread('t1', [e1, e2])] })
    const next = saved({ conversations: [thread('t1', [e2, e1, e3])] })
    const patch = threadPatch(previous, next)
    expect(patch.threads[0].events.map(item => [item.index, item.event.id])).toEqual([[0, 'e2'], [1, 'e1'], [2, 'e3']])
    expect(patch.threads[0].remove).toEqual([])
  })

  it('删除事件与清空事件分别落到 remove/events', () => {
    const e1 = userEvent('e1', 'v1')
    const e2 = userEvent('e2', 'v2')
    const previous = saved({ conversations: [thread('t1', [e1, e2])] })

    const removeOne = threadPatch(previous, saved({ conversations: [thread('t1', [e1])] }))
    expect(removeOne.threads).toEqual([{ header: headerOf(thread('t1', [])), events: [], remove: ['e2'] }])

    const clearAll = threadPatch(previous, saved({ conversations: [thread('t1', [])] }))
    expect(clearAll.threads[0].events).toEqual([])
    expect(clearAll.threads[0].remove).toEqual(['e1', 'e2'])
  })

  it('删除线程与按书清空只移除目标线程', () => {
    const ta = thread('ta', [], { projectPath: '/a' })
    const tb = thread('tb', [], { projectPath: '/b' })
    const previous = saved({ conversations: [ta, tb] })

    expect(threadPatch(previous, saved({ conversations: [tb] })).remove).toEqual(['ta'])
    expect(threadPatch(previous, saved({ conversations: [] })).remove).toEqual(['ta', 'tb'])
  })

  it('只改 header 时不重复推送事件', () => {
    const item = thread('t1', [userEvent('e1', 'v1')])
    const previous = saved({ conversations: [item] })
    const nextThread = { ...item, title: '新标题' }
    const patch = threadPatch(previous, saved({ conversations: [nextThread] }))
    expect(patch.threads).toEqual([{ header: headerOf(nextThread), events: [], remove: [] }])
  })
})
