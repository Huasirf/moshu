import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { PlatformPolicyKind, PlatformPolicyProposal } from '../../shared/platform-policy'
import { Button } from '../ui/Button'
import { Textarea } from '../ui/Textarea'

interface Props {
  kind: PlatformPolicyKind
  text: string
  projectPath: string
}

export default function PlatformPolicyPromotion({ kind, text, projectPath }: Props) {
  const { t } = useTranslation('editors')
  const [draft, setDraft] = useState<string | null>(null)
  const [prepared, setPrepared] = useState<PlatformPolicyProposal | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [published, setPublished] = useState(false)
  const cancel = () => {
    if (prepared) void ipc.invoke('policy:cancel', prepared.id).catch(() => {})
    setPrepared(null)
    setDraft(null)
    setError('')
  }
  const preview = async (value: string) => {
    setDraft(value)
    setBusy(true)
    setError('')
    try {
      const result = await ipc.invoke('policy:prepare', { projectPath, kind, text: value })
      setDraft(result.text)
      setPrepared(result)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  const publish = async () => {
    if (!prepared || busy) return
    setBusy(true)
    setError('')
    try {
      await ipc.invoke('policy:publish', prepared.id)
      setPrepared(null)
      setDraft(null)
      setPublished(true)
    } catch (cause) {
      setPrepared(null)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  if (draft === null) return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={!text.trim()} onClick={() => {
        setPublished(false)
        void preview(text)
      }}>{t('platformPolicy.promote')}</Button>
      {published && <span role="status" className="text-xs">{t('platformPolicy.published')}</span>}
    </div>
  )

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-[var(--color-border)] p-3 text-xs">
      <p>{t(kind === 'prose' ? 'platformPolicy.scopeProse' : 'platformPolicy.scopeReview')}</p>
      <Textarea
        rows={3}
        aria-label={t('platformPolicy.text')}
        disabled={busy}
        value={draft}
        onChange={event => {
          if (prepared) void ipc.invoke('policy:cancel', prepared.id).catch(() => {})
          setPrepared(null)
          setDraft(event.target.value)
        }}
      />
      {!!prepared?.existing.length && (
        <details className="rounded px-2 py-1 bg-[var(--color-hover)]">
          <summary>{t('platformPolicy.current')}</summary>
          <ul className="max-h-36 overflow-auto whitespace-pre-wrap">
            {prepared.existing.map(entry => <li key={entry.id} className="mt-1">• {entry.text}</li>)}
          </ul>
        </details>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {prepared
          ? <Button size="sm" disabled={busy} onClick={() => void publish()}>{t('platformPolicy.publish')}</Button>
          : <Button size="sm" disabled={busy || !draft.trim()} onClick={() => void preview(draft)}>{t('platformPolicy.preview')}</Button>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>{t('platformPolicy.cancel')}</Button>
      </div>
      {error && <p role="alert" className="text-red-500">{error}</p>}
    </div>
  )
}
