import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { BookOpen, Link2, Pause, Play, Plus, RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ExperienceFeedback, ExperienceNote, ReadingBook, ReadingEnroll, ReadingMutation, ReadingPlan, ReadingPlanCreate, ReadingPlanMutation, ReadingPreview, ReadingScheduleRun, ReadingStep, SourceUse } from '../../shared/author-experience'
import { randomUUID } from '../../utils/id'
import { Button } from '../ui/Button'
import { confirm } from '../ui/Confirm'
import { NativeSelect } from '../ui/NativeSelect'
import AuthorReadingCraft from './AuthorReadingCraft'
import './author-control-panels.css'
import './author-reading.css'

export interface AuthorReadingPanelProps {
  listBooks: () => Promise<ReadingBook[]>
  pick: () => Promise<ReadingPreview | null>
  enroll: (input: ReadingEnroll) => Promise<unknown>
  step: (input: ReadingStep) => Promise<unknown>
  pause: (input: ReadingMutation) => Promise<unknown>
  listNotes: (sourceId: string) => Promise<ExperienceNote[]>
  listHistory?: (noteId: string) => Promise<ExperienceNote[]>
  setUsage: (input: ReadingMutation & { usage: SourceUse }) => Promise<unknown>
  setSchedule?: (input: ReadingMutation & { scheduled: boolean }) => Promise<unknown>
  remove: (input: ReadingMutation) => Promise<unknown>
  feedback: (input: ExperienceFeedback) => Promise<unknown>
  listPlans?: (sourceId: string) => Promise<ReadingPlan[]>
  createPlan?: (input: ReadingPlanCreate) => Promise<ReadingPlan>
  runPlan?: (input: ReadingPlanMutation) => Promise<ReadingPlan>
  pausePlan?: (input: ReadingPlanMutation) => Promise<ReadingPlan>
  rebind?: (input: ReadingMutation) => Promise<unknown>
  refreshSignal?: string | number
  focus?: { sourceId: string; noteId: string }
  openWorks?: () => void
}

type ReadingRange = Omit<ReadingEnroll, 'token'>
type Enrollment = { preview: ReadingPreview; range: ReadingRange; scheduled: boolean }
type NotesResult = { sourceId: string; entries?: ExperienceNote[]; failed?: boolean }

