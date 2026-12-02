import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import { useProjectStore } from '../../stores/project-store'
import type { StyleLearningPreview } from '../../shared/style-learning'
import type { AuthorMemoryEntry } from '../../shared/author-studio'
import { AuthorStyleDetails } from './AuthorMemoryHistory'

const text = {
  title: ['文风候选导入', 'Import style candidates', 'Импорт приёмов стиля'],
  txt: ['选取 TXT 样本', 'Select a TXT sample', 'Выбрать образец TXT'],
  book: ['读取当前书的文风配置', 'Read this book’s style settings', 'Прочитать настройки стиля книги'],
  send: ['发送预览内容，生成候选', 'Send this preview and extract candidates', 'Отправить образец и выделить приёмы'],
  cancel: ['取消预览', 'Discard preview', 'Закрыть предпросмотр'],
  note: ['文风候选包含来源依据与原创对照示例，可在作者记忆中核对、修订和采纳。', 'Candidates include source evidence and original examples. Check, edit, and approve them in Author memory.', 'Кандидаты содержат источники и оригинальные примеры. Проверьте, отредактируйте и примите их в памяти автора.'],
  model: ['接收模型', 'Model receiving these excerpts', 'Модель, получающая отрывки'],
  needModel: ['请先配置人格作者模型。', 'Configure a persona model first.', 'Сначала настройте модель автора.'],
  saved: ['候选已存入当前范围的记忆。', 'Candidates saved to memory in this scope.', 'Кандидаты сохранены в памяти этой области.'],
  failed: ['导入失败。请检查配置和来源后重新预览。', 'Import failed. Check the settings and source, then preview again.', 'Ошибка импорта. Проверьте настройки и источник.'],
  authFailed: ['模型服务拒绝了鉴权。请在 API 配置中测试人格作者所用模型。', 'Model authentication failed. Test the persona model in API settings.', 'Проверьте ключ модели автора в настройках API.'],
  providerFailed: ['模型服务暂时无法完成提取。请在 API 配置中检查连接及额度。', 'The model could not extract candidates. Check the connection and quota in API settings.', 'Проверьте соединение с моделью и квоту в настройках API.'],
  bookScope: ['仅保留在本书', 'Keep within this book', 'Хранить только в этой книге'],
  authorScope: ['作者资料', 'Author library', 'Библиотека автора'],
  truncated: ['已截取', 'Excerpted', 'Сокращено'],
  excerpts: ['选择送入模型的段落', 'Select excerpts to send', 'Выберите отрывки для модели'],
  trial: ['只在独立试学库保存候选', 'Save candidates in the separate trial library', 'Сохранять приёмы в отдельной пробной библиотеке'],
  trialSaved: ['试学候选已保存', 'Trial candidates saved', 'Пробные приёмы сохранены'],
  duplicate: ['该范围的样本已导入。', 'This selection was already imported.', 'Этот набор уже импортирован.'],
  showTrial: ['查看作者级试学候选', 'View author trial candidates', 'Показать пробные приёмы автора'],
  showBookTrial: ['查看本书试学候选', 'View this book’s trial candidates', 'Показать пробные приёмы книги'],
  noTrial: ['这个范围还没有试学候选。', 'No trial candidates in this scope yet.', 'В этой области пока нет пробных приёмов.'],
  upgrade: ['给旧候选补证据', 'Add evidence to an older candidate', 'Добавить доказательства к старому кандидату'],
  newCard: ['生成新候选', 'Generate new candidates', 'Создать новые кандидаты'],
  upgradeFailed: ['原来源、选段或候选版本已变。请重新选择与旧卡一致的来源和选段。',
    'The original source, excerpts, or candidate revision changed. Select the original source and excerpts again.',
    'Источник, отрывки или версия изменились. Повторно выберите исходный материал и отрывки.'],
} as const

