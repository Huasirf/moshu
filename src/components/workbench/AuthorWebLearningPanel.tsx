import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { AuthorActivityDetail } from '../../shared/author-research'
import type { AuthorRuntimeSettings } from '../../shared/author-runtime'
import type { AuthorJob, AuthorJobEvent } from '../../shared/author-studio'
import { randomUUID } from '../../utils/id'
import { Button } from '../ui/Button'

const words = {
  feed: ['递给她一个公开视频', 'Send her a public video', 'Передать публичное видео'],
  url: ['B 站视频链接', 'Bilibili video URL', 'Ссылка на видео Bilibili'],
  read: ['开始学习', 'Start studying', 'Начать изучение'],
  permissions: ['联网权限', 'Online permissions', 'Разрешения сети'],
  needPermission: ['请在联网权限中允许 B 站来源。', 'Allow Bilibili under Online permissions.', 'Разрешите Bilibili в настройках сети.'],
  help: ['读取该分 P 的可用公开内容，按已授权的字幕、画面和声音范围学习。', 'Study the public content available for the specified video part using the allowed sources.', 'Изучить доступные материалы выбранной части видео в пределах разрешений.'],
  invalid: ['请输入 B 站公开 BV 视频的 HTTPS 链接。', 'Enter an HTTPS link to a public Bilibili BV video.', 'Введите HTTPS-ссылку на публичное видео Bilibili с BV.'],
  busy: ['她正在处理其他活动。可以稍后重试。', 'She is working on another activity. Try again later.', 'Она выполняет другую задачу. Повторите позже.'],
  running: ['正在学习', 'Studying', 'Изучение'],
  completed: ['学习已完成', 'Study complete', 'Изучение завершено'],
  partial: ['只取得部分资料', 'Partial coverage', 'Получена часть материалов'],
  failed: ['本次学习没有完成。', 'Study did not complete.', 'Изучение не завершено.'],
  opening: ['查看学习记录', 'Open study record', 'Открыть запись'],
  web: ['递给她一个网页', 'Send her a web page', 'Передать ей веб-страницу'],
  webUrl: ['公开网页链接', 'Public web URL', 'Ссылка на публичную страницу'],
  readWeb: ['读取网页', 'Read page', 'Прочитать страницу'],
  noEvidence: ['任务结束，但没有留下可引用的来源内容。', 'The task finished without saved source evidence.', 'Задача завершена без сохранённых подтверждений источника.'],
} as const

function isVideo(value: string) {
  try {
    const url = new URL(value)
    return ['https://www.bilibili.com', 'https://m.bilibili.com', 'https://bilibili.com'].includes(url.origin) &&
      !url.username && !url.password && /^\/video\/BV[a-zA-Z0-9]{10}\/?$/u.test(url.pathname)
  } catch { return false }
}

