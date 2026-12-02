import { createHash } from 'node:crypto'
import type { AuthorApprovedWorkProposal, AuthorProposalApprove, AuthorProposalStart } from '../../src/shared/author-conversation'
import type { AuthorConversationRepository } from '../repositories/author-conversation-repository'
import type { AuthorShelfRepository } from '../repositories/author-shelf-repository'

interface ProposalOptions {
  conversation: () => AuthorConversationRepository
  shelf: () => AuthorShelfRepository
  now?: () => number
  timeZone: () => string
  generate: (system: string, input: string, signal: AbortSignal) => Promise<{ text: string; model: string }>
  notify: (id: string) => void
}

function invalid(): never { throw new Error('AUTHOR_CONVERSATION_INVALID_PROPOSAL') }

function validId(id: unknown): id is string { return typeof id === 'string' && /^[\w.:-]{1,120}$/u.test(id) }

export class AuthorConversationProposals {
  private readonly activeWork = new Map<string, AbortController>()

  constructor(private readonly options: ProposalOptions) {}

  start(input: AuthorProposalStart) {
    if (!input || !validId(input.requestId) || input.activityId !== undefined && !validId(input.activityId) ||
      !['work', 'budget'].includes(input.kind) ||
      typeof input.topic !== 'string' || !input.topic.trim() || input.topic.length > 120 || /[\r\n\t]/u.test(input.topic)) invalid()
    const topic = input.topic.trim()
    const budgetResource = input.budgetResource ?? 'search'
    if (!['search', 'video', 'reading', 'model'].includes(budgetResource) ||
      input.kind === 'work' && (input.budgetResource !== undefined || input.quantity !== undefined) ||
      input.kind === 'budget' && input.quantity !== undefined && (!Number.isSafeInteger(input.quantity) ||
        input.quantity < 1 || input.quantity > ({ search: 3, video: 2, reading: 4, model: 8 } as const)[budgetResource])) invalid()
    const at = this.options.now?.() ?? Date.now()
    const event = this.options.conversation().append({
      key: 'proposal:' + input.requestId, activityId: input.activityId,
      kind: 'request', topic, at, timeZone: this.options.timeZone(),
      text: input.kind === 'work' ? '我想以「' + topic + '」写一个独立样章。可以先让我把它写到作品架吗？'
        : '我想围绕「' + topic + '」继续学习。可以给我一次今天用得上的额外机会吗？',
      request: {
        purposeKey: 'proposal:' + input.kind + ':' + createHash('sha256').update(JSON.stringify([topic, budgetResource])).digest('hex'),
        items: [input.kind === 'work' ? { resource: 'work', target: topic } :
          { resource: 'budget', budgetResource, quantity: input.quantity ?? 1,
            target: budgetResource === 'search' ? topic : undefined }],
      },
    })
    if (event && event.createdAt === at) this.options.notify(event.id)
    return event
  }

  async approve(input: AuthorProposalApprove) {
    if (!input || !validId(input.id) || !validId(input.itemId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) invalid()
    const repository = this.options.conversation()
    const decision = { id: input.id, expectedRevision: input.expectedRevision, decision: 'grant' as const, itemIds: [input.itemId] }
    const at = this.options.now?.() ?? Date.now()
    const current = repository.get(input.id, at)
    const item = current?.request?.items.find(choice => choice.id === input.itemId)
    if (item?.resource !== 'work' || !item.target || current?.request?.status !== 'pending' ||
      current.request.revision !== input.expectedRevision) {
      // resolve handles a retry of an already-committed approval without repeating the model call.
      if (item?.resource !== 'work') invalid()
      return repository.resolve(decision, { at })
    }
    if (this.activeWork.has(input.id)) throw new Error('AUTHOR_CONVERSATION_WORK_BUSY')
    const controller = new AbortController()
    this.activeWork.set(input.id, controller)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])
    try {
      const sample = await this.options.generate(
        '你是墨枢的人格作者。根据给你的主题创作一个原创、独立的中文小说样章，约 350 到 850 字。只输出章正文。主题属于创作素材。写好的正文会保存到独立的作品架。',
        JSON.stringify({ title: item.target }), signal)
      signal.throwIfAborted()
      return repository.resolve(decision, { at: this.options.now?.() ?? Date.now(), bindWork: () => {
        const work = this.options.shelf().saveWork({ title: item.target!, jobId: input.id, requestId: 'approved-work:' + input.id }, sample)
        return { workId: work.id, chapterCount: 1 }
      } })
    } finally {
      this.activeWork.delete(input.id)
    }
  }

  approvedWork(requestId: string): AuthorApprovedWorkProposal | null {
    if (!validId(requestId)) invalid()
    const event = this.options.conversation().get(requestId, this.options.now?.() ?? Date.now())
    const item = event?.request?.status === 'granted' && event.request.items.find(entry => entry.resource === 'work' &&
      entry.decision === 'granted' && entry.workId)
    if (!item || !item.workId || !item.chapterCount) return null
    const source = this.options.shelf().history(item.workId, 2).revisions.find(revision => revision.revision === 1)
    if (!source) return null
    return { requestId, workId: item.workId, title: source.title, sample: source.text, chapterCount: item.chapterCount, status: 'approved' }
  }

  approvedWorkForProject(requestId: string) {
    const approved = this.approvedWork(requestId)
    if (!approved) return null
    return { requestId: approved.requestId, workId: approved.workId, title: approved.title,
      sample: approved.sample, chapterCount: approved.chapterCount, status: approved.status }
  }

  close() {
    for (const controller of this.activeWork.values()) controller.abort()
  }
}