export default function AuthorStyleLearning({ onImported }: { onImported: (projectPath?: string) => void }) {
  const { i18n } = useTranslation()
  const lang = i18n.language.startsWith('zh') ? 0 : i18n.language.startsWith('ru') ? 2 : 1
  const label = (key: keyof typeof text) => text[key][lang]
  const projectPath = useProjectStore(s => s.loading ? undefined : s.currentProject?.path)
  const [preview, setPreview] = useState<StyleLearningPreview | null>(null)
  const [selected, setSelected] = useState<number[]>([])
  const [trial, setTrial] = useState(true)
  const [trialCards, setTrialCards] = useState<AuthorMemoryEntry[] | null>(null)
  const [showingSaved, setShowingSaved] = useState(false)
  const [upgradeOptions, setUpgradeOptions] = useState<AuthorMemoryEntry[]>([])
  const [upgradeId, setUpgradeId] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<'saved' | 'failed' | 'authFailed' | 'providerFailed' | 'upgradeFailed' | null>(null)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  useEffect(() => {
    if (!preview) return
    let current = true
    const path = preview.source.kind === 'book' ? projectPath : undefined
    if (preview.source.kind === 'book' && !path) return
    const query = trial ? ipc.invoke('author-core:style-trial-list', path) : ipc.invoke('author-core:memory-query', { scope: 'author', projectPath: path })
    void query.then(cards => {
      if (current && live.current) setUpgradeOptions(cards.filter(card => card.status === 'candidate' && !card.style &&
        card.sourceRef?.startsWith(`sha256:${preview.source.sha256} · `)))
    }).catch(() => { if (current && live.current) setUpgradeOptions([]) })
    return () => { current = false }
  }, [preview, projectPath, trial])

  async function select(kind: 'book' | 'txt') {
    if (busy || (kind === 'book' && !projectPath)) return
    setBusy(true)
    setPreview(null)
    setResult(null)
    setTrialCards(null)
    setShowingSaved(false)
    setUpgradeOptions([])
    setUpgradeId('')
    try {
      const value = await ipc.invoke('author-core:style-import-preview',
        kind === 'book' ? { kind, projectPath: projectPath! } : { kind })
      if (live.current) {
        setPreview(value)
        setSelected(value?.source.kind === 'txt' ? value.source.excerpts.map(item => item.start) : [])
      }
    } catch { if (live.current) setResult('failed') }
    finally { if (live.current) setBusy(false) }
  }

  async function showTrials(path?: string) {
    setBusy(true)
    setResult(null)
    setPreview(null)
    setTrialCards(null)
    setShowingSaved(true)
    try {
      const entries = await ipc.invoke('author-core:style-trial-list', path)
      if (live.current) setTrialCards(entries)
    } catch { if (live.current) setResult('failed') }
    finally { if (live.current) setBusy(false) }
  }

  async function generate() {
    if (!preview || busy || (preview.source.kind === 'txt' && !selected.length)) return
    setBusy(true)
    setResult(null)
    const old = upgradeOptions.find(item => item.id === upgradeId)
    try {
      const cards = await ipc.invoke('author-core:style-import-commit', {
        previewId: preview.id, selectedExcerptStarts: preview.source.kind === 'txt' ? selected : undefined, trial,
        ...(old ? { upgrade: { id: old.id, expectedRevision: old.revision } } : {}),
      })
      if (!live.current) return
      setPreview(null)
      setTrialCards(cards)
      if (!trial && cards.length > 0) setResult('saved')
      onImported(preview.source.kind === 'book' ? projectPath : undefined)
    } catch (cause) {
      if (live.current) {
        const code = String(cause)
        setResult(code.includes('AUTHOR_STYLE_UPGRADE') ? 'upgradeFailed' : code.includes('AUTHOR_MODEL_AUTH') ? 'authFailed' : /AUTHOR_MODEL_(?:RATE_LIMITED|BALANCE|FAILED|EMPTY)/u.test(code)
          ? 'providerFailed' : 'failed')
      }
    }
    finally { if (live.current) setBusy(false) }
  }

  const source = preview?.source
  return <details className="author-memory-entry mx-2 my-2 shrink-0 max-h-[55%] overflow-y-auto">
    <summary>{label('title')}</summary>
    <div className="author-memory-actions my-2">
      <button type="button" className="author-small-button" disabled={busy} onClick={() => void select('txt')}>{label('txt')}</button>
      <button type="button" className="author-small-button" disabled={busy || !projectPath} onClick={() => void select('book')}>{label('book')}</button>
      <button type="button" className="author-small-button" disabled={busy} onClick={() => void showTrials()}>{label('showTrial')}</button>
      {projectPath && <button type="button" className="author-small-button" disabled={busy} onClick={() => void showTrials(projectPath)}>{label('showBookTrial')}</button>}
    </div>
    {source && <div className="grid gap-2">
      <strong>{source.title} · {label(source.kind === 'book' ? 'bookScope' : 'authorScope')}</strong>
      <code className="break-all">SHA-256 {source.sha256}</code>
      {source.kind === 'txt' ? <>
        <small>{source.encoding} · {source.sizeBytes.toLocaleString()} B</small>
        <fieldset className="grid gap-2" disabled={busy}>
          <legend>{label('excerpts')}</legend>
          {source.excerpts.map(sample => <label className="block" key={sample.start}>
            <input className="mr-2" type="checkbox" checked={selected.includes(sample.start)} onChange={event => {
              const checked = event.currentTarget.checked
              setSelected(items => checked ? [...items, sample.start] : items.filter(item => item !== sample.start))
            }} />
            <code>L{sample.startLine}–{sample.endLine} [{sample.start}, {sample.end})</code>
            <span className="block whitespace-pre-wrap">{sample.text}</span>
          </label>)}
        </fieldset>
      </> : source.fields.map(field => <div key={field.key}>
        <code>{field.key}{field.truncated && ` · ${label('truncated')}`}</code><p className="whitespace-pre-wrap">{field.text}</p>
      </div>)}
      <p>{preview.modelName ? `${label('model')} · ${preview.modelName}` : label('needModel')}</p>
      <label><input className="mr-2" type="checkbox" checked={trial} disabled={busy} onChange={event => {
        setTrial(event.currentTarget.checked); setUpgradeId(''); setUpgradeOptions([])
      }} />{label('trial')}</label>
      {upgradeOptions.length > 0 && <label>{label('upgrade')}
        <select value={upgradeId} disabled={busy} onChange={event => {
          const id = event.currentTarget.value
          setUpgradeId(id)
          if (source.kind === 'txt') {
            const prior = upgradeOptions.find(item => item.id === id)?.sourceRef
            if (prior) setSelected(source.excerpts.filter(item => prior.includes(`[${item.start},${item.end})`)).map(item => item.start))
            else setSelected(source.excerpts.map(item => item.start))
          }
        }}>
          <option value="">{label('newCard')}</option>
          {upgradeOptions.map(card => <option key={card.id} value={card.id}>{card.title}</option>)}
        </select>
      </label>}
      <div className="author-memory-actions">
        <button type="button" className="author-small-button" disabled={busy || !preview.modelName || (source.kind === 'txt' && !selected.length)}
          onClick={() => void generate()}>{label(upgradeId ? 'upgrade' : 'send')}</button>
        <button type="button" className="author-small-button" disabled={busy} onClick={() => { setPreview(null); setResult(null) }}>{label('cancel')}</button>
      </div>
    </div>}
    <p className="author-runtime-muted mt-1">{label('note')}</p>
    {result && <p role={result === 'saved' ? 'status' : 'alert'}>{label(result)}</p>}
    {trialCards && <div className="grid gap-2">
      {result !== 'saved' && <p role="status">{label(showingSaved && !trialCards.length ? 'noTrial' : trialCards.length ? 'trialSaved' : 'duplicate')}</p>}
      {trialCards.map(card => <details className="author-memory-entry" key={card.id}>
        <summary>{card.title}</summary>
        <small className="block">{card.source}</small>
        <p className="author-memory-text">{card.text}</p>
        {card.useWhen && <p>{card.useWhen}</p>}
        {card.counterexample && <p>{card.counterexample}</p>}
        <AuthorStyleDetails style={card.style} legacy />
      </details>)}
    </div>}
  </details>
}