const usageOptions = ['private', 'trial', 'writing'] as const
const planStatusLabels = {
  ready: 'planReady', running: 'planRunning', paused: 'planPaused',
  completed: 'planCompleted', failed: 'planFailed', cancelled: 'planCancelled',
} as const
const strings = {
  shelf: ['书架', 'Bookshelf', 'Книжная полка'],
  import: ['添加 TXT', 'Add TXT', 'Добавить TXT'],
  refresh: ['刷新书架', 'Refresh bookshelf', 'Обновить полку'],
  empty: ['添加 TXT，从首章开始顺读。', 'Add a TXT novel to read from the first chapter.', 'Добавьте роман в TXT, чтобы начать с первой главы.'],
  wholeBook: ['从首章顺读全书', 'Read from the first chapter to the end', 'Читать с первой главы до конца'],
  selectRange: ['自选阅读范围', 'Choose a reading range', 'Выбрать диапазон чтения'],
  selectedRange: ['顺读所选章节', 'Read the selected chapters in order', 'Читать выбранные главы по порядку'],
  start: ['起始章', 'Start chapter', 'Начальная глава'],
  end: ['结束章', 'End chapter', 'Последняя глава'],
  scope: ['阅历用途', 'Allowed use', 'Использование'],
  private: ['仅私下学习', 'Private study', 'Личное изучение'],
  trial: ['可供试写', 'Allow practice drafts', 'Разрешить пробное письмо'],
  writing: ['可供正式创作', 'Allow use in writing', 'Разрешить использование в тексте'],
  importScope: ['阅读时，选定范围内的内容会分段发送给当前人格模型。', 'During reading, selected text is sent in sections to the configured persona model.', 'При чтении выбранный текст передаётся частями настроенной модели автора.'],
  emptyPreview: ['这个 TXT 没有可读内容。', 'This TXT contains no readable text.', 'В этом TXT нет текста для чтения.'],
  enroll: ['加入书架', 'Add to bookshelf', 'Добавить на полку'],
  enrollAgain: ['重新加入并从头开始', 'Add again and start over', 'Добавить заново и начать сначала'],
  enrollAgainHint: ['这份 TXT 以前从书架移除过。重新加入将建立新的阅读记录，已删除的进度和笔记不会恢复。', 'This TXT was previously removed. Adding it again creates a new reading record without restoring deleted progress or notes.', 'Этот TXT ранее удалили с полки. При повторном добавлении будет создана новая запись без восстановления удалённых заметок и прогресса.'],
  cancel: ['取消', 'Cancel', 'Отмена'],
  loading: ['正在读取…', 'Loading…', 'Загрузка…'],
  saving: ['正在保存…', 'Saving…', 'Сохранение…'],
  read: ['读下一段', 'Read next section', 'Читать следующий отрывок'],
  resume: ['继续阅读', 'Resume reading', 'Продолжить чтение'],
  repair: ['待补读 {{count}} 段', '{{count}} sections to revisit', 'Нужно перечитать: {{count}}'],
  repairNext: ['补读一段', 'Revisit one section', 'Перечитать отрывок'],
  reading: ['正在读…', 'Reading…', 'Чтение…'],
  ready: ['可阅读', 'Ready to read', 'Готово к чтению'],
  pause: ['暂停', 'Pause', 'Пауза'],
  paused: ['已暂停', 'Paused', 'Приостановлено'],
  complete: ['已读完所选范围', 'Selected range completed', 'Выбранный отрывок прочитан'],
  missing: ['需要重新定位原文件', 'Locate the original file again', 'Укажите исходный файл повторно'],
  rebind: ['重新定位 TXT', 'Locate TXT', 'Указать TXT'],
  progress: ['阅读进度', 'Reading progress', 'Прогресс чтения'],
  readCount: ['已读 {{done}} / {{total}} 段', '{{done}} / {{total}} sections read', 'Прочитано отрывков {{done}} / {{total}}'],
  nextChapter: ['下一章 · {{title}}', 'Next chapter · {{title}}', 'Следующая глава · {{title}}'],
  update: ['保存用途', 'Save allowed use', 'Сохранить разрешение'],
  useWarning: ['收窄用途会立即影响相关阅历的取用。', 'Narrowing the allowed use applies to linked experiences immediately.', 'Ограничение сразу применяется к связанным заметкам.'],
  schedule: ['允许自动续读', 'Allow automatic reading', 'Разрешить автоматическое чтение'],
  scheduleHint: ['应用运行期间按学习时段和额度续读，可随时暂停。', 'While the app is running, reading follows study hours and quotas. Pause at any time.', 'В открытом приложении чтение следует расписанию и лимитам. Его можно приостановить.'],
  scheduleOnboarding: ['开启后计入学习额度。关掉后可以手动读下一段。', 'Automatic reading uses the study quota. You can also read a section manually.', 'Автоматическое чтение расходует лимит. Отрывок можно прочитать вручную.'],
  scheduledWaiting: ['等待下一次定时续读。', 'Waiting for the next scheduled reading.', 'Ожидание следующего чтения по расписанию.'],
  scheduledPaused: ['继续一次阅读或重新启用定时续读后，才会恢复后台阅读。', 'Read a section or enable scheduling again to resume background reading.', 'Прочитайте отрывок или снова включите расписание для фонового чтения.'],
  scheduledLast: ['最近一次定时续读', 'Latest scheduled reading', 'Последнее чтение по расписанию'],
  scheduledOrdinal: ['第 {{ordinal}} 段', 'Section {{ordinal}}', 'Отрывок {{ordinal}}'],
  scheduledCompleted: ['已读完本段', 'Section completed', 'Отрывок прочитан'],
  scheduledFailed: ['本段未完成', 'Section incomplete', 'Отрывок не прочитан'],
  scheduledCancelled: ['已取消', 'Cancelled', 'Отменено'],
  scheduledInterrupted: ['上次运行中断', 'Previous run interrupted', 'Предыдущий запуск прерван'],
  scheduledRetry: ['保留当前进度，下一个学习日可以再试。', 'Progress was preserved. A later study day can retry this section.', 'Прогресс сохранён. В следующий день чтение можно повторить.'],
  scheduledTimeout: ['模型请求超时。', 'The model request timed out.', 'Время ожидания ответа модели истекло.'],
  scheduledPolicy: ['学习设置已更改。', 'Study settings changed.', 'Настройки обучения изменились.'],
  scheduledForeground: ['本次让行给前台任务。', 'This run yielded to a foreground task.', 'Этот запуск уступил место активной задаче.'],
  scheduledEvidence: ['模型返回的笔记未通过证据校验。', 'The model’s notes did not pass the evidence check.', 'Заметки модели не прошли проверку источников.'],
  remove: ['移除来源', 'Remove source', 'Удалить источник'],
  removeQuestion: ['移除这本书的阅读记录和关联阅历？原 TXT 文件会保留。', 'Remove reading records and experiences linked to this book? The original TXT will be kept.', 'Удалить записи и связанные заметки об этой книге? Исходный TXT сохранится.'],
  notes: ['阅读笔记', 'Reading notes', 'Заметки о чтении'],
  noNotes: ['还没有笔记。读完一段可以没有值得记录的发现。', 'No notes yet. The author can finish a section without saving a finding.', 'Пока нет заметок. Автор может прочитать отрывок без записи наблюдений.'],
  location: ['第 {{ordinal}} 段 · 第 {{start}}–{{end}} 行', 'Section {{ordinal}} · Lines {{start}}–{{end}}', 'Отрывок {{ordinal}} · Строки {{start}}–{{end}}'],
  resolvedAt: ['第 {{ordinal}} 段 · {{title}}', 'Section {{ordinal}} · {{title}}', 'Отрывок {{ordinal}} · {{title}}'],
  storyExperience: ['故事经验', 'Story experience', 'Сюжетный опыт'],
  situation: ['情境', 'Situation', 'Ситуация'],
  choice: ['人物选择', 'Character choice', 'Выбор персонажа'],
  consequence: ['后果', 'Consequence', 'Последствие'],
  reaction: ['当时的判断', 'First impression', 'Первое впечатление'],
  question: ['想弄清的事', 'Open question', 'Открытый вопрос'],
  resolution: ['后来的理解', 'Later understanding', 'Позднее понимание'],
  feedback: ['你的反馈', 'Your feedback', 'Ваш отзыв'],
  discuss: ['补充反馈', 'Add feedback', 'Добавить отзыв'],
  send: ['保存反馈', 'Save feedback', 'Сохранить отзыв'],
  feedbackHint: ['说说你同意什么，或在哪种情形下会有不同判断。', 'Say what you agree with, or when your judgment would differ.', 'Укажите, с чем вы согласны и когда оценили бы ситуацию иначе.'],
  proposePreference: ['将这条点评送交长期偏好审批', 'Propose this feedback as a long-term preference', 'Предложить отзыв как долговременное предпочтение'],
  openWorks: ['查看收藏与试写', 'View favorites and practice drafts', 'Посмотреть избранное и черновики'],
  showHistory: ['查看笔记历次修订', 'View note revisions', 'Посмотреть версии заметки'],
  revised: ['修订 {{revision}}', 'Revision {{revision}}', 'Редакция {{revision}}'],
  moreEvidence: ['后续证据', 'Later evidence', 'Последующие доказательства'],
  supports: ['支持原判断', 'Supports the original interpretation', 'Подтверждает исходное мнение'],
  revises: ['修正原判断', 'Revises the original interpretation', 'Исправляет исходное мнение'],
  reopens: ['重新打开问题', 'Reopens the question', 'Вновь открывает вопрос'],
  loadError: ['书架读取失败，可以刷新重试。', 'Could not load the bookshelf. Try refreshing.', 'Не удалось загрузить полку. Попробуйте обновить.'],
  notesError: ['笔记读取失败，可以刷新重试。', 'Could not load the reading notes. Try refreshing.', 'Не удалось загрузить заметки. Попробуйте обновить.'],
  mutationError: ['操作没有完成，请重试。', 'The operation did not complete. Try again.', 'Не удалось завершить операцию. Повторите попытку.'],
  changedError: ['这条记录已更新，请查看最新状态后重试。', 'This record changed. Review the latest state and try again.', 'Запись изменилась. Проверьте текущее состояние и повторите попытку.'],
  fileError: ['原文件无法读取或内容已变化，请重新定位原 TXT。', 'The original file is unavailable or changed. Locate the original TXT again.', 'Исходный файл недоступен или изменился. Найдите исходный TXT.'],
  previewExpired: ['所选 TXT 的预览已失效，请重新选择文件。', 'The TXT preview expired. Select the file again.', 'Срок предпросмотра TXT истёк. Выберите файл заново.'],
  invalidTxt: ['无法将所选文件读作纯文本，请另存为 UTF-8 TXT 后重试。', 'Could not read the selected file as plain text. Save it as a UTF-8 TXT and try again.', 'Не удалось прочитать выбранный файл. Сохраните его как TXT в UTF-8 и повторите попытку.'],
  largeTxt: ['这个 TXT 超过 32 MiB，请分成多个文件再添加。', 'This TXT exceeds 32 MiB. Split it into smaller files and try again.', 'Размер TXT превышает 32 МиБ. Разделите его на несколько файлов.'],
  sourceRemoved: ['这份 TXT 之前已从书架移除，请重新选择文件并确认从头建立阅读记录。', 'This TXT was removed from the bookshelf. Select it again and confirm a new reading record.', 'Этот TXT был удалён с полки. Выберите его снова и подтвердите создание новой записи.'],
  modelError: ['请在 API 设置中检查人格作者模型后重试。', 'Check the persona model in API settings and try again.', 'Проверьте модель автора в настройках API и повторите попытку.'],
  invalidReadingReply: ['模型未能返回可核验的阅读回执。已保留进度，可以继续试学。', 'The model did not return a verifiable reading receipt. Your progress was saved, and you can resume.', 'Модель не вернула проверяемое подтверждение чтения. Прогресс сохранён.'],
  invalidReadingCoverage: ['模型没有逐段引用当前正文，阅读进度未前进。请重试，或检查日常模型的 JSON 输出和思考额度。', 'The model did not quote each current section. Reading progress was not advanced. Retry, or check the daily model JSON output and thinking budget.', 'Модель не процитировала каждый текущий фрагмент. Прогресс чтения не продвинут. Повторите попытку или проверьте JSON-ответ и лимит рассуждений дневной модели.'],
  studyPlans: ['本书学习计划', 'Study plans', 'Планы обучения'],
  trial12: ['前 12 章试学', 'First 12 chapters', 'Первые 12 глав'],
  full: ['全书学习', 'Whole book', 'Вся книга'],
  planReady: ['待开始', 'Ready', 'Готово'],
  planRunning: ['学习中', 'Studying', 'Изучается'],
  planPaused: ['已暂停', 'Paused', 'Приостановлен'],
  planCompleted: ['已完成', 'Completed', 'Завершён'],
  planFailed: ['上次失败', 'Last run failed', 'Последний запуск не удался'],
  planCancelled: ['已取消', 'Cancelled', 'Отменён'],
  planProgress: ['已读 {{done}} / {{total}} 段', '{{done}} / {{total}} sections', '{{done}} / {{total}} отрывков'],
  planStart: ['开始', 'Start', 'Начать'],
  planResume: ['继续', 'Resume', 'Продолжить'],
  planPause: ['暂停计划', 'Pause plan', 'Приостановить план'],
} as const

