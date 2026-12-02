import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AuthorGrowthObservation, AuthorGrowthProfile, AuthorGrowthState } from '../../shared/author-growth'
import './author-control-panels.css'

const labels = {
  profile: ['成长设置', 'Growth settings', 'Настройки развития'],
  diary: ['旧版学习观察', 'Learning observations (legacy)', 'Наблюдения об обучении (архив)'],
  values: ['核心价值与写作偏好', 'Core values and writing preferences', 'Ценности и стиль письма'],
  interests: ['初始兴趣', 'Initial interests', 'Начальные интересы'],
  valuesHint: ['每行一条，最多 12 条，每条 160 字。', 'One per line, up to 12 lines of 160 characters.', 'До 12 строк по 160 символов, по одной записи в строке.'],
  interestsHint: ['每行一条，最多 12 条，每条 48 字。', 'One per line, up to 12 lines of 48 characters.', 'До 12 строк по 48 символов, по одной теме в строке.'],
  enableDiary: ['允许写每日个人日记', 'Enable daily personal diary', 'Разрешить ежедневные записи в личном дневнике'],
  enableMail: ['允许主动分享、请教和汇报', 'Allow shares, questions and progress reports', 'Разрешить рассказы, вопросы и отчёты'],
  desktopMail: ['有新来信时显示桌面提醒', 'Show desktop notifications for new letters', 'Показывать уведомления о новых письмах'],
  save: ['保存成长设置', 'Save growth settings', 'Сохранить настройки'],
  saving: ['保存中…', 'Saving…', 'Сохранение…'],
  discard: ['放弃本次编辑', 'Discard edits', 'Отменить изменения'],
  loading: ['正在读取成长记录…', 'Loading growth records…', 'Загрузка истории развития…'],
  loadError: ['无法读取成长记录。', 'Growth records could not be loaded.', 'Не удалось загрузить историю.'],
  refresh: ['刷新', 'Refresh', 'Обновить'],
  saveError: ['无法保存成长设置，编辑已保留。', 'Growth settings could not be saved. Your edits are still here.', 'Не удалось сохранить настройки. Ваши правки сохранены в форме.'],
  conflict: ['成长设置已更新。可放弃草稿读取最新版本，或保留草稿对照。', 'Growth settings changed. Discard your draft to see the latest version, or keep it for comparison.', 'Настройки изменились. Отмените правки для просмотра новой версии или сохраните их для сравнения.'],
  invalid: ['请检查条数和每条的长度。', 'Check the number and length of entries.', 'Проверьте количество и длину записей.'],
  emptyDiary: ['没有旧版学习观察。', 'There are no legacy learning observations.', 'Архивных наблюдений об обучении пока нет.'],
  references: ['关联参考', 'Related references', 'Связанные материалы'],
  openReferences: ['查看写作参考', 'View writing references', 'Посмотреть материалы'],
  openExperience: ['查看这条阅读记录', 'Open reading note', 'Открыть заметку о чтении'],
  stage: ['当前阶段', 'Current stage', 'Текущий этап'],
  calibrate: ['校准', 'Calibration', 'Настройка'],
  test: ['检验', 'Validation', 'Проверка'],
  explore: ['自主', 'Independent study', 'Самостоятельное изучение'],
  stable: ['稳定写作', 'Steady writing', 'Устойчивый стиль'],
  feedbackCount: ['收到的课程反馈', 'Course feedback', 'Отзывы о курсе'],
  observationCount: ['自主学习观察', 'Study observations', 'Наблюдения'],
  transferCount: ['完成的迁移练习', 'Transfer exercises completed', 'Пройденные упражнения на перенос'],
  writingVersion: ['写作版本', 'Writing version', 'Версия для письма'],
  published: ['已发布', 'Published', 'Опубликована'],
  unpublished: ['待发布', 'Awaiting publication', 'Ожидает публикации'],
} as const

type Label = (key: keyof typeof labels) => string
type Draft = Omit<AuthorGrowthProfile, 'values' | 'interests'> & { values: string; interests: string }

