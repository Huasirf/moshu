import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AUTHOR_LESSONS, type AuthorLesson } from '../../shared/author-lessons'
import type { AuthorJob, AuthorLessonStage } from '../../shared/author-studio'
import AuthorLessonFeedbackPanel, { type AuthorLessonFeedbackPanelProps } from './AuthorLessonFeedbackPanel'
import { authorLessonStages, lessonTask, type CourseProgress } from './author-course-progress'

type Label = (key: string) => string
type CourseBlock = 'loading' | 'loadError' | 'missingModel' | 'unavailable' | null
type AttemptLabels = Array<{ id: string; label: string }>

const retryStatuses = new Set<AuthorJob['status']>(['failed', 'cancelled', 'interrupted'])

const copy = {
  session: ['练习会话', 'Practice session', 'Сеанс практики'],
  history: ['全部练习历史', 'All practice history', 'Вся история упражнений'],
  current: ['当前会话', 'Current session', 'Текущий сеанс'],
  newSession: ['新建练习会话', 'New practice session', 'Новый сеанс практики'],
  missingModel: ['尚未配置作者模型', 'Author model required', 'Требуется модель автора'],
  unavailable: ['课程暂不可用', 'Lessons unavailable', 'Уроки недоступны'],
  submitting: ['正在提交', 'Submitting', 'Отправка'],
  lastAttempt: ['最近一次尝试', 'Latest attempt', 'Последняя попытка'],
  retry: ['重试练习', 'Retry exercise', 'Повторить упражнение'],
  modelFailure: ['本题的模型调用失败。', 'The model call for this exercise failed.', 'Вызов модели для этого упражнения завершился ошибкой.'],
  emptyAnswer: ['模型没有返回可用答卷。', 'The model did not return a usable response.', 'Модель не вернула пригодный ответ.'],
} as const

interface Props {
  lesson: AuthorLesson
  progress: CourseProgress
  label: Label
  jobLabel: Label
  locale: string
  conversationId: string | null
  conversations: Map<string, { title: string }>
  history: AuthorJob[]
  feedbackApi: Pick<AuthorLessonFeedbackPanelProps, 'load' | 'submit'>
  onSelectLesson: (id: string) => void
  onSelectConversation: (id: string) => void
  onNewConversation: () => void
  onRun: () => void
  onStop: (job: AuthorJob) => void
  onRetry: (job: AuthorJob) => void
  onConfigure: () => void
  onOpenMemory: () => void
  getError: (id: string) => string | undefined
  actionError: string
  retrySelected: string | null
  blocked: CourseBlock
  modelReady: boolean
  withInput: boolean
  busy: boolean
}

