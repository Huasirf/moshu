import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { globalEventBus } from '../../shared/event-bus'
import { inspectorBookTextEditorId, inspectorBookTextLimit, type InspectorBookField } from '../../shared/inspector-book-text'
import { ipc } from '../../services/ipc-client'
import { registerWorkspaceFlusher } from '../../services/editor-autosave'
import MarkdownContent from '../ui/MarkdownContent'

export function InspectorBookTextEditor({ path, tabId, label, field, value }: {
  path: string; tabId: string; label: string; field: InspectorBookField; value: string
}) {
  const { t } = useTranslation(['panels', 'common'])
  const [draft, setDraft] = useState<{ expected: string; text: string } | null>(null)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const edited = useRef(draft)
  const saving = useRef<Promise<void> | undefined>(undefined)
  const edit = useCallback((value: typeof draft) => { edited.current = value; setDraft(value) }, [])
  const save = useCallback(async () => {
    if (saving.current) return saving.current
    const current = edited.current
    if (!current || current.expected === current.text) return
    setBusy(true)
    const task = ipc.invoke('db:inspector-book-text-save', { projectPath: path, field, ...current }).then(() => {
      edit(null)
      setNotice('')
      globalEventBus.emit('ARCH_FILE_UPDATED', { fileName: field })
    }, error => {
      setNotice(String(error).includes('BOOK_TEXT_REVISION_CONFLICT')
        ? t('references.editConflict', { defaultValue: '资料已更新。请先复制当前修改，再取消编辑并打开最新版本。' })
        : t('failed', { ns: 'common' }))
      throw error
    }).finally(() => { saving.current = undefined; setBusy(false) })
    saving.current = task
    return task
  }, [path, field, t, edit])
  useEffect(() => registerWorkspaceFlusher(inspectorBookTextEditorId(path, tabId, field), save), [path, tabId, field, save])

  return <section className="chapter-ref-section">
    <h3>{label}</h3>
    {draft ? <>
      <textarea aria-label={label} rows={8} value={draft.text} maxLength={Math.max(inspectorBookTextLimit, draft.expected.length)}
        className="inspector-book-text" disabled={busy} onChange={event => edit({ ...draft, text: event.currentTarget.value })} />
      <div className="book-inspector-actions">
        <button className="chapter-ref-action" type="button" disabled={busy || draft.expected === draft.text}
          onClick={() => { void save().catch(() => undefined) }}>{t('save', { ns: 'common' })}</button>
        <button className="chapter-ref-action" type="button" disabled={busy}
          onClick={() => { edit(null); setNotice('') }}>{t('cancel', { ns: 'common' })}</button>
      </div>
      {notice && <p role="alert">{notice}</p>}
    </> : <>
      {value && <MarkdownContent content={value} />}
      <button className="chapter-ref-action" type="button" aria-label={`${t('edit', { ns: 'common' })} · ${label}`}
        onClick={() => edit({ expected: value, text: value })}>{t('edit', { ns: 'common' })}</button>
    </>}
  </section>
}