type LabelKey = keyof typeof strings
type Label = (key: LabelKey, values?: Record<string, string | number>) => string

function currentRevision(book: ReadingBook): ReadingMutation {
  return { sourceId: book.id, expectedRevision: book.revision }
}

function displayError(cause: unknown): LabelKey {
  const code = String(cause)
  if (/AUTHOR_READING_SOURCE_REMOVED/u.test(code)) return 'sourceRemoved'
  if (/AUTHOR_READING_PREVIEW_EXPIRED/u.test(code)) return 'previewExpired'
  if (/AUTHOR_READING_(?:SOURCE_EMPTY|EMPTY_SOURCE)/u.test(code)) return 'emptyPreview'
  if (/AUTHOR_READING_SOURCE_TOO_LARGE/u.test(code)) return 'largeTxt'
  if (/AUTHOR_READING_SOURCE_(?:ENCODING|BINARY|FILE_TYPE)/u.test(code)) return 'invalidTxt'
  if (/AUTHOR_READING_INVALID_BATCH_COVERAGE/u.test(code)) return 'invalidReadingCoverage'
  if (/AUTHOR_READING_(?:INVALID_REPLY|INVALID_BATCH_COVERAGE|BAD_EVIDENCE)/u.test(code)) return 'invalidReadingReply'
  if (/(?:REVISION|CONFLICT|STALE)/u.test(code)) return 'changedError'
  if (/(?:SOURCE_(?:CHANGED|MISSING|UNAVAILABLE|READ_FAILED)|ENOENT|REBIND)/u.test(code)) return 'fileError'
  if (/AUTHOR_MODEL/u.test(code)) return 'modelError'
  return 'mutationError'
}