export default function AuthorCoursePanel({
  lesson, progress, label, jobLabel, locale, conversationId, conversations, history, feedbackApi,
  onSelectLesson, onSelectConversation, onNewConversation, onRun, onStop, onRetry,
  onConfigure, onOpenMemory, getError, actionError, retrySelected, blocked, modelReady, withInput, busy,
}: Props) {
  const { t } = useTranslation('sidebar')
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const local = (key: keyof typeof copy) => t(`writingWorkspace.courses.${key}`, { defaultValue: copy[key][language] })
  const [selectedStage, setSelectedStage] = useState<AuthorLessonStage>()
  const [showHistory, setShowHistory] = useState(false)
  const statusId = useId()
  const stage = selectedStage ?? progress.latest?.lessonStage ?? progress.stage ?? authorLessonStages[0]
  const viewed = progress.byStage[authorLessonStages.indexOf(stage)]
  const isNext = stage === progress.stage
  const current = viewed.active ?? viewed.latest
  const failure = viewed.latest && retryStatuses.has(viewed.latest.status) ? viewed.latest : undefined
  const currentError = failure && getError(failure.id)
  const attemptError = currentError === 'AUTHOR_MODEL_EMPTY' || currentError === 'AUTHOR_REPLY_EMPTY_DISPLAY' ? local('emptyAnswer')
    : currentError === 'AUTHOR_JOB_FAILED' ? local('modelFailure') : currentError
  const isSubmitting = isNext && busy && !viewed.active
  const blockedText = blocked === 'missingModel' || blocked === 'unavailable' ? local(blocked)
    : blocked ? jobLabel(blocked) : ''
  const badgeState = viewed.active || isSubmitting ? 'pending'
    : isNext && blocked ? 'blocked' : failure ? failure.status : isNext ? 'ready' : 'done'
  const badgeText = viewed.active ? jobLabel(`jobs.${viewed.active.status}`)
    : isSubmitting ? local('submitting') : isNext && blocked ? blockedText
      : failure ? jobLabel(`jobs.${failure.status}`) : label(isNext ? 'ready' : 'done')
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
  const labelsByConversation = new Map(
    [...conversations].map(([id, session], index) => [id, `${index + 1}. ${session.title}`]),
  )
  function attemptLabels(jobs: AuthorJob[], includeSession: boolean): AttemptLabels {
    return jobs.map(job => ({
      id: job.id,
      label: [
        includeSession ? labelsByConversation.get(job.conversationId) : undefined,
        label(`stages.${job.lessonStage}`),
        date.format(job.updatedAt),
      ].filter(Boolean).join(' · '),
    }))
  }
  const attempts = showHistory ? history : viewed.completed
  const canRun = isNext && !viewed.active && !blocked && !busy

  return <section className="author-studio-page author-studio-course-page" aria-label={label('title')}>
    <header className="author-page-heading">
      <div className="author-page-title">
        <h2>{label('title')}</h2>
        <p>{lesson.title} · {label(`stages.${stage}`)}</p>
      </div>
      <span className="author-page-badge" data-state={badgeState} role="status">{badgeText}</span>
    </header>
    <div className="author-page-content author-course-scroll">
      <div className="author-course-layout">
        <aside className="author-course-panel">
          <div className="author-control-stack">
            <label className="author-control-field">
              <span>{local('session')}</span>
              <select value={conversationId ?? ''} disabled={busy} onChange={event => onSelectConversation(event.currentTarget.value)}>
                {!conversationId && <option value="">{local('newSession')}</option>}
                {[...labelsByConversation].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
              </select>
            </label>
            <button type="button" className="author-small-button" disabled={busy} onClick={onNewConversation}>{local('newSession')}</button>
          </div>
          <label>{label('select')}
            <select value={lesson.id} disabled={busy} onChange={event => onSelectLesson(event.currentTarget.value)}>
              {AUTHOR_LESSONS.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>
          <div className="author-course-objective">
            <h3>{label('objective')} <small>v{lesson.version}</small></h3>
            <p>{lesson.objective}</p>
          </div>
          <ol className="author-course-steps">
            {progress.byStage.map(entry => {
              const unlocked = entry.stage === progress.stage || entry.completed.length > 0
              const state = entry.active ? 'pending' : entry.completed.length > 0 ? 'done' : !unlocked ? 'locked'
                : blocked ? 'blocked' : 'ready'
              return <li key={entry.stage} data-state={state}>
                <button type="button" disabled={!unlocked || busy} aria-current={stage === entry.stage ? 'step' : undefined}
                  onClick={() => { setSelectedStage(entry.stage); setShowHistory(false) }}>
                  <span>{label(`stages.${entry.stage}`)}</span><small>{state === 'blocked' ? blockedText : label(state)}</small>
                </button>
              </li>
            })}
          </ol>
        </aside>
        <div className="author-course-detail">
          <div className="author-course-panel author-course-question">
            <div className="author-course-task">
              <h3>{label('task')} · {label(`stages.${stage}`)}</h3>
              <p>{lessonTask(lesson, stage)}</p>
              {isNext && blockedText && <p id={statusId} className="author-control-muted">{blockedText}</p>}
              {isNext && <div className="author-control-actions">
                <button type="button" className="author-small-button" disabled={!canRun}
                  aria-describedby={blockedText ? statusId : undefined} onClick={() => {
                    setSelectedStage(stage)
                    setShowHistory(false)
                    onRun()
                  }}>{label(withInput ? 'runWithInput' : 'run')}</button>
                {blocked === 'missingModel' && <button type="button" className="author-small-button" onClick={onConfigure}>
                  {jobLabel('configure')}
                </button>}
              </div>}
              {current && <div className="author-control-actions">
                <span>{local('lastAttempt')} · {jobLabel(`jobs.${current.status}`)}</span>
                <time dateTime={new Date(current.updatedAt).toISOString()}>{date.format(current.updatedAt)}</time>
                {viewed.active && <button type="button" className="author-small-button"
                  disabled={busy || current.status === 'cancelling'} onClick={() => onStop(current)}>
                  {jobLabel('stop')}
                </button>}
                {isNext && failure && !viewed.active && <button type="button" className="author-small-button"
                  disabled={!canRun} aria-describedby={blockedText ? statusId : undefined}
                  onClick={() => onRetry(failure)}>{local('retry')}</button>}
              </div>}
              {failure && retrySelected === failure.id && <p className="author-retry-notice" role="status">{jobLabel('retryNotice')}</p>}
              {attemptError && <p className="author-error" role="alert">{attemptError}</p>}
              {actionError && <p className="author-error" role="alert">{actionError}</p>}
            </div>
            <details><summary>{label('instruction')}</summary><p>{lesson.instruction}</p></details>
            <details><summary>{label('rubric')}</summary>
              <ul>{lesson.rubric.map(item => <li key={item}>{item}</li>)}</ul>
            </details>
            {!progress.stage && <p>{label('startOver')}</p>}
          </div>
          <div className="author-course-history-toggle author-control-actions">
            <button type="button" className="author-small-button" aria-pressed={!showHistory} onClick={() => setShowHistory(false)}>
              {local('current')}
            </button>
            <button type="button" className="author-small-button" aria-pressed={showHistory} onClick={() => setShowHistory(true)}>
              {local('history')}
            </button>
          </div>
          <AuthorLessonFeedbackPanel key={showHistory ? 'history' : stage}
            {...feedbackApi} attempts={attemptLabels(attempts, showHistory)} modelReady={modelReady} openMemory={onOpenMemory} />
        </div>
      </div>
    </div>
  </section>
}
