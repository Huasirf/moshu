import { randomUUID } from 'node:crypto'
import type { AuthorWritingExecution } from '../../src/shared/author-core'
import type { ModelProfile } from '../../src/shared/ipc-channels'

interface BoundModel {
  id: string
  version: string
}

interface Binding {
  project: string
  sender: number
  snapshotId: string
  expiresAt: number
  daily: BoundModel
  prose: BoundModel
}

const bindingLifetime = 12 * 60 * 60 * 1000

export class AuthorWritingExecutions {
  private readonly bindings = new Map<string, Binding>()

  constructor(private readonly version: (model: ModelProfile) => string, private readonly lookup: (id: string) => ModelProfile | null | undefined) {}

  open(project: string, sender: number, snapshotId: string, daily: ModelProfile, prose: ModelProfile): AuthorWritingExecution {
    const now = Date.now()
    for (const [id, binding] of this.bindings) if (binding.expiresAt <= now) this.bindings.delete(id)
    if (this.bindings.size >= 4096) throw new Error('AUTHOR_WRITING_TOO_MANY_TASKS')
    const id = randomUUID()
    this.bindings.set(id, {
      project, sender, snapshotId, expiresAt: now + bindingLifetime,
      daily: { id: daily.id, version: this.version(daily) },
      prose: { id: prose.id, version: this.version(prose) },
    })
    return { id, dailyModel: daily.modelName, proseModel: prose.modelName }
  }

  resolve(id: string | undefined, project: string | undefined, sender: number | undefined, snapshotId: string, role: 'daily' | 'prose') {
    const binding = typeof id === 'string' ? this.bindings.get(id) : undefined
    if (!binding || binding.expiresAt <= Date.now() || binding.project !== project || binding.sender !== sender || binding.snapshotId !== snapshotId) {
      throw new Error('AUTHOR_WRITING_TASK_UNAVAILABLE')
    }
    const target = binding[role]
    const model = this.lookup(target.id)
    if (!model || this.version(model) !== target.version) throw new Error('AUTHOR_WRITING_MODEL_CHANGED')
    return model
  }

  clear() {
    this.bindings.clear()
  }
}
