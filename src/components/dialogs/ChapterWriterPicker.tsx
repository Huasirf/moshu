import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import type { AuthorCoreConfig } from '../../shared/author-core'
import { EXPERIENCE_CAPABILITY } from '../../shared/author-experience'
import { NativeSelect } from '../ui/NativeSelect'

interface Props {
  bookAuthor?: AuthorCoreConfig
  mode: AuthorCoreConfig['mode']
  onChange: (mode: AuthorCoreConfig['mode']) => void
  useExperience?: boolean
  onExperienceChange?: (enabled: boolean) => void
}

export default function ChapterWriterPicker({ bookAuthor, mode, onChange, useExperience, onExperienceChange }: Props) {
  const { t } = useTranslation(['dialogs', 'editors'])
  const id = useId()
  const snapshot = bookAuthor?.mode === 'persona' ? bookAuthor.snapshot : undefined
  return <div className="rounded-md border border-[var(--color-border)] px-3 py-2 grid gap-1.5">
    <div className="flex items-center justify-between gap-2">
      <label className="text-xs font-medium" htmlFor={id}>{t('chapterCreation.writer')}</label>
      <NativeSelect id={id} value={mode} onChange={e => onChange(e.target.value === 'persona' ? 'persona' : 'standard')}
        aria-describedby={id + '-note'} className="w-auto h-8 text-xs">
        <option value="standard">{t('authorCore.modeStandard', { ns: 'editors' })}</option>
        <option value="persona" disabled={!snapshot}>{t('authorCore.modePersona', { ns: 'editors' })}</option>
      </NativeSelect>
    </div>
    <p id={id + '-note'} className="text-xs text-[var(--color-text-muted)]">
      {!snapshot ? t('chapterCreation.bindWriter') : mode === 'persona'
        ? `${snapshot.authorName} · ${snapshot.model} · ${snapshot.snapshotId.slice(0, 12)}`
        : t('chapterCreation.writerThisRun')}
    </p>
    {mode === 'persona' && bookAuthor?.runtime === 'internal' && snapshot?.capabilities.includes(EXPERIENCE_CAPABILITY) &&
      onExperienceChange && <label className="mt-1 flex items-center gap-2 text-xs">
        <input type="checkbox" checked={useExperience !== false} onChange={event => onExperienceChange(event.target.checked)} />
        {t('chapterCreation.useExperience', { defaultValue: '允许人格作者参考已发布的阅历' })}
      </label>}
  </div>
}
