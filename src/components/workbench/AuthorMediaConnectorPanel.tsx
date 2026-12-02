import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { BilibiliAccountStatus } from '../../../electron/services/author-bilibili-account'
import type {
  AuthorConnectorDraft, AuthorConnectorIncoming, AuthorMediaConnectorState, AuthorMediaProbe, AuthorMediaSettings,
} from '../../shared/author-media-connector'
import { ipc } from '../../services/ipc-client'
import { Button } from '../ui/Button'
import './author-life.css'
import './author-media-connector.css'

const blankConnector: AuthorConnectorDraft = { revision: 0, name: '', endpoint: '', audience: '', enabled: false }
const deliveryStatus = {
  sending: '发送中', delivered: '已送达', rejected: '已拒绝', unknown: '送达未确认',
}
const capabilityStatus = {
  ready_to_test: '待实机验证', disabled: '未启用', model_unavailable: '需要兼容的日常模型',
  account_authorization_required: '需要扫码授予公开发言权限',
}

export default function AuthorMediaConnectorPanel({ authorId, openActivity }: {
  authorId: string
  openActivity?: (id: string) => void
}) {
  const [state, setState] = useState<AuthorMediaConnectorState>()
  const [settings, setSettings] = useState<AuthorMediaSettings>()
  const [capabilities, setCapabilities] = useState<AuthorMediaProbe>()
  const [qr, setQr] = useState<BilibiliAccountStatus>()
  const [qrImage, setQrImage] = useState<string>()
  const [draft, setDraft] = useState<AuthorConnectorDraft>(blankConnector)
  const [rooms, setRooms] = useState<{ id: string; title: string }[]>([])
  const [replies, setReplies] = useState<{ id: string; text: string }[]>([])
  const [incoming, setIncoming] = useState<AuthorConnectorIncoming[]>([])
  const [messageId, setMessageId] = useState('')
  const [text, setText] = useState('')
  const [video, setVideo] = useState('')
  const [publishVideo, setPublishVideo] = useState('')
  const [comment, setComment] = useState('')
  const [rootId, setRootId] = useState('')
  const [parentId, setParentId] = useState('')
  const [mentionName, setMentionName] = useState('')
  const [mentionId, setMentionId] = useState('')
  const [activityId, setActivityId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const requestIds = useRef(new Map<string, string>())
  const selected = state?.connectors.find(item => item.id === draft.id)
  const canConnect = Boolean(selected?.enabled && selected.hasSecret)

  function requestId(key: string) {
    const existing = requestIds.current.get(key)
    if (existing) return existing
    const created = crypto.randomUUID()
    requestIds.current.set(key, created)
    return created
  }

  useEffect(() => {
    let active = true
    void ipc.invoke('author-media:state').then(result => {
      if (active) { setState(result); setSettings(result.settings) }
    }).catch(() => { if (active) setError('无法读取媒体与连接器设置。') })
    return () => { active = false }
  }, [authorId])

  useEffect(() => {
    if (!qr?.challengeId || !['waiting', 'scanned'].includes(qr.state)) return
    const challengeId = qr.challengeId
    const timer = window.setTimeout(() => {
      void ipc.invoke('author-core:account-status', challengeId).then(setQr).catch(() => setError('无法检查扫码状态。'))
    }, 1_600)
    return () => window.clearTimeout(timer)
  }, [qr])

  async function run(operation: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try { await operation() }
    catch (issue) { setError(issue instanceof Error ? issue.message.slice(0, 220) : '操作失败。') }
    finally { running.current = false; setBusy(false) }
  }

  function saveSettings(event: FormEvent) {
    event.preventDefault()
    if (!settings) return
    void run(async () => {
      const result = await ipc.invoke('author-media:settings', settings)
      setState(result)
      setSettings(result.settings)
      setCapabilities(undefined)
      setNotice('媒体权限已保存。')
    })
  }

  function loadConnector(value: string) {
    const saved = state?.connectors.find(item => item.id === value)
    setDraft(saved ? { ...saved, secret: undefined } : blankConnector)
    setReplies([])
    setIncoming([])
    setMessageId('')
    setText('')
  }

  function saveConnector(event: FormEvent) {
    event.preventDefault()
    void run(async () => {
      const result = await ipc.invoke('author-connector:save', { ...draft, secret: draft.secret || undefined })
      const saved = result.connectors.find(item => item.id === draft.id ||
        !state?.connectors.some(previous => previous.id === item.id))
      setState(result)
      if (saved) setDraft({ ...saved, secret: undefined })
      setReplies([])
      setIncoming([])
      setMessageId('')
      setNotice('连接器已保存。')
    })
  }

  function bridgeAction(action: 'probe' | 'receive' | 'group-replies' | 'deliver') {
    if (!selected) return
    void run(async () => {
      const input = { connectorId: selected.id, expectedRevision: selected.revision }
      if (action === 'probe') {
        await ipc.invoke('author-connector:probe', input)
        setNotice('连接器返回了匹配的受众确认。')
      } else if (action === 'receive') {
        const messages = await ipc.invoke('author-connector:receive', input)
        setIncoming(messages)
        setNotice(messages.length ? '已读到 ' + messages.length + ' 条消息。' : '连接器暂无消息。')
      } else if (action === 'group-replies') {
        const messages = await ipc.invoke('author-connector:group-replies', input)
        setReplies(messages)
        if (!messages.length) setNotice('该群房暂无可外发的作者回复。')
      } else {
        const result = await ipc.invoke('author-connector:deliver', { ...input,
          requestId: requestId(JSON.stringify([selected.id, messageId, text.trim()])),
          ...(selected.roomId ? { messageId } : { text }) })
        if (result) {
          setNotice(deliveryStatus[result.status])
          setState(await ipc.invoke('author-media:state'))
          if (result.status === 'delivered') { setMessageId(''); setText('') }
        }
      }
    })
  }

  const probe = () => void run(async () => { setCapabilities(await ipc.invoke('author-media:probe')) })
  const startStudy = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const result = await ipc.invoke('author-media:study', { sourceUrl: video, requestId: crypto.randomUUID() })
      setActivityId(result.activityId ?? '')
      setNotice(result.activityId ? '已开始读取，结果会写入学习活动。' : result.code ?? '当前无法读取。')
    })
  }

  const startAuthorization = () => void run(async () => {
    const result = await ipc.invoke('author-connector:bilibili-authorize')
    setQr(result)
    setQrImage(result.qrImage)
    if (result.errorCode) setError(result.errorCode)
  })

  function confirmAuthorization() {
    if (!qr?.challengeId) return
    const id = qr.challengeId
    void run(async () => {
      const result = await ipc.invoke('author-core:account-confirm', id)
      setQr(result)
      setQrImage(undefined)
      setCapabilities(undefined)
      if (result.errorCode) setError(result.errorCode)
      else setNotice(result.publishAuthorized ? '已授权这个账号公开发言。' : '扫码会话未取得公开发言权限。')
    })
  }

  function publish(event: FormEvent) {
    event.preventDefault()
    void run(async () => {
      const result = await ipc.invoke('author-connector:bilibili-publish', {
        sourceUrl: publishVideo,
        requestId: requestId(JSON.stringify([publishVideo.trim(), rootId.trim(), parentId.trim(), mentionName.trim(), mentionId.trim(), comment.trim()])),
        text: comment,
        rootId: rootId.trim() || undefined, parentId: parentId.trim() || undefined,
        ...(mentionName.trim() || mentionId.trim() ? { mention: { name: mentionName.trim(), userId: mentionId.trim() } } : {}),
      })
      if (result) {
        setState(await ipc.invoke('author-media:state'))
        setNotice(deliveryStatus[result.status])
        if (result.status === 'delivered') setComment('')
      }
    })
  }

  const check = (key: 'discoverBilibili' | 'readVideoFrames' | 'allowBilibiliPublish', label: string) => settings &&
    <label className="author-media-toggle"><input type="checkbox" checked={settings[key]}
      onChange={event => setSettings({ ...settings, [key]: event.target.checked })} />{label}</label>
  const modelField = (key: 'visionModelId' | 'audioProfileId', label: string) => settings && <label className="author-life-field">
    <span>{label}</span>
    <select value={settings[key] ?? ''} onChange={event => {
      const selected = state?.models.find(model => model.id === event.target.value)
      setSettings({ ...settings, [key]: event.target.value,
        ...(key === 'audioProfileId' && !settings.audioModel && selected?.protocol === 'gemini' ? { audioModel: selected.modelName } : {}) })
    }}>
      <option value="">跟随日常模型</option>
      {settings[key] && !state?.models.some(model => model.id === settings[key]) && <option value={settings[key]}>原模型不可用</option>}
      {state?.models.map(model => <option key={model.id} value={model.id}>{model.label} · {model.modelName}</option>)}
    </select>
  </label>

  return <section className="author-life author-media-connector" aria-label="媒体与外部连接器">
    <div className="author-life-heading"><h3>媒体与外部连接器</h3></div>
    {error && <p className="author-life-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!state ? <p>正在读取设置…</p> : <>
      <article className="author-life-card">
        <h4>视频发现与采样</h4>
        <form className="author-media-form" onSubmit={saveSettings}>
          {check('discoverBilibili', '允许发现 B 站首页、搜索和相关视频')}
          {check('readVideoFrames', '允许把公开视频的一帧发送给所选画面模型')}
          {modelField('visionModelId', '画面模型')}
          {modelField('audioProfileId', '音频服务')}
          <label className="author-life-field"><span>音频转写模型（留空停用）</span>
            <input value={settings?.audioModel ?? ''} maxLength={120} placeholder="whisper-1"
              onChange={event => settings && setSettings({ ...settings, audioModel: event.target.value })} />
          </label>
          <p className="author-life-meta">音频转写最多发送 12 秒到所选服务地址。</p>
          {check('allowBilibiliPublish', '允许单独确认后使用 B 站账号公开发言')}
          <div className="author-life-actions">
            <Button type="submit" size="sm" disabled={busy || !settings}>保存媒体与外发权限</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={probe}>检查依赖和授权</Button>
          </div>
        </form>
        {capabilities && <ul>
          <li>FFmpeg · {capabilities.ffmpeg === 'available' ? '可用' : '未找到'}</li>
          <li>画面 · {capabilityStatus[capabilities.vision]}</li>
          <li>音频 · {capabilityStatus[capabilities.audio]}</li>
          <li>B 站公开发言 · {capabilityStatus[capabilities.biliPublish]}</li>
        </ul>}
        <form className="author-media-form" onSubmit={startStudy}>
          <label className="author-life-field"><span>要读取的 B 站视频链接</span>
            <input type="url" required value={video} onChange={event => setVideo(event.target.value)} />
          </label>
          <div className="author-life-actions">
            <Button type="submit" size="sm" variant="outline" disabled={busy}>读取这个分 P</Button>
            {activityId && openActivity && <Button type="button" size="sm" variant="ghost"
              onClick={() => openActivity(activityId)}>查看访问记录</Button>}
          </div>
        </form>
      </article>
      <article className="author-life-card">
        <h4>B 站公开评论和回复</h4>
        <Button type="button" size="sm" variant="outline"
          disabled={busy || !state.settings.allowBilibiliPublish} onClick={startAuthorization}>扫码授权公开发言</Button>
        {qrImage && qr && ['waiting', 'scanned'].includes(qr.state) &&
          <p><img className="author-media-qr" src={qrImage} alt="用哔哩哔哩客户端扫码授权" /></p>}
        {qr?.state === 'confirmed' && <Button type="button" size="sm" disabled={busy} onClick={confirmAuthorization}>
          保存已确认账号 {qr.account?.maskedName}</Button>}
        {qr?.state === 'expired' && <p role="status">扫码授权已过期。</p>}
        <form className="author-media-form" onSubmit={publish}>
          <label className="author-life-field"><span>发言视频链接</span>
            <input type="url" required value={publishVideo} onChange={event => setPublishVideo(event.target.value)} /></label>
          <div className="author-life-actions">
            <label className="author-life-field"><span>所回复的一级评论 ID（可选）</span>
              <input inputMode="numeric" maxLength={20} value={rootId} onChange={event => setRootId(event.target.value)} /></label>
            <label className="author-life-field"><span>具体回复 ID（可选）</span>
              <input inputMode="numeric" maxLength={20} value={parentId} onChange={event => setParentId(event.target.value)} /></label>
          </div>
          <div className="author-life-actions">
            <label className="author-life-field"><span>提及的昵称（可选）</span>
              <input maxLength={30} value={mentionName} onChange={event => setMentionName(event.target.value)} /></label>
            <label className="author-life-field"><span>对应 UID（可选）</span>
              <input inputMode="numeric" maxLength={20} value={mentionId} onChange={event => setMentionId(event.target.value)} /></label>
          </div>
          <label className="author-life-field"><span>公开发言正文</span>
            <textarea required maxLength={500} value={comment} onChange={event => setComment(event.target.value)} /></label>
          <Button type="submit" size="sm" variant="outline" disabled={busy || !state.settings.allowBilibiliPublish}>核对并发送</Button>
        </form>
      </article>
      <article className="author-life-card">
        <h4>扩展连接器</h4>
        <label className="author-life-field"><span>已连接的扩展</span>
          <select value={draft.id ?? ''} onChange={event => loadConnector(event.target.value)}>
            <option value="">新建连接器</option>
            {state.connectors.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <form className="author-media-form" onSubmit={saveConnector}>
          <label className="author-life-field"><span>名称</span>
            <input required maxLength={80} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
          <label className="author-life-field"><span>服务地址</span>
            <input required type="url" maxLength={300} value={draft.endpoint}
              onChange={event => setDraft({ ...draft, endpoint: event.target.value })} /></label>
          <label className="author-life-field"><span>受众标识</span>
            <input required maxLength={80} value={draft.audience} onChange={event => setDraft({ ...draft, audience: event.target.value })} /></label>
          <div className="author-life-actions">
            <label className="author-life-field"><span>绑定群房（可选）</span>
              <select value={draft.roomId ?? ''} onChange={event => setDraft({ ...draft, roomId: event.target.value || undefined })}>
                <option value="">单独扩展</option>
                {draft.roomId && !rooms.some(room => room.id === draft.roomId) && <option value={draft.roomId}>{draft.roomId}</option>}
                {rooms.map(room => <option key={room.id} value={room.id}>{room.title}</option>)}
              </select>
            </label>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
              const result = await ipc.invoke('author-rooms:state')
              setRooms(result.rooms.filter(room => room.kind === 'group'))
            })}>载入群房</Button>
          </div>
          <label className="author-life-field"><span>连接令牌 {selected?.hasSecret ? '（已保存）' : ''}</span>
            <input type="password" autoComplete="new-password" maxLength={160} value={draft.secret ?? ''}
              onChange={event => setDraft({ ...draft, secret: event.target.value })} /></label>
          <label className="author-media-toggle"><input type="checkbox" checked={draft.enabled}
            onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />授权连接该受众</label>
          <div className="author-life-actions">
            <Button type="submit" size="sm" disabled={busy}>保存连接器</Button>
            {selected && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => {
              setState(await ipc.invoke('author-connector:remove', { id: selected.id, revision: selected.revision }))
              loadConnector('')
            })}>移除连接器</Button>}
          </div>
        </form>
        {canConnect && <div className="author-media-form">
          <div className="author-life-actions">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => bridgeAction('probe')}>测试连接</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => bridgeAction('receive')}>读取新消息</Button>
            {selected?.roomId && <Button type="button" size="sm" variant="outline" disabled={busy}
              onClick={() => bridgeAction('group-replies')}>载入群房回复</Button>}
          </div>
          {incoming.length > 0 && <ul>{incoming.map(item => <li key={item.id}>{item.senderName} · {item.text}</li>)}</ul>}
          {selected?.roomId ? <label className="author-life-field"><span>待发的群房回复</span>
            <select value={messageId} onChange={event => setMessageId(event.target.value)}>
              <option value="">选择作者回复</option>
              {replies.map(reply => <option key={reply.id} value={reply.id}>{reply.text}</option>)}
            </select></label> : <label className="author-life-field"><span>待发正文</span>
            <textarea maxLength={500} value={text} onChange={event => setText(event.target.value)} /></label>}
          <Button type="button" size="sm" variant="outline" disabled={busy || !(selected?.roomId ? messageId : text.trim())}
            onClick={() => bridgeAction('deliver')}>核对并发送</Button>
        </div>}
      </article>
      <article className="author-life-card">
        <h4>外部送达记录</h4>
        {state.deliveries.length > 0 ? <ul>{state.deliveries.map(entry => <li key={entry.id}>
          <p>{entry.target} · {deliveryStatus[entry.status]}</p>
          <time dateTime={new Date(entry.at).toISOString()}>{new Date(entry.at).toLocaleString()}</time>
          {entry.externalId && <span> · {entry.externalId}</span>}
          {entry.code && <small> · {entry.code}</small>}
        </li>)}</ul> : <p>还没有外发记录。</p>}
      </article>
    </>}
  </section>
}
