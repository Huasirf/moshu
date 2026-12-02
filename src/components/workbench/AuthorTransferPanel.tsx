import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import { transferLimits, type TransferSettings, type TransferState } from '../../shared/author-transfer'
import { Button } from '../ui/Button'
import AuthorDataPanel from './AuthorDataPanel'
import AuthorLegacyImportPanel from './AuthorLegacyImportPanel'

const copy = {
  localBackup: ['自动本地备份', 'Automatic local backups', 'Автоматические локальные копии'],
  activeTime: ['应用运行期间，按设定间隔备份作者库。', 'The app backs up your author library at the selected interval while it runs.', 'Во время работы приложение сохраняет копии с заданным интервалом.'],
  enabled: ['启用自动备份', 'Enable automatic backups', 'Включить автоматические копии'],
  interval: ['间隔（小时）', 'Interval in hours', 'Интервал в часах'],
  keep: ['保留份数', 'Backups to keep', 'Количество копий'],
  directory: ['本地备份目录', 'Local backup folder', 'Папка локальных копий'],
  lastBackup: ['上次完成', 'Last completed backup', 'Последняя завершённая копия'],
  lastError: ['上次备份失败', 'Last backup error', 'Ошибка последнего копирования'],
  noBackup: ['还没有自动备份', 'No automatic backups yet', 'Автоматических копий пока нет'],
  save: ['保存备份设置', 'Save backup settings', 'Сохранить настройки копирования'],
  run: ['立即本地备份', 'Back up locally now', 'Создать локальную копию'],
  saved: ['备份设置已保存。', 'Backup settings saved.', 'Настройки сохранены.'],
  backedUp: ['本地备份已完成。', 'Local backup complete.', 'Локальная копия готова.'],
  loading: ['正在读取备份状态…', 'Loading backup status…', 'Загрузка состояния копий…'],
  loadError: ['无法读取备份状态。', 'Could not load backup status.', 'Не удалось загрузить состояние копий.'],
  failed: ['操作失败。请检查密码、文件格式与目标目录后重试。', 'Check the passphrase, file format and destination before retrying.', 'Проверьте пароль, формат и папку назначения.'],
  retry: ['刷新状态', 'Refresh status', 'Обновить состояние'],
  encrypted: ['加密备份', 'Encrypted backup', 'Зашифрованная копия'],
  cloudHelp: ['可选云盘同步目录，只写入加密文件。请保管密码，墨枢不会保存。', 'Choose a cloud-synced folder if desired. The export contains an encrypted file. Keep the passphrase yourself.', 'Можно выбрать папку облачной синхронизации. Файл зашифрован. Сохраните пароль у себя.'],
  restoreHelp: ['恢复会校验备份并重放当前删除记录，生成隔离的 SQLite 副本。', 'Restore validates the backup, reapplies current deletions and creates a separate SQLite copy.', 'При восстановлении копия проверяется, удаления применяются снова и создаётся отдельный файл SQLite.'],
  passphrase: ['备份密码（至少 10 字符）', 'Passphrase (at least 10 characters)', 'Пароль (не менее 10 символов)'],
  export: ['导出加密备份', 'Export encrypted backup', 'Экспортировать зашифрованную копию'],
  import: ['解密为恢复副本', 'Decrypt to a restore copy', 'Расшифровать в отдельную копию'],
  exported: ['已写入加密备份。', 'Encrypted backup exported.', 'Зашифрованная копия экспортирована.'],
  imported: ['已生成隔离恢复副本。', 'The isolated restore copy is ready.', 'Отдельная копия готова.'],
  restore: ['恢复当前作者库', 'Restore the current author library', 'Восстановить текущую библиотеку'],
  restoreNextStart: ['下次启动时切换到所选副本，当前作者库会先保存到本机。', 'The selected copy takes effect on next launch. The current library is saved locally first.', 'Выбранная копия применяется при следующем запуске. Текущая библиотека сначала сохраняется локально.'],
  scheduleRestore: ['选择副本并安排恢复', 'Select a copy and schedule restore', 'Выбрать копию и запланировать восстановление'],
  restoreScheduled: ['已安排下次启动恢复。', 'Restore is scheduled for next launch.', 'Восстановление запланировано на следующий запуск.'],
  cancelRestore: ['取消恢复安排', 'Cancel scheduled restore', 'Отменить восстановление'],
  restoreCancelled: ['恢复安排已取消。', 'Scheduled restore cancelled.', 'Запланированное восстановление отменено.'],
} as const

