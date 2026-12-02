import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AuthorLessonAttempt, AuthorLessonFeedback, AuthorLessonFeedbackInput } from '../../shared/author-studio'
import { randomUUID } from '../../utils/id'
import './author-control-panels.css'

const labels = {
  heading: ['练习反馈', 'Exercise feedback', 'Отзывы об упражнениях'],
  attempt: ['已完成的练习', 'Completed exercise', 'Выполненное упражнение'],
  noAttempt: ['完成一道练习后，可以在这里反馈和提炼写作技法。', 'Complete an exercise to leave feedback and extract a writing technique here.', 'Выполните упражнение, чтобы оставить отзыв и выделить приём письма.'],
  answer: ['作者答卷', 'Author’s response', 'Ответ автора'],
  select: ['可选中一段答卷来定位反馈，选段最多 1600 字。', 'Select a passage to attach it to the feedback (up to 1,600 characters).', 'Можно выделить фрагмент ответа длиной до 1 600 символов.'],
  clearSelection: ['清除选段', 'Clear selection', 'Снять выделение'],
  feedback: ['你的反馈', 'Your feedback', 'Ваш отзыв'],
  placeholder: ['哪句话不自然？你希望作者怎么改，适用于什么情况？', 'What reads awkwardly? How should the author revise it, and when?', 'Что звучит неестественно? Как и в каких случаях это исправить?'],
  extract: ['保存反馈并提炼', 'Save and extract', 'Сохранить и выделить приём'],
  extracting: ['正在提炼…', 'Extracting…', 'Выполняется…'],
  retry: ['重试提炼', 'Retry extraction', 'Повторить обработку'],
  loading: ['正在读取答卷…', 'Loading response…', 'Загрузка ответа…'],
  loadError: ['无法读取这次答卷。', 'This response could not be loaded.', 'Не удалось загрузить ответ.'],
  retryLoad: ['重新读取', 'Reload', 'Перезагрузить'],
  extractError: ['提炼未完成。请检查作者模型或重试。', 'Extraction was incomplete. Check the author model or try again.', 'Не удалось выделить приём. Проверьте модель или повторите попытку.'],
  history: ['已有反馈', 'Feedback history', 'История отзывов'],
  candidate: ['已生成文风候选', 'Technique candidate created', 'Создан кандидат в приёмы'],
  unfinished: ['等待提炼', 'Awaiting extraction', 'Ожидает обработки'],
  openMemory: ['查看作者记忆', 'View author memory', 'Посмотреть память автора'],
} as const

type Label = (key: keyof typeof labels) => string
type Selection = NonNullable<AuthorLessonFeedbackInput['selection']>
const limit = 1600

// Textarea normalizes CRLF and CR to LF, while the saved answer keeps its original UTF-16 offsets.
function originalOffset(answer: string, offset: number) {
  let original = 0
  for (let rendered = 0; rendered < offset && original < answer.length; rendered++) {
    original += answer[original] === '\r' && answer[original + 1] === '\n' ? 2 : 1
  }
  return original
}

export interface AuthorLessonFeedbackPanelProps {
  attempts: Array<{ id: string; label: string }>
  load: (id: string) => Promise<AuthorLessonAttempt>
  submit: (input: AuthorLessonFeedbackInput) => Promise<AuthorLessonFeedback>
  modelReady: boolean
  openMemory: () => void
}

