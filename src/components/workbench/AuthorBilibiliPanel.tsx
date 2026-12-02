import { useEffect, useRef, useState, type FormEvent } from 'react'
import { KeyRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { BilibiliAccountStatus } from '../../../electron/services/author-bilibili-account'
import type { BilibiliSubtitleInput, BilibiliSubtitleResult } from '../../../electron/services/author-bilibili-subtitles'

type Status = BilibiliAccountStatus
type SubtitleReadResult = BilibiliSubtitleResult & { referenceToken?: string }
const maxSelectedCues = 12

export interface AuthorBilibiliPanelProps {
  enabled?: boolean
  begin(): Promise<Status>
  status(challengeId?: string): Promise<Status>
  confirm(challengeId: string): Promise<Status>
  check(): Promise<Status>
  disconnect(): Promise<Status>
  readSubtitles?(input: BilibiliSubtitleInput, useAccount: boolean): Promise<SubtitleReadResult>
}

function parseVideo(value: string): { bvid: string; part?: number } | null {
  if (/^BV[0-9A-Za-z]{10}$/.test(value)) return { bvid: value }
  try {
    const url = new URL(value)
    const bvid = /^\/video\/(BV[0-9A-Za-z]{10})\/?$/.exec(url.pathname)?.[1]
    if (url.origin !== 'https://www.bilibili.com' || url.username || url.password || !bvid) return null
    const p = url.searchParams.get('p')
    return { bvid, part: p === null ? undefined : Number(p) }
  } catch { return null }
}

function SubtitleTrial({ read, connected, enabled, zh }: {
  read: NonNullable<AuthorBilibiliPanelProps['readSubtitles']>; connected: boolean; enabled: boolean; zh: boolean
}) {
  const [input, setInput] = useState('')
  const [part, setPart] = useState('')
  const [language, setLanguage] = useState('')
  const [account, setAccount] = useState(false)
  const [action, setAction] = useState<'read' | 'save' | null>(null)
  const [result, setResult] = useState<SubtitleReadResult | null>(null)
  const [error, setError] = useState('')
  const [picked, setPicked] = useState<number[]>([])
  const [savedCount, setSavedCount] = useState<number | null>(null)
  const busy = action !== null
  const referenceToken = result?.referenceToken
  const kindLabel = result?.kind === 'manual' ? (zh ? '人工字幕' : 'Manual captions')
    : result?.kind === 'ai' ? (zh ? 'AI 字幕' : 'AI captions') : (zh ? '轨道类型未知' : 'Unknown track type')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !enabled) return
    setResult(null)
    setPicked([])
    setSavedCount(null)
    const video = parseVideo(input.trim())
    const page = part ? Number(part) : video?.part ?? 1
    if (!video || !Number.isSafeInteger(page) || page < 1 || page > 1000) {
      setError(zh ? '请输入 BV 号或 B 站视频链接，以及有效的分 P。' : 'Enter a BV ID or Bilibili video URL and a valid part.')
      return
    }
    setAction('read')
    setError('')
    try {
      setResult(await read({ bvid: video.bvid, part: page, language: language.trim() || undefined }, connected && account))
    }
    catch (cause) {
      const code = String(cause).match(/\b(?:bili_[a-z_]+|AUTHOR_NETWORK_[A-Z_]+)\b/u)?.[0]
      setError(zh ? `读取字幕失败${code ? `（${code}）` : '。'}` : `Could not read subtitles${code ? ` (${code}).` : '.'}`)
    } finally { setAction(null) }
  }

  async function save() {
    if (busy || !enabled || !referenceToken || !picked.length) return
    setAction('save')
    setError('')
    setSavedCount(null)
    try {
      const entries = await ipc.invoke('author-core:bilibili-subtitles-import', {
        referenceToken, cueIndexes: [...picked].sort((left, right) => left - right),
      })
      setSavedCount(entries.length)
      setPicked([])
    } catch (cause) {
      if (String(cause).includes('AUTHOR_BILIBILI_SUBTITLE_TRIAL_EXPIRED')) {
        setResult(current => current ? { ...current, referenceToken: undefined } : current)
        setPicked([])
        setError(zh ? '本次试读已过期，请重新读取字幕。' : 'This preview expired. Read the subtitles again.')
      } else {
        setError(zh ? '保存参考候选失败，请重试。' : 'Could not save the reference candidates. Try again.')
      }
    } finally { setAction(null) }
  }

  return <details className="border-t border-[var(--color-border)] pt-2">
    <summary>{zh ? '试读字幕' : 'Try reading subtitles'}</summary>
    <form className="mt-2 grid gap-2" onSubmit={event => void submit(event)}>
      <input type="text" placeholder={zh ? 'BV 号或 B 站视频链接' : 'BV ID or Bilibili video URL'} aria-label={zh ? '视频' : 'Video'}
        value={input} onChange={event => setInput(event.currentTarget.value)} disabled={busy} maxLength={350} />
      <input type="number" min={1} max={1000} placeholder="1" aria-label={zh ? '分 P' : 'Part'} value={part}
        onChange={event => setPart(event.currentTarget.value)} disabled={busy} />
      <label className="grid gap-1">
        {zh ? '字幕语言（可选）' : 'Subtitle language (optional)'}
        <input type="text" value={language} placeholder={zh ? '例如 zh-CN，留空自动选择' : 'e.g. zh-CN, or leave blank'}
          pattern="[a-zA-Z0-9]{1,8}(-[a-zA-Z0-9]{1,8}){0,3}" maxLength={35} disabled={busy}
          onChange={event => setLanguage(event.currentTarget.value)} />
      </label>
      <label><input className="mr-2" type="checkbox" checked={connected && account} disabled={!connected || busy}
        onChange={event => setAccount(event.currentTarget.checked)} />{zh ? '本次使用已连接账号读取' : 'Use the connected account for this request'}</label>
      <div><button type="submit" className="author-small-button" disabled={busy || !enabled || !input.trim()}>
        {action === 'read' ? (zh ? '读取中…' : 'Reading…') : (zh ? '读取字幕' : 'Read subtitles')}
      </button></div>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && <div className="mt-2 grid gap-2">
      <div role="status">
        <p>{result.cues.length ? (zh ? `已读取 ${result.cues.length} 条字幕` : `Read ${result.cues.length} cues`)
          : (zh ? '本次未取得字幕' : 'No subtitles were read')} · P{result.part ?? '—'} {result.language} {result.code}</p>
        {result.cues.length > 0 && <p className="text-[var(--color-text-muted)]">
          {result.status === 'ready' ? (zh ? '所选字幕轨已完整读取' : 'Selected subtitle track read in full')
            : (zh ? '仅取得部分字幕' : 'Partial subtitle coverage')} · {kindLabel} · {zh ? '画面和音频未读取' : 'Video and audio were not read'}
        </p>}
      </div>
      {result.cues.length > 0 && <>
        {referenceToken && <p>{zh ? `已选 ${picked.length}/${maxSelectedCues} 条字幕` : `${picked.length}/${maxSelectedCues} cues selected`}</p>}
        <ol className="grid max-h-52 gap-1 overflow-auto">
          {result.cues.map((cue, index) => {
            const checked = picked.includes(index)
            const excerpt = <span>{(cue.startMs / 1000).toFixed(3)}–{(cue.endMs / 1000).toFixed(3)}s · {cue.text}</span>
            return <li key={index}>
              {referenceToken ? <label className="flex items-start gap-2 break-words">
                <input type="checkbox" className="mt-0.5 shrink-0" checked={checked}
                  disabled={busy || !enabled || (!checked && picked.length >= maxSelectedCues)}
                  onChange={event => {
                    const select = event.currentTarget.checked
                    setPicked(current => select ? [...current, index] : current.filter(value => value !== index))
                    setSavedCount(null)
                  }} />{excerpt}
              </label> : excerpt}
            </li>
          })}
        </ol>
        {referenceToken && <div><button type="button" className="author-small-button" disabled={busy || !enabled || !picked.length}
          onClick={() => void save()}>{action === 'save' ? (zh ? '保存中…' : 'Saving…')
            : (zh ? '保存为参考候选' : 'Save as reference candidates')}</button></div>}
        {savedCount !== null && <p role="status">
          {zh ? `已保存 ${savedCount} 条字幕参考，可在「写作参考」中查看。` : `Saved ${savedCount} subtitle references. Review them in Writing References.`}
        </p>}
      </>}
    </div>}
  </details>
}

