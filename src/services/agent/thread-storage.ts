import type { PersistStorage } from 'zustand/middleware'
import { globalEventBus } from '../../shared/event-bus'
import type { ThreadStoragePatch, SavedThreads } from '../../shared/author-thread-storage'
import { ipc } from '../ipc-client'

const empty: SavedThreads = { conversations: [], activeConversationId: null, activeByProject: {}, defaultMode: 'planning' }

/** React/store mutations preserve identity for unaffected threads and events. */
export function threadPatch(previous: SavedThreads, next: SavedThreads): ThreadStoragePatch {
  const patch: ThreadStoragePatch = { remove: [], threads: [] }
  if (previous.defaultMode !== next.defaultMode || previous.activeConversationId !== next.activeConversationId ||
    previous.activeByProject !== next.activeByProject) {
    patch.settings = { defaultMode: next.defaultMode, activeConversationId: next.activeConversationId, activeByProject: next.activeByProject }
  }
  if (previous.conversations === next.conversations) return patch
  const old = new Map(previous.conversations.map(item => [item.id, item]))
  for (const current of next.conversations) {
    const prior = old.get(current.id)
    old.delete(current.id)
    if (prior === current) continue
    const { events, ...header } = current
    const entry: ThreadStoragePatch['threads'][number] = { header, remove: [], events: [] }
    if (events !== prior?.events) {
      const oldEvents = new Map(prior?.events.map((event, index) => [event.id, { index, event }]))
      events.forEach((event, index) => {
        const before = oldEvents.get(event.id)
        if (before?.event !== event || before.index !== index) entry.events.push({ index, event })
        oldEvents.delete(event.id)
      })
      entry.remove = [...oldEvents.keys()]
    }
    patch.threads.push(entry)
  }
  patch.remove = [...old.keys()]
  return patch
}

let committed: SavedThreads
let loading: Promise<SavedThreads> | undefined
let pending: SavedThreads | undefined
let writing: Promise<void> | undefined

function load() {
  return loading ??= ipc.invoke('agent:threads-read').then(value => committed = value ?? empty).catch(error => {
    loading = undefined
    throw error
  })
}

async function flush() {
  try {
    await load()
    while (pending) {
      const next = pending
      pending = undefined
      const patch = threadPatch(committed, next)
      if (patch.settings || patch.remove.length || patch.threads.length) await ipc.invoke('agent:threads-write', patch)
      committed = next
    }
  } catch (error) {
    // Keep the last acknowledged snapshot. The next mutation retries outstanding changes.
    globalEventBus.emit('SYSTEM_NOTICE', { level: 'warn', message: String(error) })
  } finally { writing = undefined }
}

function save(next: SavedThreads) {
  pending = next
  return writing ??= flush()
}

export const threadStorage: PersistStorage<SavedThreads> = {
  getItem: async () => ({ state: await load(), version: 0 }),
  setItem: (_name, value) => save(value.state),
  removeItem: () => save(empty),
}
