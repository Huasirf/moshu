import type { AuthorLesson } from '../../shared/author-lessons'
import type { AuthorJob, AuthorLessonStage } from '../../shared/author-studio'

export const authorLessonStages = ['learn', 'transfer-1', 'transfer-2'] as const satisfies readonly AuthorLessonStage[]
const pendingStatuses = new Set<AuthorJob['status']>(['queued', 'running', 'waiting_input', 'cancelling'])

export function courseProgress(jobs: AuthorJob[], lessonId: string) {
  const attempts = jobs.filter(job => job.lessonId === lessonId && job.lessonStage != null)
  const byStage = authorLessonStages.map(stage => {
    const atStage = attempts.filter(job => job.lessonStage === stage)
    return {
      stage,
      latest: atStage[0],
      active: atStage.find(job => pendingStatuses.has(job.status)),
      completed: atStage.filter(job => job.status === 'completed'),
    }
  })
  const incomplete = byStage.find(entry => entry.completed.length === 0)
  return { byStage, latest: attempts[0], stage: incomplete?.stage, pending: Boolean(incomplete?.active) }
}

export type CourseProgress = ReturnType<typeof courseProgress>

export function lessonTask(lesson: AuthorLesson, stage: AuthorLessonStage): string {
  if (stage === 'learn') return lesson.task
  return stage === 'transfer-1' ? lesson.transferCases[0] : lesson.transferCases[1]
}