const scheduledStatus: Record<ReadingScheduleRun['status'], LabelKey> = {
  running: 'reading', completed: 'scheduledCompleted', failed: 'scheduledFailed',
  cancelled: 'scheduledCancelled', interrupted: 'scheduledInterrupted',
}

function ScheduledRunSummary({ book, label, locale }: { book: ReadingBook; label: Label; locale: string }) {
  const run = book.lastScheduledRun
  if (!run) return book.scheduled ? <p className="author-control-muted">
    {label(book.state === 'paused' ? 'scheduledPaused' : 'scheduledWaiting')}
  </p> : null
  const at = run.finishedAt ?? run.startedAt
  let reason: LabelKey | undefined
  if (run.reason === 'timeout') reason = 'scheduledTimeout'
  else if (run.reason === 'AUTHOR_RESEARCH_POLICY_CHANGED') reason = 'scheduledPolicy'
  else if (run.reason === 'AUTHOR_RESEARCH_FOREGROUND_BUSY') reason = 'scheduledForeground'
  else if (run.reason?.startsWith('AUTHOR_READING_SOURCE_')) reason = 'fileError'
  else if (run.reason?.startsWith('AUTHOR_MODEL')) reason = 'modelError'
  else if (run.reason === 'AUTHOR_READING_BAD_EVIDENCE' || run.reason === 'AUTHOR_READING_INVALID_REPLY') reason = 'scheduledEvidence'
  else if (run.reason === 'AUTHOR_READING_INVALID_BATCH_COVERAGE') reason = 'invalidReadingCoverage'
  return <div className="author-control-muted">
    <p>
      <strong>{label('scheduledLast')}</strong> · {label(scheduledStatus[run.status])}
      {run.ordinal != null && <> · {label('scheduledOrdinal', { ordinal: run.ordinal })}</>}
      {' · '}
      {at != null ? <time dateTime={new Date(at).toISOString()}>
        {new Date(at).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}
      </time> : <time dateTime={run.day}>{run.day}</time>}
    </p>
    {reason && <p>{label(reason)}</p>}
    {book.scheduled && book.state === 'paused' && <p>{label('scheduledPaused')}</p>}
    {book.scheduled && book.state === 'ready' && run.status !== 'completed' && run.status !== 'running' &&
      <p>{label('scheduledRetry')}</p>}
  </div>
}

function UseOptions({ label }: { label: Label }) {
  return usageOptions.map(value => <option key={value} value={value}>{label(value)}</option>)
}

