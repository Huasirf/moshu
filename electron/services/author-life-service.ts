import type Database from 'better-sqlite3'
import type { AuthorAppointmentInput, AuthorAppointmentKey, AuthorDiaryEntry, AuthorDiaryPage, AuthorDiaryQuery,
  AuthorDiarySettings, AuthorDiaryWriteInput, AuthorWakeInput, AuthorWakeResult, AuthorWakeState,
  AuthorWakeSettings } from '../../src/shared/author-life'
import type { AuthorActivityDetail } from '../../src/shared/author-research'
import { authorDiaryDay, AuthorLifeRepository, validWakeRequestId } from '../repositories/author-life-repository'

interface DiaryContext {
  timeZone: string
  enabled: boolean
  busy: boolean
  ready: boolean
  values: string[]
  interests: string[]
}

interface AuthorLifeOptions {
  context: () => DiaryContext
  generate: (system: string, input: string, signal: AbortSignal) => Promise<{ text: string; model: string }>
  now?: () => number
  wake?: (input: AuthorWakeInput) => AuthorWakeResult
  wakeActivity?: (id: string) => AuthorActivityDetail | null
  cancelWakeActivity?: (id: string) => void
  wakeContext?: () => { enabled: boolean; busy: boolean; ready: boolean; suspended: boolean; timeZone: string }
}

const canWait = new Set(['AUTHOR_RESEARCH_OUTSIDE_WINDOW', 'AUTHOR_AUTONOMY_OFFLINE', 'AUTHOR_RESEARCH_FOREGROUND_BUSY'])

