import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, BedDouble, History, House, LogOut, MessageCircle, RefreshCw, Users } from 'lucide-react'
import type {
  AuthorRoom, AuthorRoomChange, AuthorRoomDay, AuthorRoomMessage, AuthorRoomPage, AuthorRoomsState,
} from '../../shared/author-rooms'
import type { AuthorConversationEvent } from '../../shared/author-conversation'
import { AUTHOR_ROOM_HANDOFF_LIMIT, readAuthorRoomHandoff, writeAuthorRoomHandoff } from '../../shared/author-room-handoff'
import { ipc } from '../../services/ipc-client'
import { randomUUID } from '../../utils/id'
import { Button } from '../ui/Button'
import { useRoomLabels } from './author-room-labels'
import './author-room-panel.css'

type Tab = 'rooms' | 'people' | 'dreams' | 'daily'
type Change = (input: AuthorRoomChange) => Promise<boolean>
type FormKind = 'private' | 'group' | 'outing'

export interface AuthorRoomsPanelProps {
  initialTab?: Tab
  onOpenHome?: () => void
  onOpenActivity?: (activityId?: string, sequence?: number) => void
  onConfigure?: () => void
  onOpenInbox?: (eventId?: string) => void
}

const tabs = [
  { id: 'rooms', Icon: House }, { id: 'people', Icon: Users },
  { id: 'dreams', Icon: BedDouble }, { id: 'daily', Icon: History },
] as const
const staleCodes = new Set(['AUTHOR_ROOM_STATE_CHANGED', 'AUTHOR_ROOM_STANCE_CHANGED'])

const roomApi = {
  state: () => ipc.invoke('author-rooms:state'),
  page: (roomId: string, before?: number) => ipc.invoke('author-rooms:page', roomId, before),
  day: (day: string, visitsBefore?: AuthorRoomDay['nextVisitsBefore']) =>
    ipc.invoke('author-rooms:day', { day, visitsBefore: visitsBefore ?? undefined }),
  change: (input: AuthorRoomChange) => ipc.invoke('author-rooms:change', input),
}

function displayTime(at: number, locale: string, timeZone: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone }).format(at)
}

function messageName(message: AuthorRoomMessage, label: ReturnType<typeof useRoomLabels>['label']) {
  return message.name ?? label(message.origin === 'author' ? 'author' : 'owner')
}

function memberNameAt(members: AuthorRoomPage['members'], index: number) {
  const member = members[index]
  const duplicate = members.some(other => other.id !== member.id && other.name === member.name)
  return duplicate ? member.name + ' · ' + (index + 1) : member.name
}