function FeedbackAttempt({ attemptId, load, submit, modelReady, openMemory, label, locale }: {
  attemptId: string
  label: Label
  locale: string
} & Pick<AuthorLessonFeedbackPanelProps, 'load' | 'submit' | 'modelReady' | 'openMemory'>) {
  const [attempt, setAttempt] = useState<AuthorLessonAttempt>()
  const [loadError, setLoadError] = useState(false)
  const [reload, setReload] = useState(0)
  const [text, setText] = useState('')
  const [selection, setSelection] = useState<Selection>()
  const [busy, setBusy] = useState(false)
  const [submitError, setSubmitError] = useState(false)
  const running = useRef(false)
  const lastRequest = useRef<AuthorLessonFeedbackInput | null>(null)
  const answerField = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let live = true
    void load(attemptId).then(next => {
      if (live) setAttempt(next)
    }, () => {
      if (live) setLoadError(true)
    })
    return () => { live = false }
  }, [attemptId, load, reload])

  async function extract(input: AuthorLessonFeedbackInput) {
    if (running.current || !modelReady) return
    running.current = true
    setBusy(true)
    setSubmitError(false)
    lastRequest.current = input
    try {
      const saved = await submit(input)
      setAttempt(previous => previous && {
        ...previous,
        feedback: [saved, ...previous.feedback.filter(item => item.requestId !== saved.requestId)],
      })
      setText(previous => previous.trim() === input.feedback.trim() ? '' : previous)
    } catch {
      setSubmitError(true)
      setReload(value => value + 1)
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  function saveFeedback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const feedback = text.trim()
    if (!attempt || !feedback || (selection && selection.end - selection.start > limit)) return
    const previous = lastRequest.current
    const requestId = previous?.feedback === feedback && previous.responseHash === attempt.responseHash &&
      previous.selection?.start === selection?.start && previous.selection?.end === selection?.end
      ? previous.requestId : randomUUID()
    void extract({ requestId, attemptId, responseHash: attempt.responseHash, feedback, ...(selection ? { selection } : {}) })
  }

  if (!attempt) return loadError ? <div className="author-control-actions">
    <p className="author-error" role="alert">{label('loadError')}</p>
    <button type="button" className="author-small-button" onClick={() => {
      setLoadError(false)
      setReload(value => value + 1)
    }}>{label('retryLoad')}</button>
  </div> : <p role="status" className="author-control-muted">{label('loading')}</p>

  const selectedText = selection && attempt.answer.slice(selection.start, selection.end)
  const invalidSelection = Boolean(selection && selection.end - selection.start > limit)
  return <>
    <form className="author-control-stack" onSubmit={saveFeedback}>
      <label className="author-control-field">
        <span>{label('answer')}</span>
        <textarea readOnly ref={answerField} rows={8} value={attempt.answer}
          onSelect={event => {
            const { selectionStart, selectionEnd } = event.currentTarget
            setSelection(selectionStart === selectionEnd ? undefined : {
              start: originalOffset(attempt.answer, selectionStart),
              end: originalOffset(attempt.answer, selectionEnd),
            })
          }} />
        <small className={invalidSelection ? 'author-error' : 'author-control-muted'}>{label('select')}</small>
      </label>
      {selectedText && <div className="author-control-selection">
        <blockquote>{selectedText.length > 180 ? `${selectedText.slice(0, 180)}…` : selectedText}</blockquote>
        <button type="button" className="author-small-button" onClick={() => {
          if (answerField.current) {
            const end = answerField.current.selectionEnd
            answerField.current.setSelectionRange(end, end)
          }
          setSelection(undefined)
        }}>{label('clearSelection')}</button>
      </div>}
      <label className="author-control-field">
        <span>{label('feedback')}</span>
        <textarea value={text} maxLength={limit} rows={4} required placeholder={label('placeholder')}
          disabled={busy} onChange={event => setText(event.currentTarget.value)} />
      </label>
      <div className="author-control-actions">
        <button type="submit" className="author-small-button" disabled={!modelReady || busy || !text.trim() || invalidSelection}>
          {label(busy ? 'extracting' : 'extract')}
        </button>
        {submitError && <p className="author-error" role="alert">{label('extractError')}</p>}
      </div>
    </form>
    {attempt.feedback.length > 0 && <section className="author-control-stack">
      <h4>{label('history')}</h4>
      {attempt.feedback.map(item => <article key={item.requestId} className="author-control-card">
        <header className="author-control-actions">
          <time className="author-control-muted" dateTime={new Date(item.createdAt).toISOString()}>
            {new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(item.createdAt)}
          </time>
          <small className="author-page-badge" data-state={item.candidateId ? 'ready' : 'pending'}>
            {label(item.candidateId ? 'candidate' : 'unfinished')}
          </small>
        </header>
        {item.selection && <blockquote>{attempt.answer.slice(item.selection.start, item.selection.end)}</blockquote>}
        <p className="author-control-prose">{item.feedback}</p>
        <div className="author-control-actions">
          {item.candidateId
            ? <button type="button" className="author-small-button" onClick={openMemory}>{label('openMemory')}</button>
            : <button type="button" className="author-small-button" disabled={busy || !modelReady}
                onClick={() => { void extract(item) }}>{label('retry')}</button>}
        </div>
      </article>)}
    </section>}
  </>
}

export default function AuthorLessonFeedbackPanel({ attempts, ...actions }: AuthorLessonFeedbackPanelProps) {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label: Label = key => t(`writingWorkspace.courses.feedback.${key}`, { defaultValue: labels[key][language] })
  const heading = useId()
  const [selected, setSelected] = useState('')
  const attemptId = attempts.find(item => item.id === selected)?.id ?? attempts[0]?.id
  return <section className="author-control-section" aria-labelledby={heading}>
    <h3 id={heading}>{label('heading')}</h3>
    {!attemptId ? <p className="author-control-muted">{label('noAttempt')}</p> : <>
      <label className="author-control-field">
        <span>{label('attempt')}</span>
        <select value={attemptId} onChange={event => setSelected(event.currentTarget.value)}>
          {attempts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      <FeedbackAttempt key={attemptId} attemptId={attemptId} label={label} locale={locale} {...actions} />
    </>}
  </section>
}
