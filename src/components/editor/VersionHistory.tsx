import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, FileText, History, LoaderCircle, Plus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useEditorStore } from '../../stores/editor-store'
import { useProjectStore } from '../../stores/project-store'
import { globalEventBus } from '../../shared/event-bus'
import type { ExperienceReceipt, ExperienceVersion } from '../../shared/author-experience'
import {
  createVersionFromContent, getChapterVersions, getCurrentVersion, getVersionChapterPreview,
  getVersionContent, noChapterContentMessage, type VersionRecord,
} from '../../services/version-service'
import { resolveDraftTab } from '../panels/sidebar/SidebarShared'
import { Button } from '../ui/Button'
import { toast } from '../ui/Toast'
import './version-history.css'

type ChapterPreview = Awaited<ReturnType<typeof getVersionChapterPreview>>

function isOpenBook(path: string) {
  const { currentProject, loading } = useProjectStore.getState()
  return !loading && currentProject?.path === path
}

function versionTime(createdAt: string) {
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(createdAt)
    ? createdAt.replace(' ', 'T') + 'Z'
    : createdAt
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

type Action = 'open' | 'compare' | 'create'

const experienceLabels = {
  summary: ['写作资料取用记录', 'Writing source receipt', 'Запись об источниках для текста'],
  missing: ['此版本未记录分次写作请求。', 'This version has no per-request writing receipt.', 'Для этой версии нет записи по отдельным запросам.'],
  ready: ['构思已生成', 'Plan prepared', 'План подготовлен'],
  empty: ['没有匹配的阅历', 'No matching experiences', 'Подходящий опыт не найден'],
  disabled: ['本次关闭阅历', 'Recall disabled for this run', 'Поиск по опыту отключён'],
  shown: ['构思时收到', 'Sent to planner', 'Передано для планирования'],
  adopted: ['构思中采用', 'Adopted in plan', 'Включено в план'],
  delivered: ['随构思送入的阅历', 'Experiences sent through the plan', 'Опыт, переданный через план'],
  calls: ['正文调用记录', 'Prose calls', 'Запросы на написание'],
  prose: ['正文生成', 'Drafting', 'Написание черновика'],
  continuation: ['续写', 'Continuation', 'Продолжение'],
  compression: ['压缩', 'Condensing', 'Сокращение'],
  scenes: ['场景', 'Scenes', 'Сцены'],
  materials: ['送入的本书素材', 'Book materials sent', 'Переданные материалы книги'],
  references: ['送入的外部参考', 'External references sent', 'Переданные внешние источники'],
  plannerGuidance: ['构思时收到的用户教导', 'User guidance sent to planner', 'Указания пользователя для планирования'],
  proseGuidance: ['正文请求收到的用户教导', 'User guidance sent to prose call', 'Указания пользователя для написания'],
  unrecorded: ['此请求未记录', 'Unrecorded for this request', 'Для этого запроса не записано'],
  checkDraft: ['可对照正文核对实际采用的动作和细节。', 'Open the draft to verify which actions and details appear in the text.', 'Откройте черновик, чтобы проверить, какие действия и детали вошли в текст.'],
  run: ['任务 ID', 'Run ID', 'ID задачи'],
  outline: ['章纲摘要指纹', 'Outline fingerprint', 'Хеш плана главы'],
} as const

function ExperienceReceiptDetails({ receipt }: { receipt?: ExperienceReceipt }) {
  const { t, i18n } = useTranslation('editors')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label = (key: keyof typeof experienceLabels) => t(`versionHistory.experience.${key}`, { defaultValue: experienceLabels[key][language] })
  if (!receipt) return <p>{label('missing')}</p>

  const delivered = new Set(receipt.prose.flatMap(call => call.viaChoice))
  const versionList = (entries: ExperienceVersion[]) => entries.map(item => `${item.id} v${item.revision}`).join(' · ')
  return <details className="version-history-writer">
    <summary>{label('summary')} · {label(receipt.status)}</summary>
    <dl className="grid gap-1">
      <div><dt>{label('shown')}</dt><dd>{receipt.presented.length}
        {receipt.presented.length > 0 && <> · <code>{versionList(receipt.presented)}</code></>}</dd></div>
      <div><dt>{label('adopted')}</dt><dd>{receipt.adopted.length}
        {receipt.adopted.length > 0 && <> · <code>{versionList(receipt.adopted)}</code></>}</dd></div>
      <div><dt>{label('delivered')}</dt><dd>{delivered.size}</dd></div>
      <div><dt>{label('plannerGuidance')}</dt><dd>{receipt.guidance?.length ?? label('unrecorded')}
        {!!receipt.guidance?.length && <> · <code>{versionList(receipt.guidance)}</code></>}</dd></div>
    </dl>
    {receipt.prose.length > 0 && <details className="version-history-writer">
      <summary>{label('calls')} · {receipt.prose.length}</summary>
      <ol className="version-history-writer-calls">
        {receipt.prose.map((call, index) => <li key={`${receipt.runId}:${call.stage}:${index}`}>
          <p className="version-history-call-heading">{label(call.stage)}</p>
          <dl className="version-history-call-evidence">
            {call.sceneIds.length > 0 && <div>
              <dt>{label('scenes')}</dt>
              <dd><code>{call.sceneIds.join(' · ')}</code></dd>
            </div>}
            <div>
              <dt>{label('materials')}</dt>
              <dd>{call.materials?.length ?? label('unrecorded')}</dd>
              {!!call.materials?.length && <dd><ul className="version-history-evidence-list">
                {call.materials.map(material => <li key={`${material.type}:${material.id}`}>
                  <span>{material.label}</span>
                  <small>{t(`assets.types.${material.type}`, { ns: 'panels', defaultValue: material.type })}</small>
                  <code>{material.id}</code>
                </li>)}
              </ul></dd>}
            </div>
            <div>
              <dt>{label('references')}</dt>
              <dd>{call.referenceIds?.length ?? label('unrecorded')}</dd>
              {!!call.referenceIds?.length && <dd><code>{call.referenceIds.join(' · ')}</code></dd>}
            </div>
            <div>
              <dt>{label('proseGuidance')}</dt>
              <dd>{call.guidance?.length ?? label('unrecorded')}</dd>
              {!!call.guidance?.length && <dd><code>{versionList(call.guidance)}</code></dd>}
            </div>
            <div>
              <dt>{label('delivered')}</dt>
              <dd>{call.viaChoice.length}</dd>
              {call.viaChoice.length > 0 && <dd><code>{call.viaChoice.join(' · ')}</code></dd>}
            </div>
          </dl>
        </li>)}
      </ol>
      <p>{label('checkDraft')}</p>
    </details>}
    <p>{label('run')} <code>{receipt.runId}</code></p>
    <p>{label('outline')} <code>{receipt.outlineDigest}</code></p>
  </details>
}

function ChapterVersions({ path, chapter, label, refresh }: { path: string; chapter: number; label: string; refresh: number }) {
  const { t, i18n } = useTranslation('editors')
  const [versions, setVersions] = useState<VersionRecord[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const visibleList = useRef<HTMLUListElement>(null)
  const current = versions ? getCurrentVersion(versions) : undefined

  useEffect(() => {
    let active = true
    void getChapterVersions(chapter).then(rows => {
      if (!active || !isOpenBook(path)) return
      setVersions(rows)
      setLoadFailed(false)
    }).catch(() => {
      if (active && isOpenBook(path)) setLoadFailed(true)
    })
    return () => { active = false }
  }, [path, chapter, refresh, retry])

  async function run(action: Action, row: VersionRecord) {
    if (!isOpenBook(path) || busy) return
    const tab = useEditorStore.getState().activeTabId
    const canShowResult = () => !!visibleList.current && isOpenBook(path) && useEditorStore.getState().activeTabId === tab
    setBusy(true)
    try {
      const content = await getVersionContent(row.id, path, chapter)
      if (!canShowResult()) return
      if (content === null) throw new Error('VERSION_NOT_FOUND')
      const versionLabel = 'v' + row.version
      if (action === 'open') {
        const editor = useEditorStore.getState()
        const target = resolveDraftTab(row.id, row.status === 'finalized')
        if (target.existingTabId) editor.setActiveTab(target.existingTabId)
        else editor.openFile({
          id: target.filePath, filePath: target.filePath, type: 'chapter', chapterNumber: chapter,
          name: label + ' · ' + versionLabel, content,
        })
      } else if (action === 'compare') {
        const base = getCurrentVersion(await getChapterVersions(chapter))
        if (!canShowResult()) return
        const currentContent = base ? await getVersionContent(base.id, path, chapter) : null
        if (!canShowResult()) return
        if (!content || !currentContent) {
          toast.info(noChapterContentMessage())
          return
        }
        if (base?.id === row.id) return
        useEditorStore.getState().openFile({
          id: 'diff-version-' + row.id,
          name: versionLabel + ' ' + t('versionHistory.vsCurrent'),
          type: 'diff',
          originalContent: content,
          content: currentContent,
          filePath: 'moshu://draft/ch' + chapter,
          chapterNumber: chapter,
        })
      } else {
        const result = await createVersionFromContent(chapter, content, path)
        if (!isOpenBook(path)) return
        if (!result.success) throw new Error(result.error)
        globalEventBus.emit('REFRESH_RESOURCE', { resources: ['drafts'] })
        if (canShowResult()) toast.success(t('versionHistory.draftCreated', { version: result.version }))
      }
    } catch {
      if (canShowResult()) toast.error(t('versionHistory.actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  if (loadFailed) return <div className="version-history-notice" role="alert">
    <span>{t('versionHistory.loadFailed')}</span>
    <Button variant="outline" size="sm" onClick={() => { setLoadFailed(false); setRetry(n => n + 1) }}>
      {t('retry', { ns: 'common' })}
    </Button>
  </div>
  if (!versions) return <p className="version-history-notice" role="status">
    <LoaderCircle className="animate-spin" size={15} aria-hidden="true" />{t('versionHistory.loading')}
  </p>
  if (versions.length === 0) return <p className="version-history-notice">{t('versionHistory.noVersions')}</p>

  const formatter = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })
  return <ul ref={visibleList} className="version-history-list" aria-label={label} aria-busy={busy}>
    {versions.map(row => {
      const date = versionTime(row.created_at)
      const isCurrent = current?.id === row.id
      return <li className="version-history-row" key={row.id}>
        <div className="version-history-row-main">
          <strong>v{row.version}</strong>
          <span className="version-history-status" data-status={row.status}>
            {t('draftStatus.' + row.status, { ns: 'panels', defaultValue: t('versionHistory.draft') })}
          </span>
          {isCurrent && <span className="version-history-current">{t('versionHistory.current')}</span>}
          <div className="version-history-meta">
            <span>{row.word_count} {t('versionHistory.chars')}</span>
            {row.source === 'write' && <span>{t('versionHistory.writeSource')}</span>}
            {row.source === 'rewrite' && <span>{t('versionHistory.rewriteSource')}</span>}
            {date && <time dateTime={date.toISOString()}>{formatter.format(date)}</time>}
          </div>
          {row.writer && <details className="version-history-writer">
            <summary>{t('versionHistory.writerReceipt')}</summary>
            <p>{row.writer?.mode === 'persona'
              ? row.writer.authorName || t('writingWorkspace.internal', { ns: 'sidebar' })
              : t('writingWorkspace.standard', { ns: 'sidebar' })}
              {row.writer?.model && ` · ${row.writer.model}`}</p>
            {row.writer.snapshotId && <p>{t('versionHistory.writerSnapshot')} <code>{row.writer.snapshotId}</code></p>}
            {row.writer.executionId && <p>{t('versionHistory.writerTask', { defaultValue: '写作任务' })} <code>{row.writer.executionId.slice(0, 8)}</code></p>}
            {!!row.writer.referenceIds?.length && <p>{t('versionHistory.writerReferences')} <code>{row.writer.referenceIds.join(' · ')}</code></p>}
            {!!row.writer.bookMemoryVersions?.length && <p>{t('versionHistory.writerMemories')} <code>
              {row.writer.bookMemoryVersions.map(item => `${item.id} v${item.revision}`).join(' · ')}
            </code></p>}
            {row.writer.mode === 'persona' && <ExperienceReceiptDetails receipt={row.writer.experienceRun} />}
          </details>}
        </div>
        <div className="version-history-actions">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run('open', row)}>
            <FileText size={14} aria-hidden="true" />{t('versionHistory.open')}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy || !current || isCurrent} onClick={() => void run('compare', row)}
            title={t('versionHistory.compareTooltip')}>
            <ArrowLeftRight size={14} aria-hidden="true" />{t('versionHistory.compare')}
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void run('create', row)} title={t('versionHistory.revertTooltip')}>
            <Plus size={14} aria-hidden="true" />{t('versionHistory.revert')}
          </Button>
        </div>
      </li>
    })}
  </ul>
}

function VersionHistorySession({ path, initialChapterNumber }: { path: string; initialChapterNumber?: number }) {
  const { t } = useTranslation('editors')
  const [preview, setPreview] = useState<ChapterPreview | null>(null)
  const [chosen, setChosen] = useState<number>()
  const [error, setError] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const chapter = chosen ?? initialChapterNumber ?? preview?.recent[0]?.number
  const info = preview?.recent.find(row => row.number === chapter)
    ?? (preview?.selected?.number === chapter ? preview?.selected : undefined)

  useEffect(() => globalEventBus.on('REFRESH_RESOURCE', ({ resources }) => {
    if (resources.some(resource => resource === 'drafts' || resource === 'all' || resource === 'blueprints')) setRefresh(n => n + 1)
  }), [])
  useEffect(() => {
    let active = true
    void getVersionChapterPreview(path, initialChapterNumber).then(result => {
      if (!active || !isOpenBook(path)) return
      setPreview(result)
      setError(false)
    }).catch(() => {
      if (active && isOpenBook(path)) setError(true)
    })
    return () => { active = false }
  }, [path, initialChapterNumber, refresh])

  function chapterLabel(number: number, title?: string) {
    const chapter = t('manuscript.chapterFormat', { ns: 'panels', number })
    return title && !title.startsWith(chapter) ? chapter + ' · ' + title : title || chapter
  }

  return <div className="version-history">
    <header className="version-history-header">
      <History size={16} aria-hidden="true" /><h1>{t('versionHistory.title')}</h1>
    </header>
    <div className="version-history-main">
      {error && <div className="version-history-notice" role="alert">
        <span>{t('versionHistory.loadFailed')}</span>
        <Button variant="outline" size="sm" onClick={() => { setError(false); setRefresh(n => n + 1) }}>
          {t('retry', { ns: 'common' })}
        </Button>
      </div>}
      {preview && preview.recent.length > 0 && <section className="version-history-recent" aria-label={t('versionHistory.chapterList')}>
        <h2>{t('versionHistory.chapterList')}</h2>
        <div className="version-history-chapter-buttons">
          {preview.recent.map(row => <button type="button" key={row.number} data-chapter={row.number} aria-pressed={chapter === row.number}
            onClick={() => setChosen(row.number)} title={chapterLabel(row.number, row.title)}>
            <span>{chapterLabel(row.number, row.title)}</span>
          </button>)}
        </div>
      </section>}
      {chapter === undefined && !error && <p className="version-history-notice" role="status">
        {t(preview ? 'versionHistory.noChapterData' : 'versionHistory.loading')}
      </p>}
      {chapter !== undefined && <section className="version-history-detail">
        <h2>{chapterLabel(chapter, info?.title)}</h2>
        <ChapterVersions key={chapter} path={path} chapter={chapter} label={chapterLabel(chapter, info?.title)} refresh={refresh} />
      </section>}
    </div>
  </div>
}

/** 章节详情显示实际写过的最近三章，也可从较早章节的正文打开其版本。 */
export default function VersionHistory({ initialChapterNumber }: { initialChapterNumber?: number } = {}) {
  const path = useProjectStore(s => s.currentProject?.path)
  const loading = useProjectStore(s => s.loading)
  if (!path || loading) return null
  return <VersionHistorySession key={JSON.stringify([path, initialChapterNumber])} path={path} initialChapterNumber={initialChapterNumber} />
}
