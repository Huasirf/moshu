import { randomUUID } from 'node:crypto'
import type { BilibiliSubtitleResult } from './author-bilibili-subtitles'

interface Trial {
  senderId: number
  result: BilibiliSubtitleResult
  expiresAt: number
}

export class BilibiliSubtitleTrialStore {
  private readonly trials = new Map<string, Trial>()

  constructor(private readonly now: () => number = Date.now, private readonly lifetimeMs = 10 * 60_000) {}

  remember(senderId: number, result: BilibiliSubtitleResult): string | null {
    if ((result.status !== 'ready' && result.status !== 'partial') || result.cues.length === 0) return null
    const now = this.now()
    for (const [token, trial] of this.trials) {
      if (trial.expiresAt <= now) this.trials.delete(token)
    }
    while (this.trials.size >= 20) this.trials.delete(this.trials.keys().next().value!)
    const token = randomUUID()
    this.trials.set(token, { senderId, result, expiresAt: now + this.lifetimeMs })
    return token
  }

  get(senderId: number, token: string): BilibiliSubtitleResult | null {
    const trial = this.trials.get(token)
    if (!trial) return null
    if (trial.expiresAt <= this.now()) {
      this.trials.delete(token)
      return null
    }
    return trial.senderId === senderId ? trial.result : null
  }

  clear() {
    this.trials.clear()
  }
}