export default function AuthorWebLearningPanel({ openActivity, openSettings, authorId, startReference }: {
  openActivity: (id: string) => void
  openSettings: () => void
  authorId: string | undefined
  startReference: (url: string) => Promise<AuthorJob>
}) {
  const { i18n } = useTranslation('sidebar')
  const language = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const index = language.startsWith('zh') ? 0 : language.startsWith('ru') ? 2 : 1
  const label = (key: keyof typeof words) => words[key][index]
  const [runtime, setRuntime] = useState<AuthorRuntimeSettings>()
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'invalid' | 'busy' | 'failed' | 'needPermission'>()
  const [activityId, setActivityId] = useState<string>()
  const [activity, setActivity] = useState<AuthorActivityDetail | null>()
  const [webUrl, setWebUrl] = useState('')
  const [webJob, setWebJob] = useState<AuthorJob>()
  const [webEvents, setWebEvents] = useState<AuthorJobEvent[]>([])
  const pending = useRef<{ url: string; requestId: string }>(undefined)

  useEffect(() => {
    let live = true
    void ipc.invoke('author-core:runtime-get').then(state => {
      if (live) setRuntime(state.settings)
    }, () => { if (live) setError('failed') })
    return () => { live = false }
  }, [])

  useEffect(() => {
    if (!activityId) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function poll(id: string) {
      try {
        const next = await ipc.invoke('author-core:activity-detail', id)
        if (!live) return
        setActivity(next)
        if (next?.status === 'running') timer = setTimeout(() => { void poll(id) }, 1600)
      } catch { if (live) setError('failed') }
    }
    void poll(activityId)
    return () => { live = false; clearTimeout(timer) }
  }, [activityId])

  const webJobId = webJob?.id
  useEffect(() => {
    if (!webJobId || !authorId) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const jobs = await ipc.invoke('author-core:job-list', authorId!)
        const next = jobs.find(item => item.id === webJobId)
        const events = await ipc.invoke('author-core:job-events', webJobId as string, 0)
        if (!live) return
        if (next) setWebJob(next)
        setWebEvents(events)
        if (next && ['queued', 'running', 'waiting_input', 'cancelling'].includes(next.status)) {
          timer = setTimeout(() => { void poll() }, 1500)
        }
      } catch { if (live) setError('failed') }
    }
    void poll()
    return () => { live = false; clearTimeout(timer) }
  }, [authorId, webJobId])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || activity?.status === 'running') return
    const value = url.trim()
    if (!isVideo(value)) {
      setError('invalid')
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      if (pending.current?.url !== value) pending.current = { url: value, requestId: randomUUID() }
      const result = await ipc.invoke('author-media:study', { sourceUrl: value, requestId: pending.current.requestId })
      pending.current = undefined
      if (result.status === 'started' && result.activityId) {
        setActivity(undefined)
        setActivityId(result.activityId)
      } else setError(result.status === 'busy' ? 'busy' : result.code === 'AUTHOR_NETWORK_NOT_ALLOWED' ? 'needPermission' : 'failed')
    } catch { setError('failed') }
    finally { setBusy(false) }
  }

  async function submitWeb(event: FormEvent) {
    event.preventDefault()
    const value = webUrl.trim()
    if (!value || starting || !authorId) return
    setError(undefined)
    try {
      const job = await startReference(value)
      setWebJob(job)
      setWebEvents([])
      setWebUrl('')
    } catch { setError('failed') }
  }

  const allowed = Boolean(runtime?.webAccess !== 'off' && runtime?.sources.includes('bilibili'))
  const status = activity?.status
  const result = status === undefined || status === 'running' ? 'running' : status === 'completed'
    ? 'completed' : status === 'partial' ? 'partial' : 'failed'
  const starting = busy || Boolean(activityId && activity === undefined) || status === 'running'
  const webAllowed = Boolean(runtime && runtime.webAccess !== 'off' && runtime.sources.includes('web'))
  const webText = webEvents.find(event => event.type === 'assistant')?.data
  const webEvidence = webEvents.filter(event => event.type === 'tool').flatMap(event => {
    try {
      const data = JSON.parse(event.data) as { sources?: Array<{ title?: string; url?: string; locator?: string }> }
      return data.sources ?? []
    } catch { return [] }
  })
  const webBusy = Boolean(webJob && ['queued', 'running', 'waiting_input', 'cancelling'].includes(webJob.status))
  return <section className="author-control-card author-learning-source" aria-label={label('feed')}>
    <section>
      <div className="author-reading-toolbar"><h2>{label('web')}</h2>
        <Button type="button" size="sm" variant="ghost" onClick={openSettings}>{label('permissions')}</Button></div>
      <form onSubmit={event => { void submitWeb(event) }}>
        <label className="author-control-field"><span>{label('webUrl')}</span>
          <input type="url" required maxLength={1000} placeholder="https://…" value={webUrl}
            onChange={event => setWebUrl(event.currentTarget.value)} /></label>
        <Button type="submit" size="sm" disabled={!webAllowed || webBusy || !webUrl.trim() || !authorId}>{label('readWeb')}</Button>
      </form>
      {webJob && <div role="status">
        <p>{webJob.status}</p>
        {webEvidence.map((item, index) => <p key={String(item.url) + index}>{item.title} · {item.url} · {item.locator}</p>)}
        {webJob.status === 'completed' && !webEvidence.length && !webText && <p>{label('noEvidence')}</p>}
        {webText && <p className="author-control-prose">{webText}</p>}
      </div>}
    </section>
    <section>
    <div className="author-reading-toolbar">
      <h2>{label('feed')}</h2>
      <Button type="button" size="sm" variant="ghost" onClick={openSettings}>{label('permissions')}</Button>
    </div>
    <p className="author-control-muted">{runtime && !allowed ? label('needPermission') : label('help')}</p>
    <form onSubmit={event => { void submit(event) }}>
      <label className="author-control-field">
        <span>{label('url')}</span>
        <input type="url" required placeholder="https://www.bilibili.com/video/…" value={url} maxLength={1000}
          onChange={event => { setUrl(event.currentTarget.value); setError(undefined) }} />
      </label>
      <Button type="submit" size="sm" disabled={!allowed || starting || !url.trim()}>{label('read')}</Button>
    </form>
    {error && <p className="author-error" role="alert">{label(error)}</p>}
    {activityId && <div className="author-control-actions">
      <p role="status">{activity === null ? label('failed') : label(result)}{activity?.code && <small> · {activity.code}</small>}</p>
      <Button type="button" size="sm" variant="outline" onClick={() => openActivity(activityId)}>{label('opening')}</Button>
    </div>}
    </section>
  </section>
}