const translations = {
  'zh-CN': {
    title: 'B 站账号', start: '扫码连接', rescan: '生成新二维码', confirm: '确认保存', check: '自检', disconnect: '断开并清除',
    loading: '正在读取连接状态…', disabled: '请先在人格作者的联网设置中启用 B 站来源。',
    disconnected: '未连接。公开资料仍可匿名读取。', waiting: '请用哔哩哔哩客户端扫码。', scanned: '已扫码，请在手机上确认。',
    confirmed: '已验证账号，可以保存。', saved: '已连接，仅用于读取。', expired: '二维码已过期，请重新生成。',
    error: 'B 站账号操作失败，请重试。', dns_failed: '无法解析 B 站域名，请检查网络或 DNS。', bili_network: '无法连接 B 站。',
    bili_timeout: 'B 站请求超时。', bili_rate_limited: 'B 站限制了请求频率，请稍后再试。',
    bili_session_expired: 'B 站会话已失效，请重新扫码。', bili_storage_unavailable: '系统安全存储不可用，无法保存登录凭据。',
    bili_storage_failed: '无法更新本机的账号存储。', bili_missing_session: 'B 站未返回有效登录会话，请重新扫码。',
    bili_invalid_response: 'B 站的登录响应格式有变化。请更新墨枢后重试。', bili_invalid_qr: '无法绘制 B 站二维码。',
    bili_http: 'B 站拒绝了登录请求或服务暂不可用。', bili_api: 'B 站登录接口返回错误。',
    bili_response_too_large: 'B 站返回的登录响应过大。', bili_confirmation_pending: '请先在手机上确认登录。',
    bili_access_disabled: '当前联网设置不允许读取 B 站。', bili_ipc_failed: '无法连接墨枢的 B 站账号服务。请完全退出并重开墨枢。',
    qr: '使用哔哩哔哩客户端扫描此二维码', expiresAt: '有效期至',
  },
  en: {
    title: 'Bilibili account', start: 'Connect by QR code', rescan: 'Generate new QR code', confirm: 'Save connection', check: 'Check connection',
    disconnect: 'Disconnect and clear', loading: 'Loading connection status…', disabled: 'Enable Bilibili in the author’s online settings first.',
    disconnected: 'Disconnected. Public sources remain available anonymously.', waiting: 'Scan with the Bilibili mobile app.',
    scanned: 'Scanned. Confirm on your phone.', confirmed: 'Account verified and ready to save.', saved: 'Connected for read-only use.',
    expired: 'The QR code has expired. Generate a new one.', error: 'The Bilibili account operation failed. Try again.',
    dns_failed: 'Could not resolve Bilibili. Check your DNS and network.', bili_network: 'Could not connect to Bilibili.',
    bili_timeout: 'The Bilibili request timed out.', bili_rate_limited: 'Bilibili throttled requests. Try again shortly.',
    bili_session_expired: 'The Bilibili session has expired. Scan again.', bili_storage_unavailable: 'System encryption is unavailable.',
    bili_storage_failed: 'Could not update local account storage.', bili_missing_session: 'Bilibili did not return a valid session. Scan again.',
    bili_invalid_response: 'The Bilibili sign-in response format changed. Update MoShu and try again.', bili_invalid_qr: 'Could not render the Bilibili QR code.',
    bili_http: 'Bilibili refused the sign-in request or is unavailable.', bili_api: 'The Bilibili sign-in API returned an error.',
    bili_response_too_large: 'The Bilibili sign-in response was too large.', bili_confirmation_pending: 'Confirm sign-in on your phone first.',
    bili_access_disabled: 'Current settings do not allow Bilibili access.', bili_ipc_failed: 'Could not contact the account service. Restart MoShu.',
    qr: 'Scan this QR code with the Bilibili mobile app', expiresAt: 'Expires at',
  },
  ru: {
    title: 'Аккаунт Bilibili', start: 'Подключить по QR-коду', rescan: 'Создать новый QR-код', confirm: 'Сохранить подключение',
    check: 'Проверить подключение', disconnect: 'Отключить и удалить данные', loading: 'Проверяется состояние подключения…',
    disabled: 'Сначала включите Bilibili в сетевых настройках автора.',
    disconnected: 'Аккаунт отключён. Публичные материалы доступны анонимно.', waiting: 'Отсканируйте код в приложении Bilibili.',
    scanned: 'Код отсканирован. Подтвердите вход на телефоне.', confirmed: 'Аккаунт проверен и готов к сохранению.',
    saved: 'Аккаунт подключён для чтения.', expired: 'Срок действия QR-кода истёк. Создайте новый.',
    error: 'Операция с аккаунтом не удалась. Повторите попытку.',
    dns_failed: 'Не удалось разрешить домен Bilibili. Проверьте сеть и DNS.', bili_network: 'Не удалось подключиться к Bilibili.',
    bili_timeout: 'Истекло время ожидания ответа Bilibili.', bili_rate_limited: 'Bilibili ограничил частоту запросов. Повторите позже.',
    bili_session_expired: 'Сеанс Bilibili истёк. Отсканируйте код заново.', bili_storage_unavailable: 'Системное шифрование недоступно.',
    bili_storage_failed: 'Не удалось обновить локальные данные аккаунта.',
    bili_missing_session: 'Bilibili не вернул действующий сеанс. Отсканируйте код заново.',
    bili_invalid_response: 'Формат ответа Bilibili изменился. Обновите MoShu.', bili_invalid_qr: 'Не удалось создать QR-код Bilibili.',
    bili_http: 'Bilibili отклонил запрос или недоступен.', bili_api: 'Служба входа Bilibili вернула ошибку.',
    bili_response_too_large: 'Слишком большой ответ службы входа.', bili_confirmation_pending: 'Сначала подтвердите вход на телефоне.',
    bili_access_disabled: 'Доступ к Bilibili выключен в настройках.', bili_ipc_failed: 'Служба аккаунта недоступна. Перезапустите MoShu.',
    qr: 'Сканируйте этот QR-код приложением Bilibili', expiresAt: 'Срок действия до',
  },
} as const

