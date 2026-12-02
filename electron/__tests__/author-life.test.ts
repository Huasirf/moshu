import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthorConversationRepository } from '../repositories/author-conversation-repository'
import { AuthorGrowthRepository } from '../repositories/author-growth-repository'
import { AuthorLifeService } from '../services/author-life-service'
import type { AuthorActivityDetail } from '../../src/shared/author-research'
import type { AuthorWakeInput } from '../../src/shared/author-life'

const context = () => ({ timeZone: 'Asia/Shanghai', enabled: true, ready: true, busy: false,
  values: ['照顾人的处境'], interests: ['人物对白'] })
const reflection = { text: '我发现自己总想替人物解释。我想等一等，看他们会不会自己开口。', model: 'fixture-daily' }

afterEach(() => vi.useRealTimers())

describe('author diary', () => {
  it('writes once by local date with no network activity, and keeps the same entry after restart', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-26T13:29:59Z'))
    const db = new Database(':memory:')
    const generate = vi.fn(async () => reflection)
    let life = new AuthorLifeService(db, 'fixture-author', { context, generate })
    try {
      expect(life.diary()).toMatchObject({ today: '2026-11-26', entries: [] })
      await vi.advanceTimersByTimeAsync(15_000)
      const [page] = life.diary().entries
      expect(page).toMatchObject({ day: '2026-11-26', status: 'written', text: reflection.text, revision: 1 })
      expect(generate.mock.calls).toHaveLength(1)
      life.close()
      life = new AuthorLifeService(db, 'fixture-author', { context, generate })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await life.writeDiary()).toEqual(page)
      const settings = life.diary().settings
      life.updateDiary({ ...settings, visible: false })
      expect(life.diary().entries[0]).toMatchObject({ text: null, status: 'written' })
      expect((await life.writeDiary()).text).toBeNull()
      expect(generate).toHaveBeenCalledOnce()
      const tomorrow = Date.parse('2026-11-26T16:01:00Z')
      vi.setSystemTime(tomorrow)
      await expect(life.writeDiary({ day: '2026-11-25' })).resolves.toMatchObject({ day: '2026-11-25', writtenAt: tomorrow })
      expect(life.diary({ limit: 1 })).toMatchObject({ today: '2026-11-27', nextBefore: '2026-11-26' })
    } finally {
      life.close()
      db.close()
    }
  })

  it('allows one in-flight attempt, records interruption and safely retries it', async () => {
    const db = new Database(':memory:')
    let resolve!: (value: typeof reflection) => void
    const generate = vi.fn().mockImplementationOnce(() => new Promise(value => { resolve = value })).mockResolvedValue(reflection)
    const life = new AuthorLifeService(db, 'fixture-author', { context, generate })
    try {
      const writing = life.writeDiary()
      await expect(life.writeDiary()).resolves.toMatchObject({ status: 'writing', revision: 0 })
      life.foregroundStarted()
      resolve(reflection)
      await expect(writing).resolves.toMatchObject({ status: 'pending', code: 'interrupted' })
      expect(life.diary().entries).toHaveLength(1)
      await expect(life.writeDiary()).resolves.toMatchObject({ status: 'written', text: reflection.text, revision: 1 })
      expect(generate).toHaveBeenCalledTimes(2)
    } finally {
      life.close()
      db.close()
    }
  })
})