export default function AuthorRoomsPanel({ initialTab = 'rooms', onOpenHome, onOpenActivity, onConfigure, onOpenInbox }: AuthorRoomsPanelProps) {
  const { label } = useRoomLabels()
  const [tab, setTab] = useState<Tab>(initialTab)
  const [state, setState] = useState<AuthorRoomsState>()
  const [page, setPage] = useState<AuthorRoomPage>()
  const [selected, setSelected] = useState('')
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [statusError, setStatusError] = useState(false)
  const [pageError, setPageError] = useState(false)
  const [actionError, setActionError] = useState('')
  const roomId = selected || state?.activeRoomId

  useEffect(() => { setTab(initialTab) }, [initialTab])
  const refresh = useCallback(() => setVersion(value => value + 1), [])

  useEffect(() => {
    let alive = true
    roomApi.state().then(value => {
      if (!alive) return
      setState(value)
      setStatusError(false)
    }).catch(() => { if (alive) setStatusError(true) })
    return () => { alive = false }
  }, [version])

  useEffect(() => {
    let alive = true
    if (roomId && (tab === 'rooms' || tab === 'people')) {
      roomApi.page(roomId).then(value => {
        if (!alive) return
        setPage(value)
        setPageError(false)
      }).catch(() => { if (alive) setPageError(true) })
    }
    return () => { alive = false }
  }, [roomId, version, tab])

  const change: Change = async input => {
    if (lock.current) return false
    lock.current = true
    setBusy(true)
    setActionError('')
    try {
      await roomApi.change(input)
      if (input.action === 'create' || input.action === 'leave' || input.action === 'return' || input.action === 'select') {
        setPage(undefined)
        setSelected('')
      }
      refresh()
      return true
    } catch (error) {
      const code = String(error).match(/AUTHOR_(?:ROOM|MODEL)_[A-Z_]+/u)?.[0]
      setActionError(code ?? 'failed')
      if (code && staleCodes.has(code)) refresh()
      return false
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const moreMessages = async () => {
    if (!page?.nextBefore || busy || lock.current) return
    lock.current = true
    const before = page.nextBefore
    setBusy(true)
    try {
      const result = await roomApi.page(page.room.id, before)
      setPage(prior => prior && prior.room.id === result.room.id && prior.nextBefore === before
        ? { ...prior, messages: [...prior.messages, ...result.messages], nextBefore: result.nextBefore }
        : prior)
    } catch {
      setActionError('failed')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const actionLabel = staleCodes.has(actionError) ? 'stale'
    : actionError === 'AUTHOR_MODEL_NOT_CONFIGURED' ? 'modelMissing' : actionError === 'AUTHOR_ROOM_BUSY' ? 'busy' : 'changeError'

  return (
    <section className="author-life author-rooms">
      <header className="author-life-heading">
        <h2>{label('title')}</h2>
        <Button type="button" size="sm" variant="outline" onClick={refresh} disabled={busy}>
          <RefreshCw size={14} /> {label('refresh')}
        </Button>
      </header>
      <nav className="author-rooms-tabs" aria-label={label('title')}>
        {tabs.map(({ id, Icon }) => (
          <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
            <Icon size={15} /> {label(id)}
          </button>
        ))}
      </nav>
      {(statusError || pageError && (tab === 'rooms' || tab === 'people')) && <p className="author-life-error" role="alert">{label('loadError')}</p>}
      {actionError && <div className="author-life-actions" role="alert">
        <p className="author-life-error">{label(actionLabel)}</p>
        {actionLabel === 'modelMissing' && onConfigure && <Button type="button" variant="outline" size="sm" onClick={onConfigure}>{label('configure')}</Button>}
      </div>}
      {busy && <p className="author-life-meta" role="status">{label('saving')}</p>}
      {!state && !statusError && <p role="status">{label('loading')}</p>}
      {state && tab === 'dreams' && <DreamsView state={state} busy={busy} change={change} />}
      {state && tab === 'daily' && <DailyView state={state} version={version} onOpenActivity={onOpenActivity} />}
      {state && (tab === 'rooms' || tab === 'people') && <div className="author-rooms-layout">
        <RoomList state={state} roomId={roomId} tab={tab} disabled={busy}
          selectRoom={id => { setSelected(id); setPageError(false) }} change={change} />
        <div className="author-rooms-detail">
          {page && page.room.id === roomId
            ? tab === 'rooms'
              ? <RoomView key={page.room.id} page={page} state={state} busy={busy} change={change} onOpenHome={onOpenHome}
                onOpenInbox={onOpenInbox} moreMessages={moreMessages} />
              : <PeopleView key={page.room.id} page={page} state={state} busy={busy} moreMessages={moreMessages} change={change} />
            : !pageError && <p className="author-life-meta" role="status">{label('loading')}</p>}
        </div>
      </div>}
    </section>
  )
}

function roomTitle(room: AuthorRoom, label: ReturnType<typeof useRoomLabels>['label']) {
  return room.kind === 'home' ? label('home') : room.title
}

function RoomList({ state, roomId, tab, disabled, selectRoom, change }: {
  state: AuthorRoomsState; roomId?: string; tab: Tab; disabled: boolean; selectRoom: (id: string) => void; change: Change
}) {
  const { label } = useRoomLabels()
  const [form, setForm] = useState<FormKind>()
  const [title, setTitle] = useState('')
  const [handoff, setHandoff] = useState('')
  const [carryAppointments, setCarryAppointments] = useState(false)
  const [document, setDocument] = useState('')
  const [importStatus, setImportStatus] = useState<'importedContext' | 'invalidHandoff'>()
  const active = state.rooms.find(room => room.id === state.activeRoomId)
  const canHandoff = active?.kind === 'home' || active?.kind === 'private'

  const start = (kind?: FormKind) => {
    setForm(kind)
    setTitle('')
    setHandoff('')
    setCarryAppointments(false)
    setDocument('')
    setImportStatus(undefined)
  }

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!form || !title.trim()) return
    const base = { revision: state.revision, title: title.trim(), requestId: randomUUID() }
    const result = await change(form === 'outing'
      ? { action: 'leave', ...base }
      : { action: 'create', kind: form,
          handoff: form === 'private' && canHandoff ? handoff.trim() || undefined : undefined,
          carryAppointments: form === 'private' && canHandoff && carryAppointments,
          ...base })
    if (result) start()
  }

  const preview = () => {
    const summary = readAuthorRoomHandoff(document)
    setImportStatus(summary ? 'importedContext' : 'invalidHandoff')
    if (summary) setHandoff(summary)
  }

  return <aside className="author-rooms-sidebar">
    {state.awayFromId && <div className="author-life-card">
      <p className="author-life-meta">{label('away')}{active && ' · ' + roomTitle(active, label)}</p>
      <Button type="button" variant="outline" size="sm" disabled={disabled}
        onClick={() => { void change({ action: 'return', revision: state.revision }) }}>
        <ArrowLeft size={14} /> {label('returnHome')}
      </Button>
    </div>}
    <ul className="author-rooms-list" aria-label={label('rooms')}>
      {state.rooms.map(room => <li key={room.id}>
        <button type="button" aria-pressed={room.id === roomId} onClick={() => selectRoom(room.id)}>
          <strong>{roomTitle(room, label)}</strong>
          <span>{room.id === state.activeRoomId ? label('current') : room.archivedAt !== null ? label('archived') : label(room.kind)}</span>
        </button>
      </li>)}
    </ul>
    {tab === 'rooms' && !state.awayFromId && (form ? <form className="author-life-card" onSubmit={save}>
      <label>{label(form === 'outing' ? 'outingName' : 'roomName')}
        <input value={title} onChange={event => setTitle(event.target.value)} maxLength={80} autoComplete="off" required />
      </label>
      {form === 'private' && canHandoff && <label>{label('handoffInput')}
        <textarea rows={4} value={handoff} onChange={event => setHandoff(event.target.value)} maxLength={AUTHOR_ROOM_HANDOFF_LIMIT} />
        <small>{label('handoffHint')}</small>
      </label>}
      {form === 'private' && canHandoff && <details className="author-rooms-transfer">
        <summary>{label('importHandoff')}</summary>
        <label>{label('importGuide')}
          <textarea rows={4} value={document} maxLength={24_000} aria-label={label('importHandoff')}
            onChange={event => { setDocument(event.target.value); setImportStatus(undefined) }} />
        </label>
        <Button type="button" variant="outline" size="sm" disabled={!document.trim() || disabled} onClick={preview}>{label('previewHandoff')}</Button>
        {importStatus && <p className={importStatus === 'invalidHandoff' ? 'author-life-error' : 'author-life-meta'} role="status">{label(importStatus)}</p>}
      </details>}
      {form === 'private' && canHandoff && <label className="author-rooms-checkbox">
        <input type="checkbox" checked={carryAppointments} onChange={event => setCarryAppointments(event.target.checked)} />
        {label('carryAppointments')}
      </label>}
      {form === 'group' && <small>{label('groupHint')}</small>}
      {form === 'outing' && <small>{label('outingHint')}</small>}
      <div className="author-life-actions">
        <Button type="submit" size="sm" disabled={disabled || !title.trim()}>{label('save')}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => start()}>{label('cancel')}</Button>
      </div>
    </form> : <div className="author-rooms-new">
      <Button type="button" size="sm" variant="outline" onClick={() => start('private')}>{label('newPrivate')}</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => start('group')}><Users size={14} />{label('newGroup')}</Button>
      <Button type="button" size="sm" variant="outline" onClick={() => start('outing')}><LogOut size={14} />{label('newOuting')}</Button>
    </div>)}
  </aside>
}