export default function AuthorTransferPanel() {
  const { i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const text = (key: keyof typeof copy) => copy[key][language]
  const [state, setState] = useState<TransferState>()
  const [draft, setDraft] = useState<TransferSettings>()
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [notice, setNotice] = useState<'loadError' | 'saved' | 'backedUp' | 'failed' | 'exported' | 'imported' |
    'restoreScheduled' | 'restoreCancelled'>()

  useEffect(() => {
    let live = true
    void ipc.invoke('author-core:transfer-state').then(next => {
      if (!live) return
      setState(next)
      setNotice(value => value === 'loadError' ? undefined : value)
    }, () => { if (live) setNotice('loadError') })
    return () => { live = false }
  }, [refresh])

  const settings = draft ?? state
  const validPassphrase = secret.length >= transferLimits.passphrase[0] && secret.length <= transferLimits.passphrase[1]
  const setField = (change: Partial<TransferSettings>) => {
    if (settings) setDraft({ enabled: settings.enabled, intervalHours: settings.intervalHours, keep: settings.keep, ...change })
  }
  async function run(operation: 'save' | 'backup' | 'export' | 'import' | 'restore' | 'cancelRestore') {
    if (busy || operation === 'save' && !draft || (operation === 'export' || operation === 'import') && !validPassphrase) return
    setBusy(true)
    setNotice(undefined)
    try {
      if (operation === 'save' && draft) {
        setState(await ipc.invoke('author-core:transfer-configure', draft))
        setDraft(undefined)
        setNotice('saved')
      } else if (operation === 'backup') {
        const next = await ipc.invoke('author-core:transfer-backup-now')
        setState(next)
        setNotice(next.lastError ? 'failed' : 'backedUp')
      } else if (operation === 'export' || operation === 'import') {
        const success = await ipc.invoke(operation === 'export' ? 'author-core:transfer-encrypt' : 'author-core:transfer-decrypt', secret)
        if (success) setNotice(operation === 'export' ? 'exported' : 'imported')
      } else if (operation === 'restore') {
        if (await ipc.invoke('author-core:restore-schedule')) setNotice('restoreScheduled')
        setRefresh(value => value + 1)
      } else if (operation === 'cancelRestore') {
        await ipc.invoke('author-core:restore-cancel')
        setNotice('restoreCancelled')
        setRefresh(value => value + 1)
      }
    } catch { setNotice('failed') }
    finally {
      if (operation === 'export' || operation === 'import') setSecret('')
      setBusy(false)
    }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    void run('save')
  }

  return <div className="author-transfer">
    <section className="author-control-card">
      <h3>{text('localBackup')}</h3>
      <p className="author-life-meta">{text('activeTime')}</p>
      {!state && notice !== 'loadError' && <p role="status">{text('loading')}</p>}
      {state && settings && <>
        <dl className="author-runtime-description">
          <dt>{text('directory')}</dt><dd className="break-all"><code>{state.directory}</code></dd>
          <dt>{text('lastBackup')}</dt><dd>{state.lastAt === null ? text('noBackup') :
            <time dateTime={new Date(state.lastAt).toISOString()}>{new Intl.DateTimeFormat(locale, {
              dateStyle: 'medium', timeStyle: 'short',
            }).format(state.lastAt)}</time>}</dd>
        </dl>
        {state.lastError && <p className="author-error" role="status">{text('lastError')} · {state.lastError}</p>}
        <form className="author-life-settings" onSubmit={save}>
          <label className="author-control-checkbox">
            <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={event => setField({ enabled: event.currentTarget.checked })} />
            {text('enabled')}
          </label>
          <div className="author-growth-fields">
            <label className="author-control-field">{text('interval')}<input type="number" min={transferLimits.intervalHours[0]} max={transferLimits.intervalHours[1]} required
              disabled={busy} value={settings.intervalHours} onChange={event => setField({ intervalHours: event.currentTarget.valueAsNumber || 0 })} /></label>
            <label className="author-control-field">{text('keep')}<input type="number" min={transferLimits.keep[0]} max={transferLimits.keep[1]} required
              disabled={busy} value={settings.keep} onChange={event => setField({ keep: event.currentTarget.valueAsNumber || 0 })} /></label>
          </div>
          <div className="author-control-actions">
            <Button type="submit" disabled={!draft || busy} size="sm">{text('save')}</Button>
            <Button type="button" disabled={busy} variant="outline" size="sm" onClick={() => { void run('backup') }}>{text('run')}</Button>
          </div>
        </form>
      </>}
      <Button type="button" disabled={busy} variant="ghost" size="sm" onClick={() => setRefresh(value => value + 1)}>{text('retry')}</Button>
    </section>
    <section className="author-control-card">
      <h3>{text('encrypted')}</h3>
      <p className="author-life-meta">{text('cloudHelp')}</p>
      <p className="author-life-meta">{text('restoreHelp')}</p>
      <label className="author-control-field">{text('passphrase')}<input type="password" autoComplete="off" maxLength={transferLimits.passphrase[1]}
        disabled={busy} value={secret} onChange={event => setSecret(event.currentTarget.value)} /></label>
      <div className="author-control-actions">
        <Button type="button" size="sm" disabled={busy || !validPassphrase} onClick={() => { void run('export') }}>{text('export')}</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy || !validPassphrase} onClick={() => { void run('import') }}>{text('import')}</Button>
      </div>
    </section>
    <AuthorDataPanel />
    <section className="author-control-card">
      <h3>{text('restore')}</h3>
      <p className="author-life-meta">{text('restoreNextStart')}</p>
      {state?.restorePending && <p role="status">{text('restoreScheduled')}</p>}
      {state?.restoreMessage && <p role="status">{state.restoreMessage}</p>}
      <div className="author-control-actions">
        <Button type="button" variant="outline" size="sm" disabled={busy || !state || state.restorePending}
          onClick={() => { void run('restore') }}>{text('scheduleRestore')}</Button>
        {state?.restorePending && <Button type="button" variant="ghost" size="sm" disabled={busy}
          onClick={() => { void run('cancelRestore') }}>{text('cancelRestore')}</Button>}
      </div>
    </section>
    {notice && <p role={notice === 'failed' || notice === 'loadError' ? 'alert' : 'status'}>{text(notice)}</p>}
    <AuthorLegacyImportPanel />
  </div>
}