describe('author wakes and appointments', () => {
  const wakeFixture = (db: Database.Database) => {
    const activities = new Map<string, AuthorActivityDetail>()
    const availability = { enabled: true, busy: false, ready: true, suspended: false, timeZone: 'Asia/Shanghai' }
    const wake = vi.fn(({ requestId, topic, trigger }: AuthorWakeInput) => {
      const id = 'activity:' + requestId
      activities.set(id, { id, at: Date.now(), finishedAt: null, status: 'running', kind: 'reflection',
        title: topic ?? 'Fixture reflection', trigger: trigger ?? 'manual', code: null, events: [] })
      return { status: 'started' as const, activityId: id }
    })
    const cancelWakeActivity = vi.fn((id: string) => {
      const activity = activities.get(id)
      if (activity) activity.status = 'cancelled'
    })
    const create = () => new AuthorLifeService(db, 'fixture-author', { context: () => ({ ...context(), enabled: false }),
      generate: async () => reflection, wake, wakeActivity: id => activities.get(id) ?? null,
      cancelWakeActivity, wakeContext: () => availability })
    return { create, availability, activities, wake, cancelWakeActivity }
  }

  it('queues a busy manual wake, survives restart and replays the receipt without running twice', () => {
    vi.useFakeTimers()
    const db = new Database(':memory:')
    const fixture = wakeFixture(db)
    let life = fixture.create()
    try {
      fixture.availability.busy = true
      expect(life.wake({ requestId: 'one' })).toEqual({ status: 'waiting', code: 'AUTHOR_RESEARCH_FOREGROUND_BUSY' })
      expect(life.wake({ requestId: 'other' })).toMatchObject({ status: 'busy' })
      expect(fixture.wake).not.toHaveBeenCalled()
      life.close()
      life = fixture.create()
      fixture.availability.busy = false
      life.lifecycle({ suspended: false })
      const result = life.wake({ requestId: 'one' })
      expect(result).toEqual({ status: 'started', activityId: 'activity:one' })
      fixture.activities.get('activity:one')!.status = 'completed'
      life.lifecycle({ suspended: false })
      expect(life.wakeSettings().recent[0]).toMatchObject({ requestId: 'one', status: 'completed' })
      expect(life.wake({ requestId: 'one' })).toEqual(result)
      expect(fixture.wake).toHaveBeenCalledOnce()
      expect(fixture.wake).toHaveBeenCalledWith(expect.objectContaining({ outsideWindow: true, mode: 'available' }))
    } finally {
      life.close()
      db.close()
    }
  })

  it('recognizes missed slots after sleep, keeps each appointment revision unique and cancels a started wake', () => {
    vi.useFakeTimers()
    const db = new Database(':memory:')
    const fixture = wakeFixture(db)
    const life = fixture.create()
    try {
      const settings = life.wakeSettings().settings
      life.updateWakeSettings({ ...settings, appointmentsEnabled: true, waitMinutes: 1 })
      expect(() => life.updateWakeSettings(settings)).toThrow('AUTHOR_WAKE_REVISION_CONFLICT')
      const appointment = life.saveAppointment({ title: '检查对白里的迟疑', at: Date.now() + 1000 })
      life.lifecycle({ suspended: true })
      vi.advanceTimersByTime(75_000)
      expect(life.appointments()[0]).toMatchObject({ id: appointment.id, status: 'expired', code: 'wake_expired' })
      expect(fixture.wake).not.toHaveBeenCalled()
      const rescheduled = life.saveAppointment({ ...appointment, at: Date.now() + 30_000 })
      expect(rescheduled.revision).toBe(appointment.revision + 1)
      life.lifecycle({ suspended: false })
      vi.advanceTimersByTime(30_000)
      expect(fixture.wake).toHaveBeenCalledOnce()
      expect(fixture.wake).toHaveBeenCalledWith(expect.objectContaining({
        trigger: 'schedule', mode: 'reflection', outsideWindow: false, topic: appointment.title,
      }))
      expect(life.appointments()[0].status).toBe('running')
      expect(life.cancelAppointment(rescheduled).status).toBe('cancelled')
      expect(fixture.cancelWakeActivity).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(30_000)
      expect(fixture.wake).toHaveBeenCalledOnce()
    } finally {
      life.close()
      db.close()
    }
  })
})

describe('life inbox', () => {
  it('keeps one sourced question in the main thread and replays owner reply idempotently', () => {
    const db = new Database(':memory:')
    try {
      const at = Date.parse('2026-11-26T12:00:00Z')
      const growth = new AuthorGrowthRepository(db, 'fixture-author')
      const conversation = new AuthorConversationRepository(db, 'fixture-author')
      growth.settings({ ...growth.profile(), mailEnabled: true })
      const id = growth.record({ topic: '夜班', text: '她用动作让对班的人看见漏签。', referenceIds: ['ref-1'] },
        'Asia/Shanghai', at)!
      conversation.append({ key: 'growth:' + id, kind: 'observation', text: '她用动作让对班的人看见漏签。', at })
      const event = conversation.attachLegacyActivity(id, 'visit-1', '没被注意时，还要提醒吗？')!
      expect(event).toMatchObject({ id, kind: 'question', activityId: 'visit-1', answered: false })
      expect(conversation.page({}, at).events).toHaveLength(1)
      const input = { eventId: event.id, requestId: 'reply-1', text: '如果错过会造成风险，就直接提醒。' }
      const reply = conversation.reply(input, at + 10)
      expect(reply).toMatchObject({ kind: 'reply', sender: 'owner', replyToEventId: event.id, text: input.text })
      expect(conversation.reply(input, at + 20)).toEqual(reply)
      expect(() => conversation.reply({ ...input, text: '换掉刚才的话' }, at + 20))
        .toThrow('AUTHOR_CONVERSATION_REPLY_CONFLICT')
      const page = conversation.page({}, at + 20)
      expect(page.events).toHaveLength(2)
      expect(page.unread).toBe(0)
      expect(page.events[1]).toMatchObject({ answered: true, readAt: at + 10 })
    } finally { db.close() }
  })
})