function EnrollmentForm({ value, onChange, onSubmit, dismiss, busy, label }: {
  value: Enrollment
  onChange: (value: Enrollment) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  dismiss: () => void
  busy: boolean
  label: Label
}) {
  const { preview, range } = value
  const ends = preview.chapters.filter(chapter => chapter.startOrdinal >= range.startOrdinal)
  const wholeBook = range.startOrdinal === preview.chapters[0]?.startOrdinal &&
    range.endOrdinal === preview.chapters.at(-1)?.endOrdinal
  const setRange = (patch: Partial<ReadingRange>) => onChange({ ...value, range: { ...range, ...patch } })
  return <form className="author-control-card author-reading-enrollment" onSubmit={onSubmit}>
    <strong className="author-reading-wrap">{preview.title}</strong>
    {preview.previouslyRemoved && <p className="author-control-muted">{label('enrollAgainHint')}</p>}
    {preview.chapters.length > 0 ? <>
      <p className="author-control-muted">{label(wholeBook ? 'wholeBook' : 'selectedRange')}</p>
      <label className="author-control-field author-reading-enroll-use">{label('scope')}
        <NativeSelect disabled={busy} value={range.usage}
          onChange={event => setRange({ usage: event.target.value as SourceUse })}><UseOptions label={label} /></NativeSelect>
      </label>
      <label className="author-control-checkbox">
        <input type="checkbox" checked={value.scheduled} disabled={busy}
          onChange={event => onChange({ ...value, scheduled: event.currentTarget.checked })} />
        {label('schedule')}
      </label>
      <p className="author-control-muted">{label('scheduleOnboarding')}</p>
      <details className="author-reading-experience">
        <summary>{label('selectRange')}</summary>
        <div className="author-reading-range">
          <label className="author-control-field">{label('start')}
            <NativeSelect aria-label={label('start')} disabled={busy} value={range.startOrdinal} onChange={event => {
              const startOrdinal = Number(event.target.value)
              const first = preview.chapters.find(chapter => chapter.startOrdinal === startOrdinal)
              if (first) setRange({ startOrdinal, endOrdinal: Math.max(first.endOrdinal, range.endOrdinal) })
            }}>
              {preview.chapters.map(chapter => <option key={chapter.startOrdinal} value={chapter.startOrdinal}>{chapter.title}</option>)}
            </NativeSelect>
          </label>
          <label className="author-control-field">{label('end')}
            <NativeSelect aria-label={label('end')} disabled={busy} value={range.endOrdinal}
              onChange={event => setRange({ endOrdinal: Number(event.target.value) })}>
              {ends.map(chapter => <option key={chapter.endOrdinal} value={chapter.endOrdinal}>{chapter.title}</option>)}
            </NativeSelect>
          </label>
        </div>
      </details>
      <p className="author-control-muted">{label('importScope')}</p>
    </> : <p className="author-control-muted">{label('emptyPreview')}</p>}
    <div className="author-control-actions">
      <Button type="submit" size="sm" disabled={busy || !preview.chapters.length}>
        {label(preview.previouslyRemoved ? 'enrollAgain' : 'enroll')}
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={dismiss}>{label('cancel')}</Button>
    </div>
  </form>
}

function ReadingProgress({ book, label }: { book: ReadingBook; label: Label }) {
  const total = book.endOrdinal - book.startOrdinal + 1
  const done = Math.min(total, Math.max(0, book.nextOrdinal - book.startOrdinal - (book.pendingRepairs ?? 0)))
  return <div className="author-reading-progress">
    <progress max={total} value={done} aria-label={label('progress')} />
    <span>{label('readCount', { done, total })}</span>
    {Boolean(book.pendingRepairs) && <span>{label('repair', { count: book.pendingRepairs! })}</span>}
    {book.chapterTitle && done < total && <span>{label('nextChapter', { title: book.chapterTitle })}</span>}
  </div>
}

function ReadingNote({ note, label, disabled, onFeedback, allowProposal, loadHistory }: {
  note: ExperienceNote
  label: Label
  disabled: boolean
  onFeedback: (input: ExperienceFeedback) => Promise<boolean>
  allowProposal: boolean
  loadHistory?: (id: string) => Promise<ExperienceNote[]>
}) {
  const feedbackId = useId()
  const [draft, setDraft] = useState<{ text: string; requestId: string; proposePreference?: boolean }>()
  const [history, setHistory] = useState<{ revision: number; entries: ExperienceNote[]; failed?: boolean }>()
  const [historyOpen, setHistoryOpen] = useState(false)
  useEffect(() => {
    if (!historyOpen || !loadHistory) return
    let live = true
    void loadHistory(note.id).then(entries => {
      if (live) setHistory({ revision: note.revision, entries })
    }, () => { if (live) setHistory({ revision: note.revision, entries: [], failed: true }) })
    return () => { live = false }
  }, [historyOpen, loadHistory, note.id, note.revision])
  const fields: readonly [LabelKey, string | undefined][] = [
    ['reaction', note.reaction], ['question', note.question], ['resolution', note.resolution], ['feedback', note.feedback],
  ]
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = draft?.text.trim()
    if (!draft || !value) return
    if (await onFeedback({ id: note.id, expectedRevision: note.revision, text: value, requestId: draft.requestId,
      ...(allowProposal && draft.proposePreference ? { proposePreference: true } : {}) })) setDraft(undefined)
  }

  return <article id={'reading-note-' + note.id} className="author-control-card author-reading-note">
    <header>
      {note.chapterTitle && <strong>{note.chapterTitle}</strong>}
      <span className="author-control-muted">{label('location', { ordinal: note.ordinal, start: note.startLine, end: note.endLine })}</span>
    </header>
    <p className="author-control-prose">{note.notice}</p>
    <AuthorReadingCraft note={note} />
    {fields.some(([, value]) => value) && <dl className="author-reading-note-fields">
      {fields.map(([key, value]) => value && <div key={key}>
        <dt>{label(key)}</dt><dd className="author-control-prose">{value}
          {key === 'resolution' && note.resolvedAt && <p className="author-control-muted">
            {label('resolvedAt', { ordinal: note.resolvedAt.ordinal, title: note.resolvedAt.chapterTitle })}
          </p>}
        </dd>
      </div>)}
    </dl>}
    {note.experience && <details className="author-reading-experience">
      <summary>{label('storyExperience')}</summary>
      <dl className="author-reading-note-fields">
        <div><dt>{label('situation')}</dt><dd className="author-control-prose">{note.experience.situation}</dd></div>
        <div><dt>{label('choice')}</dt><dd className="author-control-prose">{note.experience.choice}</dd></div>
        <div><dt>{label('consequence')}</dt><dd className="author-control-prose">{note.experience.consequence}</dd></div>
      </dl>
    </details>}
    {Boolean(note.revisits?.length) && <details className="author-reading-experience">
      <summary>{label('moreEvidence')}</summary>
      <dl className="author-reading-note-fields">
        {note.revisits?.map((item, index) => <div key={`${item.ordinal}:${item.start}:${index}`}>
          <dt>{label(item.verdict)} · {label('resolvedAt', { ordinal: item.ordinal, title: item.chapterTitle })}</dt>
          <dd>{item.summary}<blockquote>{item.quote}</blockquote></dd>
        </div>)}
      </dl>
    </details>}
    {loadHistory && note.revision > 1 && <details className="author-reading-experience"
      onToggle={event => setHistoryOpen(event.currentTarget.open)}>
      <summary>{label('showHistory')}</summary>
      {history?.revision !== note.revision ? <p role="status">{label('loading')}</p>
        : history.failed ? <p role="alert">{label('notesError')}</p>
        : <ul className="author-reading-history">{history.entries.map(entry => <li key={entry.revision}>
          <strong>{label('revised', { revision: entry.revision })}</strong>
          <p>{entry.notice}</p>
          {entry.resolution && <p>{entry.resolution}</p>}
          <AuthorReadingCraft note={entry} />
        </li>)}</ul>}
    </details>}
    {draft ? <form className="author-control-stack" onSubmit={event => void submit(event)}>
      <label className="author-control-field" htmlFor={feedbackId}>{label('feedbackHint')}
        <textarea id={feedbackId} required rows={3} maxLength={500} value={draft.text} disabled={disabled}
          onChange={event => setDraft({ ...draft, text: event.target.value, requestId: randomUUID() })} />
      </label>
      {allowProposal && <label>
        <input type="checkbox" disabled={disabled} checked={Boolean(draft.proposePreference)}
          onChange={event => setDraft({ ...draft, proposePreference: event.target.checked, requestId: randomUUID() })} /> {label('proposePreference')}
      </label>}
      <div className="author-control-actions">
        <button type="submit" className="author-small-button" disabled={disabled || !draft.text.trim()}>{label('send')}</button>
        <button type="button" className="author-small-button" disabled={disabled} onClick={() => setDraft(undefined)}>{label('cancel')}</button>
      </div>
    </form> : <button type="button" className="author-small-button author-reading-inline" disabled={disabled}
      onClick={() => setDraft({ text: '', requestId: randomUUID() })}>{label('discuss')}</button>}
  </article>
}

