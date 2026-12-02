import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelProfile } from '../../src/shared/ipc-channels'
import { AuthorWritingExecutions } from '../services/author-writing-executions'

function profile(id: string, provider: 'deepseek' | 'gemini'): ModelProfile {
  return {
    id, provider, name: id, modelName: `fixture-${id}`, protocol: provider === 'gemini' ? 'gemini' : 'openai',
    baseUrl: 'http://127.0.0.1:48000', apiKey: 'fixture-only', maxTokens: 4096, temperature: 0.4,
    purposes: ['generation'],
  }
}

const project = 'fixture/book-a'
const sender = 11
const snapshot = 'snapshot-a'
const daily = profile('daily', 'deepseek')
const prose = profile('prose', 'gemini')

function fixture() {
  const models = new Map([[daily.id, daily], [prose.id, prose]])
  const executions = new AuthorWritingExecutions(
    model => JSON.stringify([model.id, model.modelName, model.baseUrl, model.maxTokens]),
    id => models.get(id),
  )
  return { executions, models }
}

afterEach(() => vi.useRealTimers())

describe('author writing execution bindings', () => {
  it('keeps both models for an existing task when the role selections change', () => {
    const { executions, models } = fixture()
    const first = executions.open(project, sender, snapshot, daily, prose)
    expect(first).toEqual({ id: expect.any(String), dailyModel: daily.modelName, proseModel: prose.modelName })
    const laterDaily = profile('later-daily', 'deepseek')
    const laterProse = profile('later-prose', 'gemini')
    models.set(laterDaily.id, laterDaily)
    models.set(laterProse.id, laterProse)
    const second = executions.open(project, sender, snapshot, laterDaily, laterProse)

    expect(executions.resolve(first.id, project, sender, snapshot, 'daily')).toBe(daily)
    expect(executions.resolve(first.id, project, sender, snapshot, 'prose')).toBe(prose)
    expect(executions.resolve(second.id, project, sender, snapshot, 'daily')).toBe(laterDaily)
    expect(executions.resolve(second.id, project, sender, snapshot, 'prose')).toBe(laterProse)
  })

  it('rejects a binding from another project, sender, or author snapshot', () => {
    const { executions } = fixture()
    const task = executions.open(project, sender, snapshot, daily, prose)

    expect(() => executions.resolve(task.id, 'fixture/book-b', sender, snapshot, 'prose')).toThrow('AUTHOR_WRITING_TASK_UNAVAILABLE')
    expect(() => executions.resolve(task.id, project, sender + 1, snapshot, 'prose')).toThrow('AUTHOR_WRITING_TASK_UNAVAILABLE')
    expect(() => executions.resolve(task.id, project, sender, 'snapshot-b', 'daily')).toThrow('AUTHOR_WRITING_TASK_UNAVAILABLE')
    expect(() => executions.resolve(undefined, project, sender, snapshot, 'daily')).toThrow('AUTHOR_WRITING_TASK_UNAVAILABLE')
  })

  it('stops when an assigned profile changes or disappears', () => {
    const { executions, models } = fixture()
    const task = executions.open(project, sender, snapshot, daily, prose)
    models.set(prose.id, { ...prose, maxTokens: prose.maxTokens * 2 })
    expect(() => executions.resolve(task.id, project, sender, snapshot, 'prose')).toThrow('AUTHOR_WRITING_MODEL_CHANGED')
    expect(executions.resolve(task.id, project, sender, snapshot, 'daily')).toBe(daily)
    models.delete(daily.id)
    expect(() => executions.resolve(task.id, project, sender, snapshot, 'daily')).toThrow('AUTHOR_WRITING_MODEL_CHANGED')
  })

  it('expires bindings and drops live bindings when the owner closes', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-26T00:00:00Z'))
    const { executions } = fixture()
    const task = executions.open(project, sender, snapshot, daily, prose)
    vi.setSystemTime(new Date('2026-11-27T00:00:00Z'))

    expect(() => executions.resolve(task.id, project, sender, snapshot, 'prose')).toThrow('AUTHOR_WRITING_TASK_UNAVAILABLE')
    const active = executions.open(project, sender, snapshot, daily, prose)
    expect(executions.resolve(active.id, project, sender, snapshot, 'daily')).toBe(daily)
    executions.clear()
    expect(() => executions.resolve(active.id, project, sender, snapshot, 'daily')).toThrow('AUTHOR_WRITING_TASK_UNAVAILABLE')
  })
})