export interface AuthorGrowthPanelProps {
  load: () => Promise<AuthorGrowthState>
  save: (profile: AuthorGrowthProfile) => Promise<unknown>
  openReferences: () => void
  openExperience?: (sourceId: string, noteId: string) => void
  view: 'controls' | 'observations'
}

const lines = (value: string) => value.split(/\r?\n/).map(item => item.trim()).filter(Boolean)
const validLines = (items: string[], length: number) => items.length <= 12 && items.every(item => item.length <= length)
const toDraft = (profile: AuthorGrowthProfile): Draft => ({
  ...profile, values: profile.values.join('\n'), interests: profile.interests.join('\n'),
})

function Observation({ observation, openReferences, label, openExperience }: {
  observation: AuthorGrowthObservation
  openReferences: () => void
  label: Label
  openExperience?: AuthorGrowthPanelProps['openExperience']
}) {
  return <>
    <strong>{observation.topic}</strong>
    <p className="author-control-prose">{observation.text}</p>
    {observation.experienceEvidence?.map(item => <div className="author-control-actions" key={item.noteId}>
      <span className="author-control-muted">{item.locator}</span>
      {openExperience && <button type="button" className="author-small-button"
        onClick={() => openExperience(item.sourceId, item.noteId)}>{label('openExperience')}</button>}
    </div>)}
    {observation.referenceIds.length > 0 && <div className="author-control-actions">
      <span className="author-control-muted">{label('references')} · {observation.referenceIds.length}</span>
      <button type="button" className="author-small-button" onClick={openReferences}>{label('openReferences')}</button>
    </div>}
  </>
}

