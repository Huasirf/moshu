import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PlatformPolicyEntry } from '../../shared/platform-policy'
import { ipc } from '../../services/ipc-client'
import { platformProsePolicy, platformReviewPolicy } from '../../services/prompts/writing-policy'
import { Button } from '../ui/Button'
import { confirm } from '../ui/Confirm'

export default function PlatformPolicySettings() {
  const { t } = useTranslation('editors')
  const { t: settings } = useTranslation('settings')
  const [entries, setEntries] = useState<PlatformPolicyEntry[]>([])
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  useEffect(() => {
    let open = true
    ipc.invoke('policy:list').then(list => {
      if (open) setEntries(Array.isArray(list) ? list : [])
    }).catch(cause => {
      if (open) setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { open = false }
  }, [])

  const remove = async (entry: PlatformPolicyEntry) => {
    setPending(true)
    setError('')
    try {
      if (!await confirm(t('platformPolicy.withdrawQuestion'), { confirmText: t('platformPolicy.withdraw') })) return
      await ipc.invoke('policy:remove', entry.id)
      setEntries(await ipc.invoke('policy:list'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="space-y-2 rounded-lg border border-[var(--color-border)] p-3 text-xs">
      <h3 className="font-semibold">{t('platformPolicy.settingsTitle')}</h3>
      <p className="text-[var(--color-text-muted)]">{t('platformPolicy.settingsDescription')}</p>
      {(['prose', 'review'] as const).map(kind => (
        <details key={kind} className="space-y-2 rounded border border-[var(--color-border)] px-2 py-1.5">
          <summary className="cursor-pointer font-medium">
            {settings(kind === 'prose' ? 'prompts.policyProseBase' : 'prompts.policyReviewBase')}
          </summary>
          <p className="whitespace-pre-wrap">{kind === 'prose' ? platformProsePolicy() : platformReviewPolicy()}</p>
          {entries.filter(entry => entry.kind === kind).map(entry => (
            <article key={entry.id} className="flex items-start justify-between gap-2 border-t border-[var(--color-border)] pt-2">
              <p className="whitespace-pre-wrap break-words">{entry.text}</p>
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => void remove(entry)}>{t('platformPolicy.withdraw')}</Button>
            </article>
          ))}
        </details>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
