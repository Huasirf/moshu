import { randomUUID } from 'node:crypto'
import type { PlatformPolicyDraft, PlatformPolicyEntry, PlatformPolicyProposal } from '../../src/shared/platform-policy'

const PROPOSAL_LIFETIME = 10 * 60 * 1000
const MAX_POLICY_CHARS = 12000
const MAX_ENTRY_CHARS = 4000

interface Storage {
  list(): PlatformPolicyEntry[]
  save(entries: PlatformPolicyEntry[]): void
  projectPath(): string | null
  projectIdentity(): unknown
}

export function createPlatformPolicyService(storage: Storage) {
  interface Pending extends PlatformPolicyProposal {
    projectPath: string
    projectIdentity: unknown
    expires: number
    expected: string
  }
  const pending = new Map<string, Pending>()
  return {
    list: storage.list,
    prepare(input: PlatformPolicyDraft): PlatformPolicyProposal {
      if (!input || !input.projectPath || storage.projectPath() !== input.projectPath) throw new Error('当前项目已更改，请重新打开发布预览。')
      if (input.kind !== 'prose' && input.kind !== 'review') throw new Error('请选择写作或审稿用途。')
      const text = typeof input.text === 'string' ? input.text.trim() : ''
      if (!text || text.length > MAX_ENTRY_CHARS) throw new Error('请填写 1 至 4000 字符的通用条文。')
      const all = storage.list()
      const existing = all.filter(entry => entry.kind === input.kind)
      if (existing.some(entry => entry.text === text)) throw new Error('平台中已有相同条文。')
      if (existing.reduce((length, entry) => length + entry.text.length, text.length) > MAX_POLICY_CHARS) {
        throw new Error('该用途的现有平台条文太长，请先在提示词设置中整理。')
      }
      const now = Date.now()
      for (const [key, candidate] of pending) {
        if (candidate.expires <= now || candidate.projectPath === input.projectPath && candidate.kind === input.kind) pending.delete(key)
      }
      const proposal: PlatformPolicyProposal = { id: randomUUID(), kind: input.kind, text, existing }
      pending.set(proposal.id, { ...proposal, projectPath: input.projectPath, projectIdentity: storage.projectIdentity(), expires: now + PROPOSAL_LIFETIME, expected: JSON.stringify(all) })
      return proposal
    },
    publish(id: string): PlatformPolicyEntry {
      const proposal = pending.get(id)
      if (!proposal || proposal.expires <= Date.now() || proposal.projectPath !== storage.projectPath() || proposal.projectIdentity !== storage.projectIdentity()) {
        pending.delete(id)
        throw new Error('发布预览已失效，请回到原书重新预览。')
      }
      const actual = storage.list()
      if (proposal.expected !== JSON.stringify(actual)) {
        pending.delete(id)
        throw new Error('平台条文已有更新，请核对后重新预览。')
      }
      const entry = { id: proposal.id, kind: proposal.kind, text: proposal.text, publishedAt: new Date().toISOString() }
      storage.save([...actual, entry])
      pending.delete(id)
      return entry
    },
    cancel(id: string): void {
      pending.delete(id)
    },
    remove(id: string): void {
      const actual = storage.list()
      if (actual.some(entry => entry.id === id)) storage.save(actual.filter(entry => entry.id !== id))
    },
  }
}