export default function AuthorReadingPanel({
  listBooks, pick, enroll, step, pause, listNotes, listHistory, setUsage, setSchedule, remove, feedback, rebind, refreshSignal, focus, openWorks,
  listPlans, createPlan, runPlan, pausePlan,
}: AuthorReadingPanelProps) {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label: Label = (key, values) => t(`writingWorkspace.reading.${key}`, { defaultValue: strings[key][language], ...values })
  const headingId = useId()
  const notesHeadingId = useId()
  const scheduleHintId = useId()
  const [books, setBooks] = useState<ReadingBook[]>()
  const [booksError, setBooksError] = useState(false)
  const [notes, setNotes] = useState<NotesResult>()
  const [selectedId, setSelectedId] = useState<string | undefined>(focus?.sourceId)
  const [enrollment, setEnrollment] = useState<Enrollment>()
  const [usageEdit, setUsageEdit] = useState<{ sourceId: string; revision: number; value: SourceUse }>()
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState<LabelKey>()
  const [pending, setPending] = useState(false)
  const [readingId, setReadingId] = useState<string>()
  const [plans, setPlans] = useState<ReadingPlan[]>([])
  const [startingPlan, setStartingPlan] = useState<string>()
  const planAction = useRef(false)
  const alive = useRef(true)
  const mutation = useRef(false)
  const running = useRef(false)
  const book = books?.find(item => item.id === selectedId) ?? books?.[0]
  const sourceId = book?.id
  const bookRevision = book?.revision
  const noteResult = notes?.sourceId === sourceId ? notes : undefined
  useEffect(() => {
    if (focus?.sourceId) setSelectedId(focus.sourceId)
  }, [focus])
  useEffect(() => {
    if (focus?.sourceId === sourceId && focus?.noteId && noteResult?.entries) {
      document.getElementById('reading-note-' + focus.noteId)?.scrollIntoView({ block: 'nearest' })
    }
  }, [focus, sourceId, noteResult])

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const next = await listBooks()
        if (active) {
          setBooks(next)
          setBooksError(false)
        }
      } catch {
        if (active) setBooksError(true)
      } finally {
        if (active) timer = setTimeout(() => void load(), 5000)
      }
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [listBooks, refresh, refreshSignal])

  useEffect(() => {
    if (!sourceId) return
    let active = true
    void listNotes(sourceId).then(entries => {
      if (active) setNotes({ sourceId, entries })
    }, () => {
      if (active) setNotes(previous => ({ sourceId, failed: true, entries: previous?.sourceId === sourceId ? previous.entries : undefined }))
    })
    return () => { active = false }
  }, [listNotes, sourceId, bookRevision, refresh, refreshSignal])

  useEffect(() => {
    if (!sourceId || !listPlans) { setPlans([]); return }
    let active = true
    void listPlans(sourceId).then(result => { if (active) setPlans(result) }, () => { if (active) setPlans([]) })
    return () => { active = false }
  }, [listPlans, sourceId, bookRevision, refresh, refreshSignal])

  const reload = () => setRefresh(value => value + 1)

  async function mutate(operation: () => Promise<unknown>) {
    if (mutation.current) return false
    mutation.current = true
    setPending(true)
    setError(undefined)
    try {
      await operation()
      return true
    } catch (cause) {
      if (alive.current) setError(displayError(cause))
      return false
    } finally {
      mutation.current = false
      if (alive.current) {
        setPending(false)
        reload()
      }
    }
  }

  async function chooseFile() {
    await mutate(async () => {
      const preview = await pick()
      if (!preview || !alive.current) return
      const first = preview.chapters[0]
      const last = preview.chapters.at(-1)
      setEnrollment({ preview, scheduled: true,
        range: { startOrdinal: first?.startOrdinal ?? 0, endOrdinal: last?.endOrdinal ?? 0, usage: 'private' } })
    })
  }

  async function addBook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!enrollment) return
    const { preview, range, scheduled } = enrollment
    await mutate(async () => {
      const result = await enroll({ token: preview.token, ...range, scheduled, reenrollRemoved: preview.previouslyRemoved })
      if (alive.current) {
        setEnrollment(undefined)
        if (typeof result === 'string') setSelectedId(result)
      }
    })
  }

  async function readNext(item: ReadingBook) {
    if (running.current || mutation.current) return
    running.current = true
    setError(undefined)
    setReadingId(item.id)
    try {
      await step({ ...currentRevision(item), requestId: randomUUID() })
    } catch (cause) {
      if (alive.current && !/(?:CANCELLED|ABORT|PAUSED)/u.test(String(cause))) setError(displayError(cause))
    } finally {
      running.current = false
      if (alive.current) {
        setReadingId(undefined)
        reload()
      }
    }
  }

  async function removeBook(item: ReadingBook) {
    await mutate(async () => {
      if (await confirm(label('removeQuestion'), {
        title: label('remove'), confirmText: label('remove'), cancelText: label('cancel'), danger: true,
      })) await remove(currentRevision(item))
    })
  }

  async function startPlan(kind: ReadingPlan['kind']) {
    if (!sourceId || !createPlan || !runPlan || planAction.current) return
    planAction.current = true
    setStartingPlan(sourceId)
    setError(undefined)
    try {
      const existing = plans.find(plan => plan.kind === kind && plan.sourceId === sourceId)
      const plan = existing ?? await createPlan({ sourceId, kind })
      if (plan.status !== 'completed') {
        const result = runPlan({ id: plan.id, expectedRevision: plan.revision })
        if (alive.current) reload()
        await result
      }
    } catch (cause) {
      if (alive.current && !/(?:CANCELLED|ABORT|PAUSED)/iu.test(String(cause))) setError(displayError(cause))
    } finally {
      planAction.current = false
      if (alive.current) { setStartingPlan(undefined); reload() }
    }
  }

  async function stopPlan(plan: ReadingPlan) {
    if (!pausePlan) return
    await mutate(() => pausePlan({ id: plan.id, expectedRevision: plan.revision }))
  }

  const bookPlans = plans.filter(plan => plan.sourceId === sourceId)
  const activePlan = bookPlans.some(plan => plan.status === 'running') || Boolean(startingPlan && startingPlan === sourceId)
  const activeReading = Boolean((readingId && readingId === sourceId) || book?.state === 'reading' || activePlan)
  const hasGaps = Boolean(book?.pendingRepairs)
  const ready = Boolean(book && book.state !== 'completed' && (book.nextOrdinal <= book.endOrdinal || hasGaps))
  const isPaused = book?.state === 'paused'
  const needsFile = book?.state === 'needs_source'
  const statusLabel = label(activeReading ? 'reading' : !ready ? 'complete' : needsFile ? 'missing' : isPaused ? 'paused' : 'ready')
  const editingUsage = usageEdit && usageEdit.sourceId === sourceId && usageEdit.revision === bookRevision ? usageEdit.value : book?.usage
  const isBusy = pending || Boolean(readingId)

  return <section className="author-reading" aria-labelledby={headingId}>
    <header className="author-reading-toolbar">
      <h2 id={headingId}><BookOpen size={17} aria-hidden="true" />{label('shelf')}</h2>
      <div className="author-control-actions">
        <Button type="button" variant="ghost" size="sm" onClick={reload} disabled={isBusy}
          aria-label={label('refresh')} title={label('refresh')}><RotateCw size={14} aria-hidden="true" /></Button>
        <Button type="button" variant="outline" size="sm" disabled={isBusy} onClick={() => void chooseFile()}>
          <Plus size={14} aria-hidden="true" />{label('import')}
        </Button>
      </div>
    </header>
    {pending && <p className="author-control-muted" role="status">{label('saving')}</p>}
    {(error || booksError) && <p className="author-error" role="alert">{label(error ?? 'loadError')}</p>}
    {enrollment && <EnrollmentForm value={enrollment} onChange={setEnrollment} busy={isBusy}
      label={label} onSubmit={event => void addBook(event)} dismiss={() => setEnrollment(undefined)} />}
    {!books && !booksError && <p className="author-control-muted" role="status">{label('loading')}</p>}
    {books?.length === 0 && <p className="author-control-muted author-reading-empty">{label('empty')}</p>}
    {book && <div className="author-reading-layout">
      <nav aria-label={label('shelf')}>
        <ul className="author-reading-shelf">
          {books?.map(item => <li key={item.id}>
            <button type="button" aria-current={item.id === sourceId ? 'true' : undefined}
              onClick={() => { setSelectedId(item.id); setError(undefined) }}>
              <strong>{item.title}</strong>
              <span>{label(item.usage)}</span>
            </button>
          </li>)}
        </ul>
      </nav>
      <div className="author-reading-details">
        <section className="author-control-card">
          <div className="author-reading-book-title">
            <h3 className="author-reading-wrap">{book.title}</h3>
            <span className="author-control-muted" role="status">{statusLabel}</span>
          </div>
          <ReadingProgress book={book} label={label} />
          {createPlan && <section className="author-reading-plans" aria-label={label('studyPlans')}>
            <h4>{label('studyPlans')}</h4>
            {(['trial12', 'full'] as const).map(kind => {
              const plan = bookPlans.find(item => item.kind === kind)
              const done = plan ? Math.max(0, plan.progressOrdinal - plan.startOrdinal + 1) : 0
              const total = plan ? plan.targetOrdinal - plan.startOrdinal + 1 : 0
              return <div className="author-reading-plan" key={kind}>
                <div><strong>{label(kind)}</strong>{plan && <span className="author-control-muted"> · {label(planStatusLabels[plan.status])}</span>}</div>
                {plan && <span className="author-control-muted">{label('planProgress', { done, total })}</span>}
                {plan?.status === 'failed' && plan.error && !error && <p className="author-control-muted">{label(displayError(plan.error))}</p>}
                <div className="author-control-actions">
                  {plan?.status === 'running' && pausePlan
                    ? <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => void stopPlan(plan)}>{label('planPause')}</Button>
                    : plan?.status !== 'completed' && runPlan
                      ? <Button type="button" size="sm" disabled={isBusy || activeReading || needsFile || Boolean(startingPlan)} onClick={() => void startPlan(kind)}>{label(plan ? 'planResume' : 'planStart')}</Button>
                      : null}
                </div>
              </div>
            })}
          </section>}
          <div className="author-control-actions">
            {!activeReading && ready && !needsFile && <Button type="button" size="sm" disabled={isBusy} onClick={() => void readNext(book)}>
              <Play size={14} aria-hidden="true" />{label(hasGaps ? 'repairNext' : isPaused ? 'resume' : 'read')}
            </Button>}
            {ready && !activePlan && !isPaused && !needsFile && <Button type="button" variant="outline" size="sm" disabled={pending || Boolean(readingId && !activeReading)}
              onClick={() => void mutate(() => pause(currentRevision(book)))}>
              <Pause size={14} aria-hidden="true" />{label('pause')}
            </Button>}
            {rebind && <Button type="button" variant="ghost" size="sm" disabled={isBusy}
              onClick={() => void mutate(() => rebind(currentRevision(book)))}>
              <Link2 size={14} aria-hidden="true" />{label('rebind')}
            </Button>}
          </div>
          {setSchedule && <div className="author-control-stack">
            <label className="author-control-checkbox">
              <input type="checkbox" checked={Boolean(book.scheduled)} disabled={pending || activeReading || (!ready && !book.scheduled)}
                aria-describedby={scheduleHintId} onChange={event => {
                  const scheduled = event.target.checked
                  void mutate(() => setSchedule({ ...currentRevision(book), scheduled }))
                }} />
              {label('schedule')}
            </label>
            <p id={scheduleHintId} className="author-control-muted">{label('scheduleHint')}</p>
            <ScheduledRunSummary book={book} label={label} locale={locale} />
          </div>}
          <form className="author-reading-permissions" onSubmit={event => {
            event.preventDefault()
            if (!editingUsage || editingUsage === book.usage) return
            void mutate(async () => {
              await setUsage({ ...currentRevision(book), usage: editingUsage })
              if (alive.current) setUsageEdit(undefined)
            })
          }}>
            <label className="author-control-field">{label('scope')}
              <NativeSelect value={editingUsage} disabled={pending} onChange={event =>
                setUsageEdit({ sourceId: book.id, revision: book.revision, value: event.target.value as SourceUse })}>
                <UseOptions label={label} />
              </NativeSelect>
            </label>
            <button type="submit" className="author-small-button" disabled={pending || editingUsage === book.usage}>{label('update')}</button>
            <button type="button" className="author-small-button" disabled={pending} onClick={() => void removeBook(book)}>{label('remove')}</button>
          </form>
          {editingUsage && usageOptions.indexOf(editingUsage) < usageOptions.indexOf(book.usage) &&
            <p className="author-control-muted">{label('useWarning')}</p>}
        </section>
        <section className="author-control-stack" aria-labelledby={notesHeadingId}>
          <h3 id={notesHeadingId}>{label('notes')}</h3>
          {!noteResult && <p className="author-control-muted" role="status">{label('loading')}</p>}
          {noteResult?.failed && <p className="author-error" role="alert">{label('notesError')}</p>}
          {noteResult?.entries?.length === 0 && <p className="author-control-muted">{label('noNotes')}</p>}
          {openWorks && <button type="button" className="author-small-button" onClick={openWorks}>{label('openWorks')}</button>}
          {noteResult?.entries?.map(note => <ReadingNote key={note.id} note={note} label={label} disabled={isBusy}
            allowProposal={book?.usage === 'writing'}
            loadHistory={listHistory}
            onFeedback={input => mutate(() => feedback(input))} />)}
        </section>
      </div>
    </div>}
  </section>
}