interface RoomViewProps {
  page: AuthorRoomPage
  state: AuthorRoomsState
  busy: boolean
  moreMessages: () => Promise<void>
}

function RoomView({ page, state, busy, change, moreMessages, onOpenHome, onOpenInbox }: RoomViewProps & {
  change: Change; onOpenHome?: () => void; onOpenInbox?: (eventId?: string) => void
}) {
  const { label, locale } = useRoomLabels()
  const { room, handoff, pressure } = page
  const from = handoff && state.rooms.find(item => item.id === handoff.fromRoomId)
  const isHome = room.kind === 'home'
  const editable = !isHome && room.archivedAt === null && room.id === state.activeRoomId
  const replies = new Set(page.messages.flatMap(message => message.replyTo ? [message.replyTo] : []))
  const keepsakes = isHome ? state.keepsakes : page.keepsakes
  const nominations = new Set(keepsakes.map(item => item.sourceId))
  const [memberName, setMemberName] = useState('')
  const [speech, setSpeech] = useState('')
  const [actor, setActor] = useState('')
  const saveMember = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (await change({ action: 'member', roomId: room.id, name: memberName, requestId: randomUUID() })) setMemberName('')
  }
  const addSpeech = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const result = await change({ action: 'post', roomId: room.id, actorId: actor || undefined, text: speech, requestId: randomUUID() })
    if (result) setSpeech('')
  }

  return <>
    <header className="author-life-heading">
      <div>
        <h3>{roomTitle(room, label)}</h3>
        <p className="author-life-meta">{label(room.kind)}</p>
      </div>
      {isHome && onOpenHome && <Button type="button" size="sm" onClick={onOpenHome}><MessageCircle size={15} /> {label('openHome')}</Button>}
      {!state.awayFromId && state.activeRoomId !== room.id && room.kind !== 'outing' &&
        <Button type="button" size="sm" variant="outline" disabled={busy}
          onClick={() => { void change({ action: 'select', roomId: room.id, revision: state.revision }) }}>{label('enter')}</Button>}
    </header>
    <div className="author-life-card author-rooms-pressure">
      <h4>{label(isHome ? 'homeRecent' : 'pressure')}</h4>
      <p>{pressure.messages} {label('messageCount')} · {pressure.characters.toLocaleString(locale)} {label('chars')}</p>
      {pressure.suggested && <p className="author-life-meta">{label('pressureHint')}</p>}
    </div>
    {handoff && <details className="author-life-card author-rooms-handoff">
      <summary>{label(handoff.consumedAt === null ? 'pendingHandoff' : 'usedHandoff')}</summary>
      {from && <small>{label('sourceRoom')} · {roomTitle(from, label)}</small>}
      {handoff.summary && <p>{handoff.summary}</p>}
      {handoff.carryAppointments && <p className="author-life-meta">{label('carryAppointments')}</p>}
      {handoff.summary && <HandoffExport text={handoff.summary} />}
    </details>}
    {isHome && <WishesView onOpenInbox={onOpenInbox} />}
    {keepsakes?.length > 0 && <section className="author-life-card">
      <h4>{label('keepsakes')}</h4>
      {keepsakes.map(item => <article className="author-rooms-stance" key={item.id}>
        <blockquote>{item.excerpt}</blockquote>
        <small>{label(item.status === 'accepted' ? 'acceptedKeepsake' : item.status === 'declined' ? 'declinedKeepsake' : 'pendingKeepsake')}</small>
        {item.status === 'pending' && <div className="author-life-actions">
          <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={() => { void change({ action: 'decide-keepsake', id: item.id, accept: true }) }}>{label('approveKeepsake')}</Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy}
            onClick={() => { void change({ action: 'decide-keepsake', id: item.id, accept: false }) }}>{label('declineKeepsake')}</Button>
        </div>}
      </article>)}
    </section>}
    {room.kind === 'group' && <div className="author-life-card">
      <p className="author-life-meta">{label('groupHint')}</p>
      {page.members.length > 0 && <ul className="author-rooms-members">{page.members.map(member => <li key={member.id}>{member.name}</li>)}</ul>}
      {editable && <form onSubmit={saveMember} className="author-rooms-member-form">
        <label>{label('memberName')} <input value={memberName} onChange={event => setMemberName(event.target.value)} maxLength={60} required /></label>
        <Button type="submit" size="sm" variant="outline" disabled={busy || !memberName.trim()}>{label('addMember')}</Button>
      </form>}
    </div>}
    {editable && <form className="author-life-card" onSubmit={addSpeech}>
      {room.kind === 'group' && page.members.length > 0 && <label>{label('speaker')}
        <select value={actor} onChange={event => setActor(event.target.value)}>
          <option value="">{label('owner')}</option>
          {page.members.map((member, index) => <option key={member.id} value={member.id}>{memberNameAt(page.members, index)}</option>)}
        </select>
      </label>}
      <label>{label('post')}<textarea rows={3} maxLength={3000} required value={speech} onChange={event => setSpeech(event.target.value)} /></label>
      <div className="author-life-actions"><Button type="submit" size="sm" disabled={busy || !speech.trim()}>{label('save')}</Button></div>
    </form>}
    {page.messages.length === 0 && <p className="author-life-meta">{label('noMessages')}</p>}
    <ol className="author-rooms-messages">
      {page.messages.map(message => <li className="author-life-card" key={message.id}>
        <header className="author-life-heading">
          <strong>{messageName(message, label)}{message.origin === 'relay' || message.origin === 'bridge' ? <small> · {label(message.origin)}</small> : null}</strong>
          <time className="author-life-meta" dateTime={new Date(message.createdAt).toISOString()}>{displayTime(message.createdAt, locale, state.timeZone)}</time>
        </header>
        <p>{message.text}</p>
        {editable && room.kind === 'outing' && message.origin === 'author' && !nominations.has(message.id) && (keepsakes?.length ?? 0) < 3 &&
          <Button type="button" variant="outline" size="sm" disabled={busy}
            onClick={() => { void change({ action: 'keepsake', roomId: room.id, messageId: message.id }) }}>{label('requestKeepsake')}</Button>}
        {(isHome || editable) && message.origin !== 'author' && <div className="author-life-actions">
          {editable && !replies.has(message.id) && <Button type="button" variant="outline" size="sm" disabled={busy}
            onClick={() => { void change({ action: 'reply', roomId: room.id, messageId: message.id, requestId: randomUUID() }) }}>{label('askReply')}</Button>}
          <Button type="button" variant="ghost" size="sm" disabled={busy}
            onClick={() => { void change({ action: 'stance', roomId: room.id, messageId: message.id, requestId: randomUUID() }) }}>{label('askStance')}</Button>
        </div>}
      </li>)}
    </ol>
    {page.nextBefore && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { void moreMessages() }}>{label('history')}</Button>}
  </>
}