type Label = keyof typeof translations.en
const requestError: Status = { state: 'error', errorCode: 'bili_ipc_failed' }

export default function AuthorBilibiliPanel({ enabled = true, begin, status, confirm, check, disconnect, readSubtitles }: AuthorBilibiliPanelProps) {
  const { i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  const text = /^zh\b/.test(language) ? translations['zh-CN'] : /^ru\b/.test(language) ? translations.ru : translations.en
  const [state, setState] = useState<Status | null>(null)
  const [image, setImage] = useState('')
  const [busy, setBusy] = useState(false)
  const sequence = useRef({ value: 0 })

  useEffect(() => {
    const counter = sequence.current
    const current = ++counter.value
    void status().then(result => {
      if (counter.value === current) setState(result)
    }, () => {
      if (counter.value === current) setState(requestError)
    })
    return () => { ++counter.value }
  }, [status])

  const challengeId = state?.challengeId
  const expiresAt = state?.expiresAt
  const polling = state?.state === 'waiting' || state?.state === 'scanned'
  const pending = polling || state?.state === 'confirmed'

  useEffect(() => {
    if (!challengeId || !expiresAt || !enabled || !pending) return
    const counter = sequence.current
    const current = counter.value
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const update = async () => {
      if (!active || counter.value !== current) return
      if (Date.now() >= expiresAt) { setState({ state: 'expired' }); setImage(''); return }
      if (!polling) return
      let result: Status
      try { result = await status(challengeId) }
      catch { result = requestError }
      if (!active || counter.value !== current) return
      setState(result)
      if (result.state !== 'waiting') setImage('')
      timer = setTimeout(update, 1500)
    }
    timer = setTimeout(update, polling ? 1500 : Math.max(0, expiresAt - Date.now()))
    return () => { active = false; clearTimeout(timer) }
  }, [challengeId, expiresAt, enabled, pending, polling, status])

  async function run(action: () => Promise<Status>) {
    if (busy) return
    setBusy(true)
    const counter = sequence.current
    const current = ++counter.value
    try {
      const result = await action()
      if (counter.value !== current) return
      setState(result)
      setImage(result.qrImage ?? '')
    } catch {
      if (counter.value === current) { setState(requestError); setImage('') }
    } finally {
      if (counter.value === current) setBusy(false)
    }
  }

  const problem = state?.errorCode
  const knownError = problem && Object.hasOwn(text, problem) ? text[problem as Label] : text.error
  return <section className="grid gap-2 rounded-md border border-[var(--color-border)] p-3 text-xs">
    <h3 className="flex items-center gap-2 text-sm font-medium"><KeyRound size={14} aria-hidden="true" />{text.title}</h3>
    <p role="status" className="text-[var(--color-text-muted)]">{state?.state === 'error' ? knownError : state ? text[state.state] : text.loading}</p>
    {!enabled && <p className="text-[var(--color-text-muted)]">{text.disabled}</p>}
    {problem && <p role="status">{state?.state !== 'error' && knownError} <code>{problem}</code></p>}
    {state?.account && <p className="text-[var(--color-text-secondary)]">{state.account.maskedName} · UID {state.account.maskedUid}</p>}
    {image && enabled && state?.state === 'waiting' && <img src={image} alt={text.qr} width={150} height={150}
      className="h-[150px] w-[150px] rounded bg-white" />}
    {pending && enabled && expiresAt && <p className="text-[var(--color-text-muted)]">{text.expiresAt}{' '}
      <time dateTime={new Date(expiresAt).toISOString()}>{new Date(expiresAt).toLocaleTimeString(language)}</time></p>}
    <div className="flex flex-wrap gap-1.5">
      <button type="button" className="author-small-button" disabled={!enabled || busy || !state} onClick={() => void run(begin)}>
        {pending || state?.state === 'expired' ? text.rescan : text.start}
      </button>
      {state?.state === 'confirmed' && challengeId && <button type="button" className="author-small-button"
        disabled={!enabled || busy} onClick={() => void run(() => confirm(challengeId))}>{text.confirm}</button>}
      {(state?.state === 'saved' || state?.state === 'error') &&
        <button type="button" className="author-small-button" disabled={!enabled || busy}
          onClick={() => void run(check)}>{text.check}</button>}
      {state && state.state !== 'disconnected' && <button type="button" className="author-small-button"
        disabled={busy} onClick={() => void run(disconnect)}>{text.disconnect}</button>}
    </div>
    {readSubtitles && <SubtitleTrial read={readSubtitles} connected={state?.state === 'saved'} enabled={enabled} zh={/^zh\b/.test(language)} />}
  </section>
}
