import { useState, useSyncExternalStore } from 'react'
import { FilePlus2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useProjectStore } from '../../../stores/project-store'
import { acceptChapterExpansion, chapterExpansionStatus, discardChapterExpansion, getChapterExpansionProposal, subscribeChapterExpansions } from '../../../services/agent/chapter-expansion'
import { Button } from '../../ui/Button'

interface Props {
  proposalId: string
  name: string
}

export default function ChapterExpansionCard({ proposalId, name }: Props) {
  const { t } = useTranslation('panels')
  const projectPath = useProjectStore(state => state.currentProject?.path)
  const state = useSyncExternalStore(subscribeChapterExpansions, () => chapterExpansionStatus(proposalId))
  const [error, setError] = useState('')
  const pending = getChapterExpansionProposal(proposalId)
  const proposal = pending && pending.projectPath === projectPath ? pending : undefined

  const apply = async () => {
    setError('')
    try {
      await acceptChapterExpansion(proposalId)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  if (!proposal) {
    const status = state === 'applied' || state === 'discarded' ? state : 'expired'
    return <div className="text-xs text-[var(--color-text-muted)]" role="status">{t(`chapterExpansion.${status}`)}</div>
  }

  return (
    <details className="rounded-lg border border-[var(--color-border)] bg-[var(--color-panel)] px-3 py-2 text-xs" open>
      <summary className="cursor-pointer list-none">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          <FilePlus2 size={14} aria-hidden="true" />
          {name}
          <span className="font-normal text-[var(--color-text-muted)]">
            {t('chapterExpansion.change', { before: proposal.previousCount, after: proposal.wordCount })}
          </span>
        </span>
      </summary>
      <div className="mt-2 max-h-56 space-y-2 overflow-auto pr-1">
        {proposal.insertions.map((addition, index) => (
          <section key={index} className="rounded border border-[var(--color-border)] px-2 py-1.5">
            <p className="line-clamp-2 text-[var(--color-text-muted)]">{t('chapterExpansion.location', { anchor: addition.after.trim() })}</p>
            <p className="mt-1 whitespace-pre-wrap text-[var(--color-text)]">{addition.text}</p>
          </section>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" disabled={state === 'applying'} onClick={() => void apply()}>{t('chapterExpansion.apply')}</Button>
        <Button size="sm" variant="ghost" disabled={state === 'applying'} onClick={() => {
          discardChapterExpansion(proposalId)
        }}>{t('chapterExpansion.discard')}</Button>
      </div>
      {error && <p className="mt-2 text-red-500" role="alert">{error}</p>}
    </details>
  )
}