function WishesView({ onOpenInbox }: { onOpenInbox?: (eventId?: string) => void }) {
  const { label } = useRoomLabels()
  const [wishes, setWishes] = useState<AuthorConversationEvent[]>([])
  useEffect(() => {
    let live = true
    void ipc.invoke('author-core:main-thread-page', { limit: 40 }).then(({ events }) => {
      if (live) setWishes(events.filter(event => !event.removed && event.request?.status === 'pending').slice(0, 5))
    }, () => {})
    return () => { live = false }
  }, [])
  if (!wishes.length) return null
  return <section className="author-life-card">
    <h4>{label('wishes')}</h4>
    {wishes.map(wish => <article className="author-rooms-stance" key={wish.id}>
      <blockquote>{wish.text}</blockquote>
      {onOpenInbox && <button type="button" className="author-life-link" onClick={() => onOpenInbox(wish.id)}>{label('openInbox')}</button>}
    </article>)}
  </section>
}

function HandoffExport({ text }: { text: string }) {
  const { label } = useRoomLabels()
  const document = writeAuthorRoomHandoff(text)
  const [status, setStatus] = useState<'copiedHandoff' | 'copyFailed'>()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(document)
      setStatus('copiedHandoff')
    } catch {
      setStatus('copyFailed')
    }
  }
  return <details className="author-rooms-transfer">
    <summary>{label('copyHandoff')}</summary>
    <textarea rows={4} aria-label={label('copyHandoff')} readOnly value={document} />
    <Button type="button" variant="outline" size="sm" onClick={() => { void copy() }}>{label('copyHandoff')}</Button>
    {status && <p className="author-life-meta" role="status">{label(status)}</p>}
  </details>
}

