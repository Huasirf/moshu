import { useEffect, useState, type FormEvent } from 'react'
import { ipc } from '../../services/ipc-client'
import type { AuthorAppointment, AuthorWakeSettings, AuthorWakeState } from '../../shared/author-life'
import { Button } from '../ui/Button'
import { useWakeCopy, useWakeReason } from './author-wake-copy'

type OpenActivity = (id: string) => void

export function AuthorWakeSettingsPanel({ openActivity }: { openActivity: OpenActivity }) {
  const { text, at } = useWakeCopy()
  const reason = useWakeReason()
  const [state, setState] = useState<AuthorWakeState>()
  const [draft, setDraft] = useState<AuthorWakeSettings>()
  const [refresh, setRefresh] = useState(0)
  const [outcome, setOutcome] = useState<'saved' | 'failedLoad' | 'failedSave'>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const next = await ipc.invoke('author-core:wake-prefs-get')
        if (live) {
          setState(next)
          setOutcome(current => current === 'failedLoad' ? undefined : current)
        }
      } catch { if (live) setOutcome('failedLoad') }
      finally { if (live) timer = setTimeout(() => { void load() }, 5000) }
    }
    void load()
    return () => { live = false; clearTimeout(timer) }
  }, [refresh])
  const settings = draft ?? state?.settings
  const patch = (change: Partial<AuthorWakeSettings>) => { if (settings) setDraft({ ...settings, ...change }) }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!draft || busy) return
    setBusy(true)
    try {
      const next = await ipc.invoke('author-core:wake-prefs-update', draft)
      setState(next)
      setDraft(undefined)
      setOutcome('saved')
      setRefresh(value => value + 1)
    } catch { setOutcome('failedSave') }
    finally { setBusy(false) }
  }
  return <section className="author-control-card author-wake-settings">
    <div className="author-life-heading">
      <h3>{text('config')}</h3>
      <Button type="button" variant="ghost" size="sm" onClick={() => { setDraft(undefined); setRefresh(value => value + 1) }}>{text('refresh')}</Button>
    </div>
    {!state && !outcome && <p role="status">{text('pending')}</p>}
    {settings && <form className="author-life-settings" onSubmit={event => { void save(event) }}>
      <fieldset disabled={busy} className="author-settings-fields">
        <label className="author-control-checkbox"><input type="checkbox" checked={settings.manualEnabled}
          onChange={event => patch({ manualEnabled: event.currentTarget.checked })} />{text('allow')}</label>
        <label className="author-control-checkbox"><input type="checkbox" checked={settings.manualOutsideWindow} disabled={!settings.manualEnabled}
          onChange={event => patch({ manualOutsideWindow: event.currentTarget.checked })} />{text('outside')}</label>
        <small className="author-life-meta">{text('outsideHelp')}</small>
        <div className="author-control-field">
          <label htmlFor="author-manual-wake-mode">{text('mode')}</label>
          <select id="author-manual-wake-mode" value={settings.manualMode} disabled={!settings.manualEnabled}
            onChange={event => patch({ manualMode: event.currentTarget.value as AuthorWakeSettings['manualMode'] })}>
            <option value="available">{text('available')}</option>
            <option value="reflection">{text('reflection')}</option>
          </select>
        </div>
        <label className="author-control-field">{text('wait')}<input type="number" min={1} max={180} required value={settings.waitMinutes}
          onChange={event => patch({ waitMinutes: event.currentTarget.valueAsNumber || 0 })} />
          <small className="author-life-meta">{text('waitHelp')}</small>
        </label>
        <label className="author-control-checkbox"><input type="checkbox" checked={settings.appointmentsEnabled}
          onChange={event => patch({ appointmentsEnabled: event.currentTarget.checked })} />{text('scheduled')}</label>
        <small className="author-life-meta">{text('scheduleHelp')}</small>
      </fieldset>
      <div className="author-control-actions"><Button type="submit" size="sm" disabled={!draft || busy}>{text('save')}</Button>
        {draft && <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(undefined)}>{text('discard')}</Button>}
      </div>
    </form>}
    {outcome && <p role={outcome === 'saved' ? 'status' : 'alert'}>{text(outcome)}</p>}
    {state && <details className="author-control-card">
      <summary>{text('recent')}</summary>
      {!state.recent.length ? <p className="author-life-meta">{text('empty')}</p> : <ul className="author-life-list">
        {state.recent.map(run => <li key={run.requestId} className="author-wake-receipt">
          <time>{at(run.createdAt, state.timeZone)}</time>
          <span>{text(run.status)} {reason(run.code)}</span>
          {run.activityId && <Button type="button" size="sm" variant="ghost" onClick={() => openActivity(run.activityId!)}>{text('live')}</Button>}
        </li>)}
      </ul>}
    </details>}
  </section>
}

