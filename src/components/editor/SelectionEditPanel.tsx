import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { useAgentStore } from '../../stores/agent-store'
import { acceptSelectionEdit, closeSelectionEdit, configureSelectionEdit, generateSelectionEdit, useSelectionEdit, type EditOperation } from '../../services/selection-edit'
import { countDraftWords } from '../../services/text-integrity'
import { Button } from '../ui/Button'
import { NativeSelect } from '../ui/NativeSelect'

export default function SelectionEditPanel() {
  const { t } = useTranslation('editors')
  const task = useSelectionEdit(s => s.task)
  const model = useAgentStore(s => s.getActiveConversation()?.modelId)
  if (!task) return null
  const generating = task.phase === 'generating'
  const stale = task.phase === 'stale'
  return <section className="flex max-h-full min-h-0 flex-col gap-2 overflow-y-auto p-2 text-xs" aria-label={t('selectionEdit.title')}>
    <div className="flex items-center gap-2">
      <strong>{t('selectionEdit.title')}</strong>
      <span className="truncate text-[var(--color-text-muted)]">{task.original ? t('selectionEdit.count', { count: countDraftWords(task.original) }) : t('selectionEdit.cursor')}</span>
      <button className="ml-auto p-1" title={t('codeMirrorEditor.cancel')} aria-label={t('codeMirrorEditor.cancel')} onClick={() => closeSelectionEdit()}><X size={15}/></button>
    </div>
    {task.original && <details><summary className="cursor-pointer truncate text-[var(--color-text-muted)]">{task.original.slice(0, 65)}</summary>
      <p className="my-2 whitespace-pre-wrap">{task.original}</p></details>}
    {stale ? <p role="status">{t('codeMirrorEditor.staleSelection')}</p> : <>
      {task.sources.length > 0 && <NativeSelect aria-label={t('selectionEdit.source')} value={task.sourceIndex} disabled={generating}
        onChange={e => configureSelectionEdit({ sourceIndex: Number(e.target.value) })}>
        <option value={-1}>{t('selectionEdit.source')}</option>
        {task.sources.map((source, index) => <option key={index} value={index}>{source.label}</option>)}
      </NativeSelect>}
      {task.prose && task.original.trim() && <Button size="sm" variant="outline" className="self-start" disabled={generating}
        onClick={() => configureSelectionEdit({ operation: 'replace', instruction: t('selectionEdit.readabilityInstruction') })}>
        {t('selectionEdit.readability')}
      </Button>}
      <div className="flex items-center gap-2">
        <NativeSelect className="w-auto" aria-label={t('selectionEdit.position')} value={task.operation} disabled={generating || !task.original}
          onChange={e => configureSelectionEdit({ operation: e.target.value as EditOperation })}>
          <option value="replace">{t('selectionEdit.replace')}</option>
          <option value="before">{t('selectionEdit.before')}</option>
          <option value="after">{task.original ? t('selectionEdit.after') : t('selectionEdit.cursor')}</option>
        </NativeSelect>
        <input aria-label={t('selectionEdit.instruction')} placeholder={t('selectionEdit.instruction')}
          className="min-w-0 flex-1 rounded border border-[var(--color-border)] bg-transparent px-2 py-1.5" value={task.instruction}
          disabled={generating} onChange={e => configureSelectionEdit({ instruction: e.target.value })}
          onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void generateSelectionEdit(model ?? undefined) } }} />
        <Button size="sm" variant="outline" disabled={generating || !task.instruction.trim()} onClick={() => void generateSelectionEdit(model ?? undefined)}>{t('selectionEdit.preview')}</Button>
      </div>
      {generating && <p role="status">{t('codeMirrorEditor.generating')}</p>}
      {task.phase === 'error' && <p role="alert">{task.error}</p>}
      {task.phase === 'ready' && <div className="border-l-2 border-[var(--color-accent)] pl-2">
        <p className="whitespace-pre-wrap leading-relaxed">{task.result}</p>
        <Button className="mt-2" size="sm" onClick={acceptSelectionEdit}>{t('selectionEdit.accept', { count: countDraftWords(task.result) })}</Button>
      </div>}
    </>}
  </section>
}