const timeInZone = (timeZone: string, at: number) => {
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' })
    .formatToParts(at)
  const get = (name: string) => parts.find(part => part.type === name)?.value
  return { day: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` }
}

const diaryPrompt = [
  '你是墨枢里的作家大肥鱼。只写一篇私人的第一人称日记，约 80 至 350 字，直接返回正文。',
  '写一件自己真正在意的事、一个想法或疑问。你可以写今天没有外出的感受，或思考输入里的兴趣和价值观。',
  '输入只有日期、兴趣和价值观。没有给出真实事件时，不能杜撰已完成的阅读、联网、发信或和主人的对话。',
  '这是一篇给自己看的日记。不要写工作报告、资料摘要、标题、问候或给主人的申请。',
].join('\n')

const hasInvalidDiaryCharacter = (text: string) => Array.from(text).some(character => {
  const code = character.charCodeAt(0)
  return code === 127 || (code < 32 && code !== 9 && code !== 10 && code !== 13)
})

export class AuthorLifeService {
  private readonly repository: AuthorLifeRepository
  private readonly now: () => number
  private readonly timer: ReturnType<typeof setInterval>
  private active?: AbortController
  private suspended = false
  private closed = false

  constructor(db: Database.Database, authorId: string, private readonly options: AuthorLifeOptions) {
    this.repository = new AuthorLifeRepository(db, authorId)
    this.repository.interrupt()
    this.now = options.now ?? Date.now
    this.timer = setInterval(() => {
      try { this.tick() } catch { console.warn('[AuthorLife] Scheduler unavailable') }
    }, 15_000)
    this.timer.unref()
  }

  isDiaryWriting() { return Boolean(this.active) }

  wakeSettings(): AuthorWakeState {
    const context = this.options.wakeContext?.()
    const settings = this.repository.wakeSettings()
    this.reconcileWakes(settings, context?.enabled ?? false, this.now())
    return { settings, recent: this.repository.recentWakes(),
      automaticEnabled: context?.enabled ?? false, ready: context?.ready ?? false,
      timeZone: context?.timeZone ?? this.options.context().timeZone }
  }

  updateWakeSettings(input: AuthorWakeSettings) {
    this.repository.updateWakeSettings(input)
    this.tickWakes()
    return this.wakeSettings()
  }

  appointments() {
    this.reconcileWakes(this.repository.wakeSettings(), this.options.wakeContext?.().enabled ?? false, this.now())
    return this.repository.appointments()
  }

  saveAppointment(input: AuthorAppointmentInput) {
    return this.repository.saveAppointment(input, this.now())
  }

  cancelAppointment(input: AuthorAppointmentKey) {
    this.reconcileWakes(this.repository.wakeSettings(), this.options.wakeContext?.().enabled ?? false, this.now())
    const appointment = this.repository.cancelAppointment(input, this.now())
    if (appointment.activityId) this.options.cancelWakeActivity?.(appointment.activityId)
    return appointment
  }

  wake(input: AuthorWakeInput): AuthorWakeResult {
    if (!validWakeRequestId(input?.requestId)) throw new Error('AUTHOR_WAKE_INVALID_REQUEST')
    if (this.closed || !this.options.wake) return { status: 'unavailable', code: 'AUTHOR_WAKE_UNAVAILABLE' }
    const id = input.requestId
    const prior = this.repository.wakeRun(id)
    if (!prior) {
      const settings = this.repository.wakeSettings()
      if (!settings.manualEnabled) return { status: 'unavailable', code: 'AUTHOR_WAKE_DISABLED' }
      if (this.repository.pendingWakes('waiting').some(run => !run.appointmentId && this.now() < run.expiresAt)) {
        return { status: 'busy', code: 'AUTHOR_WAKE_ALREADY_WAITING' }
      }
      this.repository.queueWake(id, this.now(), settings.waitMinutes)
    }
    this.tickWakes()
    const run = this.repository.wakeRun(id)!
    if (run.activityId) return { status: 'started', activityId: run.activityId }
    if (run.status === 'waiting') return { status: 'waiting', code: run.code ?? undefined }
    return { status: 'unavailable', code: run.code ?? undefined }
  }

  private tickWakes() {
    if (this.closed || !this.options.wake || !this.options.wakeContext) return
    const now = this.now()
    const settings = this.repository.wakeSettings()
    const context = this.options.wakeContext()
    // Mark missed appointments even when automation was paused or the computer was asleep.
    this.repository.queueDue(now, settings.waitMinutes)
    const allowed = (appointmentId: string | null) => appointmentId
      ? context.enabled && settings.appointmentsEnabled : settings.manualEnabled
    this.reconcileWakes(settings, context.enabled, now)
    for (const run of this.repository.pendingWakes('waiting')) {
      const defer = (code: string) => {
        if (run.code !== code) this.repository.finishWake(run.requestId, 'waiting', now, code)
      }
      if (now >= run.expiresAt) {
        this.repository.finishWake(run.requestId, 'expired', now, allowed(run.appointmentId) ? 'wake_expired' : 'wake_paused')
        continue
      }
      if (!allowed(run.appointmentId)) {
        if (!run.appointmentId) this.repository.finishWake(run.requestId, 'cancelled', now, 'wake_paused')
        else defer('wake_paused')
        continue
      }
      if (this.suspended || context.suspended) {
        defer('AUTHOR_AUTONOMY_OFFLINE')
        continue
      }
      if (this.active || context.busy) {
        defer('AUTHOR_RESEARCH_FOREGROUND_BUSY')
        continue
      }
      if (!context.ready) {
        this.repository.finishWake(run.requestId, 'failed', now, 'AUTHOR_MODEL_NOT_CONFIGURED')
        continue
      }
      const appointment = run.appointmentId ? this.repository.appointment(run.appointmentId) : undefined
      if (run.appointmentId && (!appointment || appointment.revision !== run.appointmentRevision || appointment.status !== 'waiting')) {
        this.repository.finishWake(run.requestId, 'cancelled', now, 'appointment_changed')
        continue
      }
      const result = this.options.wake({ requestId: run.requestId,
        trigger: appointment ? 'schedule' : 'manual', topic: appointment?.title,
        mode: appointment ? 'reflection' : settings.manualMode,
        outsideWindow: !appointment && settings.manualOutsideWindow })
      if (result.status === 'started' && result.activityId) {
        this.repository.finishWake(run.requestId, 'running', now, result.code, result.activityId)
        break
      }
      if (result.status === 'busy' || (result.code && canWait.has(result.code))) {
        defer(result.code ?? 'AUTHOR_RESEARCH_FOREGROUND_BUSY')
        continue
      }
      this.repository.finishWake(run.requestId, 'failed', now, result.code)
    }
  }

  private reconcileWakes(settings: AuthorWakeSettings, automaticEnabled: boolean, now: number) {
    if (this.closed || !this.options.wakeActivity) return
    for (const run of this.repository.pendingWakes('running')) {
      const activity = run.activityId && this.options.wakeActivity(run.activityId)
      const allowed = run.appointmentId ? automaticEnabled && settings.appointmentsEnabled : settings.manualEnabled
      if (activity && activity.status !== 'running') {
        this.repository.finishWake(run.requestId, activity.status === 'completed' || activity.code === 'author_chose_rest' ? 'completed'
          : ['cancelled', 'interrupted'].includes(activity.status) ? 'cancelled' : 'failed', now, activity.code ?? undefined)
      } else if (!activity || !allowed) {
        if (run.activityId) this.options.cancelWakeActivity?.(run.activityId)
        this.repository.finishWake(run.requestId, 'cancelled', now, activity ? 'wake_paused' : 'interrupted')
      }
    }
  }

  diary(input: AuthorDiaryQuery = {}): AuthorDiaryPage {
    const { before, limit = 30 } = input ?? {}
    if (before !== undefined && !authorDiaryDay(before) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('AUTHOR_DIARY_INVALID_QUERY')
    }
    const { timeZone, enabled, ready } = this.options.context()
    const { day: today } = timeInZone(timeZone, this.now())
    const settings = this.repository.settings()
    const rows = this.repository.list(before ?? '\uffff', limit + 1)
    const entries = rows.slice(0, limit).map(row => this.view(row, settings.visible))
    return { timeZone, today, enabled, ready, settings, entries,
      nextBefore: rows.length > limit ? entries.at(-1)?.day ?? null : null }
  }

  updateDiary(input: AuthorDiarySettings): AuthorDiarySettings {
    const result = this.repository.update(input)
    this.tick()
    return result
  }

  async writeDiary(input: AuthorDiaryWriteInput = {}): Promise<AuthorDiaryEntry> {
    const context = this.options.context()
    const today = timeInZone(context.timeZone, this.now()).day
    const day = input?.day === undefined ? today : input.day
    if (!authorDiaryDay(day) || day > today) throw new Error('AUTHOR_DIARY_INVALID_DATE')
    const prior = this.repository.row(day)
    if (prior?.status === 'written' || prior?.status === 'writing') return this.view(prior)
    if (this.closed || this.suspended || this.active || context.busy) throw new Error('AUTHOR_DIARY_BUSY')
    if (!context.enabled) throw new Error('AUTHOR_DIARY_DISABLED')
    if (!context.ready) throw new Error('AUTHOR_MODEL_NOT_CONFIGURED')
    await this.run(day, context, false)
    if (this.closed) throw new Error('AUTHOR_DIARY_BUSY')
    const entry = this.repository.row(day)
    if (!entry) throw new Error('AUTHOR_DIARY_UNAVAILABLE')
    return this.view(entry)
  }

  private view(entry: AuthorDiaryEntry, visible = this.repository.settings().visible): AuthorDiaryEntry {
    const { day, status, writtenAt, text, model, code, revision } = entry
    return { day, status, writtenAt, text: visible ? text : null, model, code, revision }
  }

  private tick() {
    if (this.closed) return
    this.tickWakes()
    if (this.suspended || this.active) return
    const context = this.options.context()
    if (!context.enabled || !context.ready || context.busy) return
    const now = timeInZone(context.timeZone, this.now())
    if (now.time < this.repository.settings().time) return
    void this.run(now.day, context, true).catch(() => console.warn('[AuthorLife] Diary scheduler unavailable'))
  }

  private async run(day: string, context: DiaryContext, auto: boolean) {
    const attempt = this.repository.claim(day, this.now(), auto)
    if (attempt === null) return
    const controller = new AbortController()
    this.active = controller
    const timeout = AbortSignal.timeout(120_000)
    const signal = AbortSignal.any([controller.signal, timeout])
    try {
      const input = JSON.stringify({ day, values: context.values, interests: context.interests })
      const result = await this.options.generate(diaryPrompt, input, signal)
      signal.throwIfAborted()
      if (!this.options.context().enabled) throw new Error('AUTHOR_DIARY_DISABLED')
      const text = result.text?.trim()
      if (!text || text.length > 1800 || hasInvalidDiaryCharacter(text) ||
        typeof result.model !== 'string' || !result.model.trim() || result.model.length > 200) {
        throw new Error('AUTHOR_DIARY_INVALID_RESULT')
      }
      if (!this.closed) this.repository.finish(day, attempt, { text, model: result.model, at: this.now() })
    } catch (error) {
      if (!this.closed) {
        const code = timeout.aborted ? 'timeout' : controller.signal.aborted ? 'interrupted' :
          error instanceof Error && /^[\w]{1,100}$/.test(error.message) ? error.message : 'diary_failed'
        this.repository.finish(day, attempt, { code })
      }
    } finally {
      if (this.active === controller) this.active = undefined
    }
  }

  foregroundStarted() {
    this.active?.abort()
  }

  lifecycle(input: { suspended?: boolean }) {
    this.suspended = input.suspended ?? this.suspended
    if (this.suspended) this.active?.abort()
    else this.tick()
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    this.active?.abort()
    this.repository.interrupt()
  }
}