const localInputTime = (at: number) => {
  const date = new Date(at)
  return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

export function AuthorAppointmentsPanel({ openActivity, openSettings }: {
  openActivity: OpenActivity
  openSettings: () => void
}) {
  const { text, at } = useWakeCopy()
  const reason = useWakeReason()
  const [data, setData] = useState<{ appointments: AuthorAppointment[]; settings: AuthorWakeState }>()
  const [edit, setEdit] = useState<AuthorAppointment>()
  const [title, setTitle] = useState('')
  const [when, setWhen] = useState('')
  const [error, setError] = useState<'failedLoad' | 'failedSave' | 'invalidDate'>()
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const [appointments, settings] = await Promise.all([
          ipc.invoke('author-core:appointment-page'), ipc.invoke('author-core:wake-prefs-get'),
        ])
        if (live) { setData({ appointments, settings }); setError(current => current === 'failedLoad' ? undefined : current) }
      } catch { if (live) setError('failedLoad') }
      finally { if (live) timer = setTimeout(() => { void load() }, 5000) }
    }
    void load()
    return () => { live = false; clearTimeout(timer) }
  }, [refresh])

  function clearEdit() { setEdit(undefined); setTitle(''); setWhen('') }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const instant = Date.parse(when)
    if (!Number.isFinite(instant) || instant <= Date.now() || instant > Date.now() + 366 * 86_400_000) {
      setError('invalidDate')
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      await ipc.invoke('author-core:appointment-save', { id: edit?.id, revision: edit?.revision, title, at: instant })
      clearEdit()
      setRefresh(value => value + 1)
    } catch { setError('failedSave') }
    finally { setBusy(false) }
  }
  async function cancel(appointment: AuthorAppointment) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await ipc.invoke('author-core:appointment-cancel', { id: appointment.id, revision: appointment.revision })
      if (edit?.id === appointment.id) clearEdit()
      setRefresh(value => value + 1)
    } catch { setError('failedSave') }
    finally { setBusy(false) }
  }
  return <section className="author-life">
    <div className="author-life-heading"><h2>{text('appointments')}</h2>
      <Button type="button" variant="outline" size="sm" onClick={openSettings}>{text('openSettings')}</Button>
    </div>
    {data && (!data.settings.automaticEnabled || !data.settings.settings.appointmentsEnabled) && <p className="author-life-meta">{text('paused')}</p>}
    {error && <p className="author-life-error" role="alert">{text(error)}</p>}
    {!data && !error && <p role="status">{text('pending')}</p>}
    <form className="author-life-card author-life-settings" onSubmit={event => { void save(event) }}>
      <label className="author-control-field">{text('appointText')}<input required maxLength={160} value={title} disabled={busy}
        onChange={event => setTitle(event.currentTarget.value)} /></label>
      <label className="author-control-field">{text('appointAt')}<input type="datetime-local" required value={when} disabled={busy}
        onChange={event => setWhen(event.currentTarget.value)} /></label>
      <div className="author-control-actions"><Button type="submit" size="sm" disabled={busy || !title.trim() || !when}>{text(edit ? 'edit' : 'create')}</Button>
        {edit && <Button type="button" size="sm" variant="ghost" onClick={clearEdit}>{text('discard')}</Button>}
      </div>
    </form>
    {data && <ul className="author-life-list">
      {!data.appointments.length && <li className="author-life-meta">{text('noAppointments')}</li>}
      {data.appointments.map(appointment => <li className="author-life-card" key={appointment.id}>
        <strong>{appointment.title}</strong>
        <p className="author-life-meta"><time>{at(appointment.at)}</time> · {text(appointment.status)} {reason(appointment.code)}</p>
        <div className="author-control-actions">
          {appointment.status !== 'running' && <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={() => { setEdit(appointment); setTitle(appointment.title); setWhen(localInputTime(Math.max(Date.now() + 5 * 60_000, appointment.at))) }}>{text('edit')}</Button>}
          {['planned', 'waiting', 'running'].includes(appointment.status) && <Button type="button" size="sm" variant="ghost" disabled={busy}
            onClick={() => { void cancel(appointment) }}>{text('cancel')}</Button>}
          {appointment.activityId && <Button type="button" size="sm" variant="ghost"
            onClick={() => openActivity(appointment.activityId!)}>{text('live')}</Button>}
        </div>
      </li>)}
    </ul>}
  </section>
}