export default function AuthorGrowthPanel({ load, save, openReferences, openExperience, view }: AuthorGrowthPanelProps) {
  const { t, i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label: Label = key => t(`writingWorkspace.growth.${key}`, { defaultValue: labels[key][language] })
  const page = view === 'controls' ? 'profile' : 'diary'
  const [state, setState] = useState<AuthorGrowthState>()
  const [draft, setDraft] = useState<Draft>()
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState<'loadError' | 'saveError'>()
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const requestEpoch = useRef(0)

  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function pull() {
      const epoch = requestEpoch.current
      try {
        const next = await load()
        if (live && !running.current && epoch === requestEpoch.current) {
          setState(next)
          setError(previous => previous === 'loadError' ? undefined : previous)
        }
      } catch {
        if (live && !running.current && epoch === requestEpoch.current) setError(previous => previous ?? 'loadError')
      } finally {
        if (live) timer = setTimeout(() => { void pull() }, 5000)
      }
    }
    void pull()
    return () => { live = false; clearTimeout(timer) }
  }, [load, refresh])

  const editable = draft ?? (state && toDraft(state.profile))
  const values = lines(editable?.values ?? '')
  const interests = lines(editable?.interests ?? '')
  const invalid = !validLines(values, 160) || !validLines(interests, 48)
  const conflict = Boolean(draft && state && draft.revision !== state.profile.revision)

  async function perform(operation: () => Promise<unknown>, success: () => void) {
    if (running.current) return
    running.current = true
    requestEpoch.current++
    setBusy(true)
    setError(undefined)
    try {
      await operation()
      setState(await load())
      success()
    } catch {
      setError('saveError')
      setRefresh(value => value + 1)
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  function commit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || invalid || conflict) return
    void perform(() => save({ ...draft, values, interests }), () => setDraft(undefined))
  }

  return <div className="author-control-scroll">
    {view === 'observations' && state?.progress && <dl className="author-growth-summary">
      <div><dt>{label('stage')}</dt><dd>{label(state.progress.stage)}</dd></div>
      <div><dt>{label('feedbackCount')}</dt><dd>{state.progress.feedbackCount}</dd></div>
      <div><dt>{label('observationCount')}</dt><dd>{state.progress.observations}</dd></div>
      <div><dt>{label('transferCount')}</dt><dd>{state.progress.transferCount}</dd></div>
      <div><dt>{label('writingVersion')}</dt><dd>{label(state.progress.published ? 'published' : 'unpublished')}</dd></div>
    </dl>}
    <div className="author-control-toolbar">
      <strong>{label(page)}</strong>
      <button type="button" className="author-small-button" disabled={busy}
        onClick={() => setRefresh(value => value + 1)}>{label('refresh')}</button>
    </div>
    {error && <p role="alert" className="author-error">{label(error)}</p>}
    {!state && !error && <p role="status" className="author-control-muted">{label('loading')}</p>}
    {page === 'profile' && editable && <form className="author-control-section" onSubmit={commit}>
      <div className="author-growth-fields">
        <label className="author-control-field">
          <span>{label('values')}</span>
          <textarea rows={7} value={editable.values} maxLength={12 * 161} disabled={busy}
            aria-invalid={!validLines(values, 160)}
            onChange={event => setDraft({ ...editable, values: event.currentTarget.value })} />
          <small className="author-control-muted">{label('valuesHint')}</small>
        </label>
        <label className="author-control-field">
          <span>{label('interests')}</span>
          <textarea rows={7} value={editable.interests} maxLength={12 * 49} disabled={busy}
            aria-invalid={!validLines(interests, 48)}
            onChange={event => setDraft({ ...editable, interests: event.currentTarget.value })} />
          <small className="author-control-muted">{label('interestsHint')}</small>
        </label>
      </div>
      <label className="author-control-checkbox">
        <input type="checkbox" checked={editable.diaryEnabled} disabled={busy}
          onChange={event => setDraft({ ...editable, diaryEnabled: event.currentTarget.checked })} />
        {label('enableDiary')}
      </label>
      <label className="author-control-checkbox">
        <input type="checkbox" checked={editable.mailEnabled} disabled={busy}
          onChange={event => setDraft({ ...editable, mailEnabled: event.currentTarget.checked })} />
        {label('enableMail')}
      </label>
      <label className="author-control-checkbox">
        <input type="checkbox" checked={editable.desktopMailEnabled ?? false} disabled={busy || !editable.mailEnabled}
          onChange={event => setDraft({ ...editable, desktopMailEnabled: event.currentTarget.checked })} />
        {label('desktopMail')}
      </label>
      <div className="author-growth-fields">
        <label className="author-control-field">
          <span>{['每日主动开口次数', 'Proactive messages per day', 'Активных сообщений в день'][language]}</span>
          <input type="number" min={0} max={10} required value={editable.proactiveDailyLimit ?? 2} disabled={busy || !editable.mailEnabled}
            onChange={event => setDraft({ ...editable, proactiveDailyLimit: event.currentTarget.valueAsNumber || 0 })} />
        </label>
        <label className="author-control-field">
          <span>{['开口后安静小时数', 'Quiet hours after a message', 'Часов тишины после сообщения'][language]}</span>
          <input type="number" min={0} max={48} required value={editable.proactiveQuietHours ?? 6} disabled={busy || !editable.mailEnabled}
            onChange={event => setDraft({ ...editable, proactiveQuietHours: event.currentTarget.valueAsNumber || 0 })} />
        </label>
      </div>
      {invalid && <small role="status" className="author-error">{label('invalid')}</small>}
      {conflict && <small role="status" className="author-error">{label('conflict')}</small>}
      <div className="author-control-actions">
        <button type="submit" className="author-small-button" disabled={!draft || busy || invalid || conflict}>
          {label(busy ? 'saving' : 'save')}
        </button>
        {draft && <button type="button" className="author-small-button" disabled={busy}
          onClick={() => setDraft(undefined)}>{label('discard')}</button>}
      </div>
    </form>}
    {page === 'diary' && state && <section className="author-control-section" aria-label={label('diary')}>
      {!state.diary.length && <p className="author-control-muted">{label('emptyDiary')}</p>}
      {state.diary.map(day => <article className="author-control-card" key={day.id}>
        <header><time dateTime={day.day}>{day.day}</time></header>
        {day.entries.map((entry, index) => <div className="author-control-stack" key={`${entry.topic}-${index}`}>
          <Observation observation={entry} openReferences={openReferences} label={label} openExperience={openExperience} />
        </div>)}
      </article>)}
    </section>}
  </div>
}