function PeopleView({ page, state, busy, moreMessages, change }: RoomViewProps & { change: Change }) {
  const { label, locale } = useRoomLabels()
  const [actor, setActor] = useState('owner')
  const [revision, setRevision] = useState<{ id: string; quoteId: string }>()
  const messages = page.messages.filter(message => message.actorId === actor)
  const stances = page.stances.filter(stance => stance.actorId === actor)
  return <>
    <h3>{roomTitle(page.room, label)}</h3>
    <label>{label('profile')}
      <select value={actor} onChange={event => { setActor(event.target.value); setRevision(undefined) }}>
        <option value="owner">{label('owner')}</option>
        {page.members.map((member, index) => <option key={member.id} value={member.id}>
          {memberNameAt(page.members, index)}
        </option>)}
      </select>
    </label>
    <section className="author-life-card">
      <h4>{label('quote')}</h4>
      {!messages.length && <p className="author-life-meta">{label('noMessages')}</p>}
      {messages.map(message => <figure key={message.id}>
        <figcaption className="author-life-meta">{displayTime(message.createdAt, locale, state.timeZone)}
          {message.origin === 'relay' || message.origin === 'bridge' ? ' · ' + label(message.origin) : ''}</figcaption>
        <blockquote>{message.text}</blockquote>
      </figure>)}
      {page.nextBefore && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { void moreMessages() }}>{label('history')}</Button>}
    </section>
    <section className="author-life-card">
      <h4>{label('stance')}</h4>
      {!stances.length && <p className="author-life-meta">{label('noStance')}</p>}
      {stances.map(stance => {
        const replaced = stances.some(view => view.supersedes === stance.id)
        const quotes = messages.filter(message => message.id !== stance.evidenceId)
        const review = revision?.id === stance.id ? revision : undefined
        return <article className="author-rooms-stance" key={stance.id}>
          <small>{replaced && label('formerStance') + ' · '}{displayTime(stance.createdAt, locale, state.timeZone)} · {stance.model}</small>
          <p>{stance.text}</p>
          <details>
            <summary>{label('quote')}</summary>
            <blockquote>{stance.evidence.text}</blockquote>
          </details>
          {!replaced && page.room.archivedAt === null && quotes.length > 0 && (review
            ? <form className="author-life-card" onSubmit={async event => {
                event.preventDefault()
                const ok = await change({ action: 'stance', roomId: page.room.id, requestId: randomUUID(),
                  messageId: review.quoteId, priorStanceId: stance.id })
                if (ok) setRevision(undefined)
              }}>
                <label>{label('evidenceQuote')}
                  <select value={review.quoteId} onChange={event => setRevision({ id: stance.id, quoteId: event.target.value })}>
                    {quotes.map(quote => <option key={quote.id} value={quote.id}>{quote.text.slice(0, 100)}</option>)}
                  </select>
                </label>
                <div className="author-life-actions">
                  <Button type="submit" size="sm" disabled={busy}>{label('reviseStance')}</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setRevision(undefined)}>{label('cancel')}</Button>
                </div>
              </form>
            : <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setRevision({ id: stance.id, quoteId: quotes[0].id })}>
                {label('reviseStance')}
              </Button>)}
        </article>
      })}
    </section>
  </>
}

