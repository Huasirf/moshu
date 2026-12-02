import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import { authorEndpoint, DEFAULT_AUTHOR_ENDPOINT, readAuthorSnapshot, type AuthorCoreConfig } from '../../shared/author-core'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { NativeSelect } from '../ui/NativeSelect'

export default function AuthorCoreSettings({ value, onChange }: {
  value?: AuthorCoreConfig
  onChange: (next: AuthorCoreConfig) => void
}) {
  const { t } = useTranslation('editors')
  const { t: writing } = useTranslation('sidebar')
  const id = useId()
  const [mode, setMode] = useState(value?.runtime === 'internal' ? 'internal' : value?.mode ?? 'standard')
  const [address, setAddress] = useState(value?.endpoint || DEFAULT_AUTHOR_ENDPOINT)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [growth, setGrowth] = useState<'follow' | 'fixed'>(value?.growth ?? 'fixed')
  const [snapshotState, setSnapshotState] = useState<'unknown' | 'checking' | 'available' | 'stale'>('unknown')
  const requestId = useRef(0)
  const snapshot = value?.mode === 'persona' ? value.snapshot : undefined
  useEffect(() => () => { requestId.current++ }, [])
  useEffect(() => {
    if (value?.runtime !== 'internal' || !snapshot?.snapshotId) {
      setSnapshotState('unknown')
      return
    }
    let active = true
    setSnapshotState('checking')
    void ipc.invoke('author-core:snapshot-get', snapshot.snapshotId).then(published => {
      if (active) setSnapshotState(published ? 'available' : 'stale')
    }, () => {
      if (active) setSnapshotState('stale')
    })
    return () => { active = false }
  }, [snapshot?.snapshotId, value?.runtime])

  function invalidate() {
    requestId.current++
    setMessage('')
    setBusy(false)
  }
  async function connect() {
    let endpoint: string
    try {
      endpoint = authorEndpoint(address.trim())
    } catch {
      setMessage(t('authorCore.endpointInvalid'))
      return
    }
    const current = ++requestId.current
    setMessage('')
    setBusy(true)
    try {
      const inspected = await ipc.invoke('author-core:inspect', endpoint)
      if (requestId.current !== current) return
      const checked = readAuthorSnapshot(inspected)
      onChange({ mode: 'persona', endpoint, snapshot: checked })
      setAddress(endpoint)
      setMessage(t('authorCore.connected'))
    } catch (error) {
      if (requestId.current === current) setMessage(t('authorCore.connectFailed', { message: error instanceof Error ? error.message : String(error) }))
    } finally {
      if (requestId.current === current) setBusy(false)
    }
  }
  async function bindInternal() {
    const current = ++requestId.current
    setBusy(true)
    setMessage('')
    try {
      const published = await ipc.invoke('author-core:snapshot-get') ?? await ipc.invoke('author-core:snapshot-publish')
      if (requestId.current !== current) return
      if (!published) {
        setMessage(writing('writingWorkspace.snapshotUnavailable'))
        return
      }
      onChange({ mode: 'persona', runtime: 'internal', growth, endpoint: value?.endpoint || DEFAULT_AUTHOR_ENDPOINT, snapshot: readAuthorSnapshot(published) })
      setSnapshotState('available')
      setMessage(t('authorCore.connected'))
    } catch {
      if (requestId.current === current) setMessage(writing('writingWorkspace.snapshotUnavailable'))
    } finally {
      if (requestId.current === current) setBusy(false)
    }
  }
  return <section className="rounded-lg border border-[var(--color-border)] p-4 space-y-2">
    <label className="block text-sm font-semibold" htmlFor={id}>{t('authorCore.title')}</label>
    <NativeSelect id={id} value={mode} onChange={event => {
      const next = event.target.value as 'standard' | 'persona' | 'internal'
      invalidate()
      setMode(next)
      if (next === 'standard') onChange({ mode: next, endpoint: value?.endpoint || DEFAULT_AUTHOR_ENDPOINT })
    }}>
      <option value="standard">{t('authorCore.modeStandard')}</option>
      <option value="internal">{writing('writingWorkspace.internal')}</option>
      <option value="persona">{t('authorCore.modePersona')}</option>
    </NativeSelect>
    {mode === 'internal' && <>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void bindInternal()}>{writing('writingWorkspace.bindSnapshot')}</Button>
      {snapshot && value?.runtime === 'internal' && <p className="text-xs" title={snapshot.snapshotId}>
        {t('authorCore.currentAuthor')} · {snapshot.model} · {snapshot.snapshotId.slice(0, 12)}
      </p>}
      {value?.runtime === 'internal' && snapshotState === 'stale' && <p role="alert" className="text-xs text-[var(--color-danger)]">
        {writing('writingWorkspace.staleSnapshot')}
      </p>}
      {value?.runtime === 'internal' && snapshotState === 'checking' && <p role="status" className="text-xs text-[var(--color-text-muted)]">
        {writing('writingWorkspace.checkingSnapshot')}
      </p>}
      {value?.runtime === 'internal' && <label className="text-xs" htmlFor={id + '-growth'}>
        {writing('writingWorkspace.personaGrowthMode', { defaultValue: '成长同步' })}
        <NativeSelect id={id + '-growth'} value={growth} onChange={event => {
          const next = event.target.value as 'fixed' | 'follow'
          setGrowth(next)
          if (value.snapshot) onChange({ ...value, growth: next })
        }}>
          <option value="follow">{writing('writingWorkspace.followAuthorGrowth', { defaultValue: '跟随人格成长' })}</option>
          <option value="fixed">{writing('writingWorkspace.fixedAuthorGrowth', { defaultValue: '固定作者版本' })}</option>
        </NativeSelect>
      </label>}
      {message && <p role="status" className="text-xs">{message}</p>}
    </>}
    {mode === 'persona' && <>
      <label className="text-xs" htmlFor={id + '-address'}>{t('authorCore.endpointLabel')}</label>
      <div className="flex flex-wrap gap-2">
        <Input id={id + '-address'} className="flex-1 min-w-36" value={address} onChange={e => { invalidate(); setAddress(e.target.value) }} />
        <Button variant="outline" size="sm" disabled={busy} onClick={connect}>
          {t(busy ? 'authorCore.connecting' : snapshot ? 'authorCore.updateSnapshot' : 'authorCore.connect')}
        </Button>
      </div>
      {snapshot && <p className="text-xs break-all" title={snapshot.snapshotId}>
        {t('authorCore.currentAuthor')} · {snapshot.authorName} · {snapshot.model} · {snapshot.snapshotId.slice(0, 12)}
      </p>}
      {snapshot && value?.endpoint !== address && <p className="text-xs">{t('authorCore.addressChanged')}</p>}
      {message && <p role="status" className="text-xs">{message}</p>}
      <p className="text-xs text-[var(--color-text-muted)]">{t('authorCore.startTitle')} <code>node author-core/server.mjs</code></p>
      <p className="text-xs text-[var(--color-text-muted)]">{t('authorCore.step2')} {t('authorCore.step3')}</p>
    </>}
  </section>
}
