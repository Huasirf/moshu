import { useEffect, useState } from 'react'
import type { AuthorCycleLearningMigrationBatch, AuthorCycleLearningMigrationPreview, AuthorCycleState } from '../../shared/author-cycle'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { AllInvokeChannels } from '../../shared/ipc-channels'

export default function AuthorDataPanel() {
  const { i18n } = useTranslation()
  const zh = i18n.language.startsWith('zh')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [cycle, setCycle] = useState<AuthorCycleState | null>(null)
  const [confirmCycle, setConfirmCycle] = useState(false)
  const [previous, setPrevious] = useState<AllInvokeChannels['author-core:cycle-previous-inventory']['return']>(null)
  const [previousBusy, setPreviousBusy] = useState(false)
  const [migrationBusy, setMigrationBusy] = useState(false)
  const [migrationError, setMigrationError] = useState('')
  const [migrationNotice, setMigrationNotice] = useState('')
  const [migrationPreview, setMigrationPreview] = useState<AuthorCycleLearningMigrationPreview | null>(null)
  const [migrationBatches, setMigrationBatches] = useState<AuthorCycleLearningMigrationBatch[]>([])
  useEffect(() => { void ipc.invoke('author-core:cycle-status').then(setCycle, () => setFailed(true)) }, [])
  useEffect(() => {
    if (!cycle || cycle.id === 'legacy' || cycle.pending) return
    void ipc.invoke('author-core:learning-migration-batches').then(setMigrationBatches, () => setMigrationError('load'))
  }, [cycle])
  async function changeCycle() {
    if (!cycle) return
    setBusy(true)
    try {
      setCycle(cycle.pending ? await ipc.invoke('author-core:cycle-cancel') : await ipc.invoke('author-core:cycle-schedule', cycle.id))
      setConfirmCycle(false)
    } catch { setFailed(true) } finally { setBusy(false) }
  }

  async function showPrevious() {
    setPreviousBusy(true)
    try { setPrevious(await ipc.invoke('author-core:cycle-previous-inventory')) }
    catch { setFailed(true) }
    finally { setPreviousBusy(false) }
  }
  async function previewLearningMigration() {
    setMigrationBusy(true)
    setMigrationError('')
    setMigrationNotice('')
    setMigrationPreview(null)
    try {
      const result = await ipc.invoke('author-core:learning-migration-preview')
      if (result) setMigrationPreview(result)
    } catch { setMigrationError('preview') }
    finally { setMigrationBusy(false) }
  }

  async function commitLearningMigration() {
    if (!migrationPreview || migrationPreview.blocked) return
    setMigrationBusy(true)
    setMigrationError('')
    try {
      const result = await ipc.invoke('author-core:learning-migration-commit', migrationPreview.token)
      setMigrationNotice(result.alreadyCommitted ? 'already' : 'committed')
      setMigrationPreview(null)
    } catch { setMigrationError('commit') }
    try { setMigrationBatches(await ipc.invoke('author-core:learning-migration-batches')) }
    catch { setMigrationError(current => current || 'load') }
    finally { setMigrationBusy(false) }
  }

  async function rollbackLearningMigration(batchId: string) {
    setMigrationBusy(true)
    setMigrationError('')
    try {
      const result = await ipc.invoke('author-core:learning-migration-rollback', batchId)
      setMigrationNotice(result.alreadyRolledBack ? 'alreadyRolledBack' : 'rolledBack')
    } catch { setMigrationError('rollback') }
    try { setMigrationBatches(await ipc.invoke('author-core:learning-migration-batches')) }
    catch { setMigrationError(current => current || 'load') }
    finally { setMigrationBusy(false) }
  }

  const language = i18n.language.startsWith('zh') ? 0 : i18n.language.startsWith('ru') ? 2 : 1
  const text = (zhText: string, enText: string, ruText: string) => [zhText, enText, ruText][language]
  const migrationCountText = (counts: AuthorCycleLearningMigrationPreview['counts']) => text(
    `段 ${counts.units} · 阅历版本 ${counts.experienceVersions}（当前 ${counts.experiences} 条）· 学习判断 ${counts.learningDecisions} · 记忆候选 ${counts.memories} · 记忆历史 ${counts.memoryRevisions} · 计划 ${counts.plans}`,
    `Units ${counts.units} · experience versions ${counts.experienceVersions} (${counts.experiences} current) · learning decisions ${counts.learningDecisions} · memory candidates ${counts.memories} · memory history ${counts.memoryRevisions} · plans ${counts.plans}`,
    `Фрагменты ${counts.units} · версии опыта ${counts.experienceVersions} (текущих ${counts.experiences}) · решения ${counts.learningDecisions} · кандидаты в память ${counts.memories} · история памяти ${counts.memoryRevisions} · планы ${counts.plans}`,
  )
  const [backup, setBackup] = useState<AllInvokeChannels['author-core:backup-create']['return']>(null)
  const [preview, setPreview] = useState<AllInvokeChannels['author-core:backup-preview']['return']>(null)

  async function run(action: 'backup' | 'preview') {
    setBusy(true)
    setFailed(false)
    if (action === 'backup') setBackup(null)
    else setPreview(null)
    try {
      if (action === 'backup') setBackup(await ipc.invoke('author-core:backup-create'))
      else setPreview(await ipc.invoke('author-core:backup-preview'))
    } catch {
      setFailed(true)
    } finally { setBusy(false) }
  }

  return <section className="space-y-3 border-t border-[var(--color-border)] p-3 text-xs">
    {cycle && <section className="space-y-2">
      <h3 className="text-sm font-medium">{zh ? '人格培养周期' : 'Author learning cycle'}</h3>
      <p>{zh ? `本轮已登记 ${cycle.inventory.books.length} 本书、${cycle.inventory.experiences} 条阅读笔记、${cycle.inventory.memories} 条记忆、${cycle.inventory.conversations} 个对话、${cycle.inventory.messages} 条消息、${cycle.inventory.requests} 个申请和 ${cycle.inventory.snapshots} 个快照。` :
        `${cycle.inventory.books.length} books · ${cycle.inventory.experiences} reading notes · ${cycle.inventory.memories} memories · ${cycle.inventory.conversations} chats · ${cycle.inventory.messages} messages · ${cycle.inventory.requests} requests · ${cycle.inventory.snapshots} snapshots`}</p>
      <p className="text-[var(--color-text-secondary)]">{zh
        ? `日记 ${cycle.inventory.diaries} · 作品 ${cycle.inventory.works} · 便条 ${cycle.inventory.notes} · 约定 ${cycle.inventory.appointments} · 在线活动 ${cycle.inventory.onlineActivity} · 旧导入 ${cycle.inventory.archivedImports}`
        : `Diaries ${cycle.inventory.diaries} · Works ${cycle.inventory.works} · Notes ${cycle.inventory.notes} · Appointments ${cycle.inventory.appointments} · Online activity ${cycle.inventory.onlineActivity} · Archived imports ${cycle.inventory.archivedImports}`}</p>
      {cycle.previousInventory && <button type="button" className="author-small-button" disabled={previousBusy} onClick={() => void showPrevious()}>{zh ? '查看上一轮资料清单' : 'View previous cycle inventory'}</button>}
      {previous && <section className="author-control-card" aria-label={zh ? '上一轮资料清单' : 'Previous cycle inventory'}>
        <strong>{zh ? `上一轮 · ${new Date(previous.archivedAt).toLocaleString()}` : `Previous cycle · ${new Date(previous.archivedAt).toLocaleString()}`}</strong>
        <p>{zh ? `书籍 ${previous.inventory.books.length} · 阅读经验 ${previous.inventory.experiences} · 记忆 ${previous.inventory.memories} · 对话 ${previous.inventory.conversations} · 消息 ${previous.inventory.messages} · 申请 ${previous.inventory.requests} · 快照 ${previous.inventory.snapshots}` : `${previous.inventory.books.length} books · ${previous.inventory.experiences} reading experiences · ${previous.inventory.memories} memories · ${previous.inventory.conversations} conversations · ${previous.inventory.messages} messages · ${previous.inventory.requests} requests · ${previous.inventory.snapshots} snapshots`}</p>
        <p className="text-[var(--color-text-secondary)]">{zh
          ? `日记 ${previous.inventory.diaries} · 作品 ${previous.inventory.works} · 便条 ${previous.inventory.notes} · 约定 ${previous.inventory.appointments} · 在线活动 ${previous.inventory.onlineActivity} · 旧导入 ${previous.inventory.archivedImports}`
          : `Diaries ${previous.inventory.diaries} · Works ${previous.inventory.works} · Notes ${previous.inventory.notes} · Appointments ${previous.inventory.appointments} · Online activity ${previous.inventory.onlineActivity} · Archived imports ${previous.inventory.archivedImports}`}</p>
        {previous.books.length > 0 && <details><summary>{zh ? `书籍目录（${previous.books.length}）` : `Books (${previous.books.length})`}</summary><ul>{previous.books.map(book => <li key={`${book.title}:${book.startOrdinal}:${book.endOrdinal}`}>{book.title} · {book.startOrdinal}–{book.endOrdinal}</li>)}</ul></details>}
        {previous.memories.length > 0 && <details><summary>{zh ? `记忆元数据（${previous.memories.length}）` : `Memory metadata (${previous.memories.length})`}</summary><ul>{previous.memories.map(memory => <li key={memory.id}>{memory.title || memory.id} · {memory.kind} · v{memory.revision} · {memory.status}</li>)}</ul></details>}
        {previous.messages.length > 0 && <details><summary>{zh ? `消息元数据（${previous.messages.length}）` : `Message metadata (${previous.messages.length})`}</summary><ul>{previous.messages.map((message, index) => <li key={`${message.day}:${message.kind}:${index}`}>{message.day} · {message.kind} · {message.readAt === null ? (zh ? '未读' : 'unread') : (zh ? '已读' : 'read')}</li>)}</ul></details>}
      </section>}
      {(cycle.pending || confirmCycle) && <p role="status">{text(
        '下次启动时归档旧周期并启用空白作者库。书稿和模型配置保留；已绑定的旧人格版本在新周期不可用，每本书需显式重新绑定。',
        'Next launch archives this cycle and opens an empty author library. Manuscripts and model settings remain. Old persona snapshots will be unavailable, so each book must be explicitly rebound.',
        'При следующем запуске старый цикл будет архивирован и откроется пустая библиотека. Рукописи и настройки моделей сохранятся. Старые снимки автора будут недоступны, поэтому каждую книгу нужно перепривязать вручную.',
      )}</p>}
      <button type="button" disabled={busy} className="author-small-button" onClick={() => cycle.pending || confirmCycle ? void changeCycle() : setConfirmCycle(true)}>
        {cycle.pending ? (zh ? '取消待执行的新周期' : 'Cancel scheduled cycle') : confirmCycle ? (zh ? '确认下次启动切换' : 'Confirm next-launch switch') : (zh ? '开始新的培养周期' : 'Start a new cycle')}
      </button>
      {confirmCycle && <button type="button" className="author-small-button" onClick={() => setConfirmCycle(false)}>{zh ? '取消' : 'Cancel'}</button>}
    </section>}
    {cycle && cycle.id !== 'legacy' && <section className="author-control-card space-y-2" aria-label={text('隔离学习迁移', 'Isolated learning migration', 'Перенос изолированного обучения')}>
      <h3 className="text-sm font-medium">{text('迁入本轮 TXT 学习结果', 'Import this cycle’s TXT study', 'Импортировать TXT-обучение этого цикла')}</h3>
      <p className="text-[var(--color-text-secondary)]">{text(
        '盲评未达到写作提升门槛。导入后书源会标为试学，技法记忆会转为待审批候选，不会自动进入写作快照。',
        'The blind evaluation did not meet the writing-improvement threshold. The source will be imported for trial use, and technique memories will become review candidates. They will not enter writing snapshots automatically.',
        'Слепая оценка не достигла порога улучшения письма. Источник будет импортирован как учебный, а техники станут кандидатами на проверку и не попадут автоматически в снимок для письма.',
      )}</p>
      <p className="text-[var(--color-text-secondary)]">{text(
        '只迁移来源书本、阅读定位、阅历及修订、学习判断和候选记忆。不迁移对话、旧快照、账号、模型配置或密钥。',
        'Only the source book, reading locators, experiences and revisions, learning decisions, and candidate memories are transferred. Chats, old snapshots, accounts, model settings, and keys are excluded.',
        'Переносятся только книга-источник, позиции чтения, опыт с редакциями, решения об обучении и кандидаты памяти. Переписки, старые снимки, аккаунты, настройки моделей и ключи не переносятся.',
      )}</p>
      <button type="button" className="author-small-button" disabled={migrationBusy || cycle.pending}
        onClick={() => void previewLearningMigration()}>
        {text('选择隔离周期并预览', 'Choose isolated cycle and preview', 'Выбрать изолированный цикл и просмотреть')}
      </button>
      {migrationPreview && <div className="space-y-2" aria-label={text('迁移预览', 'Migration preview', 'Предварительный просмотр')}>
        <strong>{migrationPreview.source.title}</strong>
        <p>{text('学习源', 'Source cycle', 'Исходный цикл')} {migrationPreview.sourceCycle.slice(0, 8)} → {text('当前周期', 'active cycle', 'текущий цикл')} {migrationPreview.targetCycle.slice(0, 8)}</p>
        <p>{text('SHA-256', 'SHA-256', 'SHA-256')} <code>{migrationPreview.source.sha256.slice(0, 16)}</code></p>
        <p>{text('阅读范围', 'Reading range', 'Диапазон чтения')} {migrationPreview.source.startOrdinal}–{migrationPreview.source.endOrdinal} · {text('进度', 'next', 'далее')} {migrationPreview.source.nextOrdinal} · {migrationPreview.source.state}</p>
        <p>{migrationCountText(migrationPreview.counts)}</p>
        {migrationPreview.classifications.map((item, index) => <p key={`${item.kind}:${index}`}>
          {item.kind} · {item.count} · {item.status}{item.reason ? ` · ${item.reason}` : ''}
        </p>)}
        {migrationPreview.problems.map(problem => <p key={problem} className="text-[var(--color-danger)]" role="alert">{problem}</p>)}
        <button type="button" className="author-small-button" disabled={migrationBusy || migrationPreview.blocked || cycle.pending}
          onClick={() => void commitLearningMigration()}>
          {text('提交为试学与候选记忆', 'Import as trial study and candidate memories', 'Импортировать как учебный материал и кандидатов памяти')}
        </button>
      </div>}
      {migrationBatches.length > 0 && <div className="space-y-2">
        <h4 className="font-medium">{text('迁移批次', 'Migration batches', 'Пакеты переноса')}</h4>
        {migrationBatches.map(batch => <div key={batch.batchId} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border)] pt-2">
          <span>{batch.sourceTitle ?? batch.sourceDigest.slice(0, 12)} · {batch.status} · {new Date(batch.createdAt).toLocaleString()}</span>
          {batch.status === 'committed' && <button type="button" className="author-small-button" disabled={migrationBusy || cycle.pending}
            onClick={() => void rollbackLearningMigration(batch.batchId)}>{text('撤回此批次', 'Roll back batch', 'Откатить пакет')}</button>}
        </div>)}
      </div>}
      {migrationNotice && <p role="status">{{
        committed: text('迁移完成，记忆仍待人工审批。', 'Migration completed. Memories remain pending review.', 'Перенос завершён. Память ожидает проверки.'),
        already: text('该批次此前已提交。', 'This batch was already committed.', 'Этот пакет уже перенесён.'),
        rolledBack: text('迁移批次已撤回。', 'Migration batch rolled back.', 'Пакет переноса отменён.'),
        alreadyRolledBack: text('该批次此前已撤回。', 'This batch was already rolled back.', 'Этот пакет уже был отменён.'),
      }[migrationNotice as 'committed' | 'already' | 'rolledBack' | 'alreadyRolledBack']}</p>}
      {migrationError && <p role="alert" className="text-[var(--color-danger)]">{text(
        migrationError === 'preview' ? '无法读取或验证所选周期库。' : migrationError === 'commit' ? '迁移未提交。请重新预览并检查批次状态。' : migrationError === 'rollback' ? '批次暂时无法撤回。可能已被后续快照或改动使用。' : '无法读取迁移批次。',
        migrationError === 'preview' ? 'The selected cycle database could not be read or verified.' : migrationError === 'commit' ? 'Migration was not committed. Preview again and check batch status.' : migrationError === 'rollback' ? 'The batch cannot be rolled back. A later snapshot or edit may use it.' : 'Migration batches could not be loaded.',
        migrationError === 'preview' ? 'Не удалось прочитать или проверить выбранную базу цикла.' : migrationError === 'commit' ? 'Перенос не выполнен. Создайте предварительный просмотр ещё раз и проверьте пакет.' : migrationError === 'rollback' ? 'Пакет нельзя отменить. Возможно, он уже используется новым снимком или изменениями.' : 'Не удалось загрузить пакеты переноса.',
      )}</p>}
    </section>}
    <h3 className="text-sm font-medium">{zh ? '另存副本与恢复演练' : 'Export a copy and preview restore'}</h3>
    <p>{zh ? '备份含作者会话、记忆和研究记录。恢复预览会校验副本并重放当前删除记录。' : 'Backups contain author chats, memories and research. Preview validates a copy and replays current deletions.'}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="author-small-button" disabled={busy} onClick={() => void run('backup')}>{zh ? '另存 SQLite 副本' : 'Save SQLite copy'}</button>
      <button type="button" className="author-small-button" disabled={busy} onClick={() => void run('preview')}>{zh ? '选择备份并演练恢复' : 'Preview restore from backup'}</button>
    </div>
    {failed && <p role="alert">{zh ? '作者库操作失败。请检查目标路径或选择墨枢作者库的 SQLite 备份。' : 'Author library operation failed. Check the destination or select a MoShu author SQLite backup.'}</p>}
    {backup && <p role="status" className="break-all">{zh ? '备份已验证' : 'Backup verified'} · SHA-256 {backup.sha256}</p>}
    {preview && <div role="status" className="space-y-1">
      <p>{zh ? '隔离恢复演练通过。当前作者库保留原数据。旧格式库身份待核对。' : 'Isolated restore rehearsal passed. The current library is intact. The legacy library identity is unverified.'}</p>
      <p>{zh ? `重放删除 ${preview.replayedDeletions} 条 · 失效快照 ${preview.invalidatedSnapshots} 个 · 暂停计划 ${preview.pausedSchedules} 个 · 中断旧任务 ${preview.interruptedJobs} 个`
        : `Deletions ${preview.replayedDeletions} · Stale snapshots ${preview.invalidatedSnapshots} · Paused schedules ${preview.pausedSchedules} · Interrupted jobs ${preview.interruptedJobs}`}</p>
      <p className="break-all">SHA-256 {preview.sourceSha256}</p>
    </div>}
  </section>
}