function DreamsView({ state, busy, change }: { state: AuthorRoomsState; busy: boolean; change: Change }) {
  const { label, locale } = useRoomLabels()
  const [seed, setSeed] = useState('')
  const written = state.dreams.some(dream => dream.day === state.today)
  const write = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (await change({ action: 'dream', requestId: randomUUID(), seed: seed.trim() || undefined })) setSeed('')
  }

  return <div className="author-rooms-detail">
    <header>
      <h3>{label('dreams')}</h3>
      <p className="author-life-meta">{label('fictional')}</p>
    </header>
    {written ? <p>{label('dreamWritten')}</p> : <form className="author-life-card" onSubmit={write}>
      <label>{label('dreamSeed')}<textarea value={seed} rows={2} maxLength={400} onChange={event => setSeed(event.target.value)} /></label>
      <div className="author-life-actions"><Button type="submit" size="sm" disabled={busy}>{label('createDream')}</Button></div>
    </form>}
    {state.dreams.length === 0 && <p className="author-life-meta">{label('noDreams')}</p>}
    {state.dreams.map(dream => <article className="author-life-card author-rooms-dream" key={dream.id}>
      <header className="author-life-heading">
        <time dateTime={dream.day}>{dream.day}</time>
        <small>{displayTime(dream.createdAt, locale, state.timeZone)} · {dream.model}</small>
      </header>
      <p>{dream.text}</p>
    </article>)}
  </div>
}

