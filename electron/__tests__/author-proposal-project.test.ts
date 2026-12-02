import Database from 'better-sqlite3'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AuthorConversationRepository } from '../repositories/author-conversation-repository'
import { AuthorShelfRepository } from '../repositories/author-shelf-repository'
import { AuthorConversationProposals } from '../services/author-conversation-proposals'
import { createProjectFromApprovedProposal } from '../controllers/project-controller'

const disposers: Array<() => Promise<void>> = []

describe('approved work proposal project handoff', () => {
  afterEach(async () => { for (const dispose of disposers.splice(0)) await dispose() })

  it('retains the independent shelf sample and creates the same target on an idempotent retry', async () => {
    const db = new Database(':memory:')
    const authorId = 'local-author'
    const conversation = new AuthorConversationRepository(db, authorId)
    const shelf = new AuthorShelfRepository(db, authorId)
    const proposals = new AuthorConversationProposals({
      conversation: () => conversation,
      shelf: () => shelf,
      timeZone: () => 'Asia/Shanghai',
      now: () => Date.parse('2026-11-27T10:00:00+08:00'),
      notify: () => {},
      generate: async () => ({ text: '第一章的独立样章。', model: 'synthetic-model' }),
    })
    const request = proposals.start({ requestId: 'project-flow', kind: 'work', topic: '港口灯火' })!
    await proposals.approve({ id: request.id, expectedRevision: 1, itemId: 'item-1' })
    const approved = proposals.approvedWork(request.id)!
    const parentPath = await mkdtemp(join(tmpdir(), 'moshu-proposal-project-'))
    disposers.push(async () => { db.close(); await rm(parentPath, { recursive: true, force: true }) })
    const first = createProjectFromApprovedProposal({ ...approved, parentPath })
    const second = createProjectFromApprovedProposal({ ...approved, parentPath })
    expect(second.path).toBe(first.path)
    const marker = JSON.parse(await readFile(join(first.path, '.moshu', 'author-proposal.json'), 'utf8'))
    expect(marker).toMatchObject({ workId: approved.workId })
    expect(await readFile(join(first.path, '.moshu', 'author-proposal.json'), 'utf8')).toBe(
      await readFile(join(second.path, '.moshu', 'author-proposal.json'), 'utf8'),
    )
    expect(approved.sample).toBe('第一章的独立样章。')
  })
})