function DailyView({ state, version, onOpenActivity }: {
  state: AuthorRoomsState; version: number; onOpenActivity: AuthorRoomsPanelProps['onOpenActivity']
}) {
  const { label, locale } = useRoomLabels()
  const [day, setDay] = useState(state.today)
  const [result, setResult] = useState<{ day: string; data: AuthorRoomDay }>()
  const [error, setError] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const data = result?.day === day ? result.data : undefined

  useEffect(() => {
    let alive = true
    roomApi.day(day).then(value => {
      if (!alive) return
      setResult({ day, data: value })
      setError(false)
    }).catch(() => { if (alive) setError(true) })
    return () => { alive = false }
  }, [day, version])

  const more = async () => {
    if (!data?.nextVisitsBefore || loadingMore) return
    setLoadingMore(true)
    try {
      const next = await roomApi.day(day, data.nextVisitsBefore)
      setResult(previous => previous && previous.day === day ? {
        day, data: { ...next, visits: [...previous.data.visits, ...next.visits] },
      } : previous)
    } catch { setError(true) } finally { setLoadingMore(false) }
  }

  return <div className="author-rooms-detail">
    <label>{label('date')}
      <input type="date" value={day} max={state.today} onChange={event => { if (event.target.value) setDay(event.target.value) }} />
    </label>
    {error && <p className="author-life-error" role="alert">{label('loadError')}</p>}
    {!data && !error && <p role="status">{label('loading')}</p>}
    {data && <div className="author-rooms-day">
      <div className="author-rooms-detail">
        <h3>{label('visits')}</h3>
        {!data.visits.length && <p className="author-life-meta">{label('noVisits')}</p>}
        {data.visits.map(visit => <article className="author-life-card" key={visit.activityId + ':' + visit.seq}>
          <h4>{visit.title || visit.url}</h4>
          <div className="author-life-meta">{displayTime(visit.at, locale, state.timeZone)} · {label(visit.coverage === 'ok' ? 'read' : visit.coverage ?? 'opened')}</div>
          {!!visit.locators.length && <p>{visit.locators.slice(0, 4).join(' · ')}</p>}
          {onOpenActivity && <button type="button" className="author-life-link" onClick={() => onOpenActivity(visit.activityId, visit.seq)}>{label('viewActivity')}</button>}
        </article>)}
        {data.nextVisitsBefore && <Button type="button" variant="outline" size="sm" disabled={loadingMore} onClick={() => { void more() }}>{label('moreVisits')}</Button>}
      </div>
      <div className="author-rooms-detail">
        <h3>{label('statements')}</h3>
        {!data.statements.length && <p className="author-life-meta">{label('noMessages')}</p>}
        {data.statementsLimited && <p className="author-life-meta">{label('moreStatements')}</p>}
        {data.statements.map(statement => {
          const room = state.rooms.find(item => item.id === statement.roomId)
          return <article className="author-life-card" key={statement.id}>
            <small>{displayTime(statement.at, locale, state.timeZone)}{room && ' · ' + roomTitle(room, label)}</small>
            <p>{statement.text}</p>
            {statement.activityId && onOpenActivity && <button type="button" className="author-life-link"
              onClick={() => onOpenActivity(statement.activityId)}>{label('viewActivity')}</button>}
          </article>
        })}
      </div>
    </div>}
  </div>
}
