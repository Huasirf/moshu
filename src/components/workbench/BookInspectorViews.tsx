import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BookOpen, RefreshCw, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AttributeDef, AttributePanelEntry, AttributePhase } from '../../../electron/repositories/attribute-repository'
import type { AssetData, AssetEntityType } from '../../../electron/repositories/asset-repository'
import type { ForeshadowingData } from '../../../electron/repositories/foreshadowing-repository'
import type { CharacterData } from '../../../electron/repositories/character-repository'
import type { BlueprintData } from '../../../electron/repositories/blueprint-repository'
import type { CanonArcSummary, CanonTimelineEvent } from '../../shared/ipc-channels'
import type { ProjectCoreData } from '../../../electron/repositories/project-core-repository'
import type { StyleProfile } from '../../../electron/repositories/style-repository'
import { useProjectStore } from '../../stores/project-store'
import { ipc } from '../../services/ipc-client'
import { loadKBData, searchKB, type KBStatsData, type KBDocument, type SearchResult } from '../../services/knowledge-service'
import { findBookSummary, groupTimeline } from '../../services/timeline-view'
import { Button } from '../ui/Button'
import ProjectTree from '../panels/sidebar/ProjectTree'
import { ROLE_LABELS } from '../../stores/character-store'

type Tab = 'book-settings' | 'files' | 'assets' | 'chapter-index' | 'characters' | 'knowledge' | 'status' | 'foreshadowing' | 'timeline' | 'style'
interface ReadState<T> {
  scope: string
  loading: boolean
  data?: T
  error?: string
}

function useScopedRead<T>(path: string, scopeKey: string, read: () => Promise<T>, revision = 0) {
  const scope = JSON.stringify([path, scopeKey, revision])
  const [state, setState] = useState<ReadState<T>>()
  const readRef = useRef(read)
  useEffect(() => { readRef.current = read }, [read])

  useEffect(() => {
    let live = true
    void readRef.current().then(data => {
      const current = useProjectStore.getState()
      if (live && !current.loading && current.currentProject?.path === path) setState({ scope, loading: false, data })
    }, error => {
      const current = useProjectStore.getState()
      if (live && !current.loading && current.currentProject?.path === path) {
        setState({ scope, loading: false, error: error instanceof Error ? error.message : String(error) })
      }
    })
    return () => { live = false }
  }, [path, scope])

  return state?.scope === scope ? state : { scope, loading: true }
}

function LoadingNotice({ loading, error }: { loading?: boolean; error?: string }) {
  const { t } = useTranslation('panels')
  if (error) return <p className="chapter-ref-notice" role="alert">{t('references.failed')}</p>
  return <p className="chapter-ref-notice" role="status">{loading === false ? t('references.emptyGeneric') : t('loading', { ns: 'common' })}</p>
}

function Section({ title, children }: { title: string; children?: ReactNode }) {
  if (!children) return null
  return <section className="chapter-ref-section"><h3>{title}</h3><div>{children}</div></section>
}

function ReadActions({ onRefresh, onManage, manageLabel }: { onRefresh: () => void; onManage?: () => void; manageLabel: string }) {
  const { t } = useTranslation('panels')
  return <div className="book-inspector-actions">
    <Button variant="ghost" size="icon" aria-label={t('assets.refresh')} title={t('assets.refresh')} onClick={onRefresh}>
      <RefreshCw size={13} />
    </Button>
    {onManage && <Button variant="outline" size="sm" onClick={onManage}>{manageLabel}</Button>}
  </div>
}

function SettingsView({ path, refresh, onRefresh, onManage }: { path: string; refresh: number; onRefresh: () => void; onManage: () => void }) {
  const { t } = useTranslation('panels')
  const read = useScopedRead(path, 'book-settings', () => ipc.invoke('db:project-core-get'), refresh)
  const core = read?.data as ProjectCoreData | null | undefined
  if (!read || read.error) return <LoadingNotice loading={read?.loading} error={read?.error} />
  if (!core) return <LoadingNotice loading={false} />
  const fields: Array<[string, string | undefined]> = [
    [t('storyRevision.fields.title'), core.projectName],
    [t('storyRevision.fields.genre'), core.genre],
    [t('storyRevision.fields.writingStyle'), core.writingStyle],
    [t('references.worldSetting'), core.worldSetting],
    [t('references.coreOutline'), core.coreOutline || core.synopsis],
    [t('references.ruleSource'), core.rulebook],
    [t('references.reviewGuidance'), core.reviewGuidance],
  ]
  return <>
    <ReadActions onRefresh={onRefresh} onManage={onManage} manageLabel={t('bookSettings')} />
    {fields.filter(([, value]) => value?.trim()).map(([label, value]) => <Section key={label} title={label}><p>{value}</p></Section>)}
    <Section title={t('writingWorkspace.author', { ns: 'sidebar' })}>
      <p>{core.authorCore?.mode === 'persona' ? core.authorCore.snapshot?.model ?? t('writingWorkspace.internal', { ns: 'sidebar' }) : t('writingWorkspace.standard', { ns: 'sidebar' })}</p>
    </Section>
  </>
}

function AssetView({ path, refresh, onRefresh, onManage }: { path: string; refresh: number; onRefresh: () => void; onManage: () => void }) {
  const { t } = useTranslation('panels')
  const read = useScopedRead(path, 'assets', () => ipc.invoke('db:asset-list'), refresh)
  const [query, setQuery] = useState('')
  const [type, setType] = useState<AssetEntityType | 'all'>('all')
  if (!read || read.error) return <LoadingNotice loading={read?.loading} error={read?.error} />
  const assets = (read.data ?? []) as AssetData[]
  const shown = assets.filter(asset => (type === 'all' || asset.entityType === type) &&
    `${asset.name} ${asset.summary} ${asset.description}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <>
    <ReadActions onRefresh={onRefresh} onManage={onManage} manageLabel={t('assets.edit')} />
    <label className="chapter-ref-search"><Search size={13} /><input value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder={t('references.searchAssets')} aria-label={t('references.searchAssets')} /></label>
    <select className="book-inspector-select" value={type} onChange={event => setType(event.currentTarget.value as AssetEntityType | 'all')} aria-label={t('assets.types.item')}>
      <option value="all">{t('assets.all')}</option>
      {(['character', 'item', 'location', 'skill', 'faction', 'secret', 'event', 'number'] as const).map(value =>
        <option key={value} value={value}>{t(`assets.types.${value}`)}</option>)}
    </select>
    {shown.length === 0 && <LoadingNotice loading={false} />}
    {shown.map(asset => <details className="chapter-ref-detail" key={asset.id}>
      <summary>{asset.name}<small>{t(`assets.types.${asset.entityType}`)}</small></summary>
      {asset.summary && <p>{asset.summary}</p>}
      {asset.description && <p>{asset.description}</p>}
      <small>{t('assets.statusLabel')}: {t(`assets.status.${asset.status}`)}</small>
    </details>)}
  </>
}

function ChapterIndexView({ path, refresh, onOpenBlueprint }: { path: string; refresh: number; onOpenBlueprint: (chapter: number) => void }) {
  const { t } = useTranslation('panels')
  const read = useScopedRead(path, 'chapter-index', () => ipc.invoke('db:blueprint-get-all', path), refresh)
  const [query, setQuery] = useState('')
  const [selectedChapter, setSelectedChapter] = useState<number | null>(null)
  const blueprints = (read?.data ?? []) as BlueprintData[]
  const selected = blueprints.find(bp => bp.chapterNumber === selectedChapter)
  const shown = blueprints.filter(bp => `${bp.chapterNumber} ${bp.title} ${bp.purpose} ${bp.keyEvents}`
    .toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  if (!read || read.error) return <LoadingNotice loading={read?.loading} error={read?.error} />
  return <>
    <label className="chapter-ref-search"><Search size={13} /><input value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder={t('references.searchChapters')} aria-label={t('references.searchChapters')} /></label>
    {shown.length === 0 && <LoadingNotice loading={false} />}
    {shown.map(bp => <button className="book-inspector-row" key={bp.chapterNumber} type="button" aria-pressed={selected?.chapterNumber === bp.chapterNumber}
      onClick={() => setSelectedChapter(bp.chapterNumber)}
      onDoubleClick={() => onOpenBlueprint(bp.chapterNumber)}
      onKeyDown={event => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        if (!event.repeat) onOpenBlueprint(bp.chapterNumber)
      }}>
      <span>{t('manuscript.chapterFormat', { number: bp.chapterNumber })}</span><strong>{bp.title || t('outlineTree.noTitle')}</strong>
    </button>)}
    {selected && <Section title={`${t('manuscript.chapterFormat', { number: selected.chapterNumber })} · ${selected.title || t('outlineTree.noTitle')}`}>
      {selected.purpose && <p>{selected.purpose}</p>}
      {selected.keyEvents && <p>{selected.keyEvents}</p>}
      {selected.userGuidance && <p>{selected.userGuidance}</p>}
      <button className="chapter-ref-action" type="button" onClick={() => onOpenBlueprint(selected.chapterNumber)}>
        <BookOpen size={13} />{t('edit', { ns: 'common' })}
      </button>
    </Section>}
  </>
}

function CharactersView({ path, refresh, onRefresh, onManage }: { path: string; refresh: number; onRefresh: () => void; onManage: () => void }) {
  const { t } = useTranslation('panels')
  const read = useScopedRead(path, 'characters', () => ipc.invoke('db:character-get-all'), refresh)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<CharacterData | null>(null)
  const characters = (read?.data ?? []) as CharacterData[]
  const shown = characters.filter(character => `${character.name} ${character.role} ${character.appearance} ${character.personality} ${character.background}`
    .toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  if (!read || read.error) return <LoadingNotice loading={read?.loading} error={read?.error} />
  return <>
    <ReadActions onRefresh={onRefresh} onManage={onManage} manageLabel={t('sidebar.characters')} />
    <label className="chapter-ref-search"><Search size={13} /><input value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder={t('references.searchCharacters')} aria-label={t('references.searchCharacters')} /></label>
    {shown.length === 0 && <LoadingNotice loading={false} />}
    {shown.map(character => <button className="book-inspector-row" type="button" key={character.name} aria-pressed={selected?.name === character.name}
      onClick={() => setSelected(character)}>
      <strong>{character.name}</strong><span>{ROLE_LABELS[character.role as keyof typeof ROLE_LABELS] ?? character.role}</span>
    </button>)}
    {selected && <Section title={selected.name}>
      {selected.appearance && <p>{selected.appearance}</p>}
      {selected.personality && <p>{selected.personality}</p>}
      {selected.background && <p>{selected.background}</p>}
      {selected.motivation && <p>{t('storyRevision.fields.motivation')}: {selected.motivation}</p>}
      {selected.speechStyle && <p>{t('references.speechStyle')}: {selected.speechStyle}</p>}
      {selected.currentState?.recentEvents && <p>{selected.currentState.recentEvents}</p>}
    </Section>}
  </>
}

function KnowledgeView({ path, refresh, onRefresh, onManage }: { path: string; refresh: number; onRefresh: () => void; onManage: () => void }) {
  const { t } = useTranslation('panels')
  const read = useScopedRead(path, 'knowledge', () => loadKBData(), refresh)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState(false)
  const docs = (read?.data as { documents: KBDocument[]; stats: KBStatsData } | undefined)?.documents ?? []
  async function search(event: FormEvent) {
    event.preventDefault()
    if (!query.trim() || searching) return
    setSearching(true)
    setSearchError(false)
    try {
      const found = await searchKB(query.trim(), 6)
      const current = useProjectStore.getState()
      if (current.currentProject?.path === path && !current.loading) setResults(found)
    } catch {
      setSearchError(true)
    } finally {
      setSearching(false)
    }
  }
  if (!read || read.error) return <LoadingNotice loading={read?.loading} error={read?.error} />
  return <>
    <ReadActions onRefresh={onRefresh} onManage={onManage} manageLabel={t('sidebar.knowledge')} />
    <Section title={t('knowledge.indexedChapters')}>
      {docs.length === 0 && <p>{t('knowledge.noKnowledge')}</p>}
      {docs.map(doc => <details className="chapter-ref-detail" key={doc.id}>
        <summary>{doc.preview?.trim() || doc.fileName}<small>{doc.chunkCount}</small></summary>
        <p>{doc.fileName}</p>
      </details>)}
    </Section>
    <form className="book-inspector-search-form" onSubmit={search}>
      <input value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder={t('knowledge.searchPlaceholder')} aria-label={t('knowledge.searchPlaceholder')} />
      <Button type="submit" size="sm" disabled={!query.trim() || searching}>{t(searching ? 'knowledge.searching' : 'knowledge.search')}</Button>
    </form>
    {searchError && <LoadingNotice error="search" />}
    {results?.map((result, index) => <Section key={`${result.fileName}:${index}`} title={result.fileName}><p>{result.text}</p></Section>)}
  </>
}

interface EntityOption { id: string; type: AssetEntityType; label: string }

function StatusView({ path, chapter, refresh, onRefresh, onManage }: { path: string; chapter: number | null; refresh: number; onRefresh: () => void; onManage: () => void }) {
  const { t } = useTranslation('panels')
  const load = async () => Promise.all([
    ipc.invoke('db:character-get-all'), ipc.invoke('db:asset-list'), ipc.invoke('db:attribute-def-list'),
  ])
  const read = useScopedRead(path, 'status-options', load, refresh)
  const [selection, setSelection] = useState<{ path: string; key: string }>()
  const [chapterOverride, setChapterOverride] = useState<number | null>(null)
  const [phase, setPhase] = useState<AttributePhase>('after')
  const options = useMemo<EntityOption[]>(() => {
    if (!read?.data) return []
    const [characters, assets] = (read.data ?? [[], [], []]) as [CharacterData[], AssetData[], AttributeDef[]]
    return [
      ...characters.map(character => ({ id: character.name, type: 'character' as const, label: character.name })),
      ...assets.filter(asset => asset.entityType !== 'character').map(asset => ({ id: String(asset.id), type: asset.entityType, label: asset.name })),
    ]
  }, [read])
  const selectedKey = selection?.path === path ? selection.key : ''
  const selected = options.find(option => `${option.type}:${option.id}` === selectedKey) ?? options[0]
  const selectedChapter = chapterOverride ?? (chapter && chapter > 0 ? chapter : 1)
  const stateRead = useScopedRead(path, `status:${selected?.type}:${selected?.id}:${selectedChapter}:${phase}`, () => selected
    ? ipc.invoke('db:attribute-panel-state', selected.id, selectedChapter, phase, selected.type)
    : Promise.resolve([] as AttributePanelEntry[]), refresh)
  if (!read || read.error) return <LoadingNotice loading={read?.loading} error={read?.error} />
  return <>
    <ReadActions onRefresh={onRefresh} onManage={onManage} manageLabel={t('sidebar.status')} />
    {options.length === 0 && <LoadingNotice loading={false} />}
    {options.length > 0 && <>
      <select className="book-inspector-select" value={selected ? `${selected.type}:${selected.id}` : ''}
        onChange={event => setSelection({ path, key: event.currentTarget.value })} aria-label={t('statusPanel.entity')}>
        {options.map(option => <option key={`${option.type}:${option.id}`} value={`${option.type}:${option.id}`}>{option.label}</option>)}
      </select>
      <div className="chapter-ref-search">
        <label>{t('statusPanel.chapter')}<input type="number" min={1} value={selectedChapter} onChange={event => {
          const next = Number(event.currentTarget.value)
          setChapterOverride(Number.isSafeInteger(next) && next > 0 ? next : 1)
        }} /></label>
        {(['before', 'after'] as const).map(value => <button type="button" key={value} aria-pressed={phase === value} onClick={() => setPhase(value)}>{t(`statusPanel.${value}`)}</button>)}
      </div>
      {stateRead?.error && <LoadingNotice error={stateRead.error} />}
      {!stateRead && <LoadingNotice />}
      {stateRead && !stateRead.error && ((stateRead.data as AttributePanelEntry[] | undefined) ?? []).length === 0 && <LoadingNotice loading={false} />}
      {((stateRead?.data as AttributePanelEntry[] | undefined) ?? []).map(({ def, value }) => <Section key={def.key} title={def.label}>
        <p>{value?.numValue != null ? `${value.numValue}${def.unit ? ` ${def.unit}` : ''}` : value?.textValue || t('statusPanel.noValue')}</p>
        {value?.deltaNum != null && <small>{value.deltaNum > 0 ? '+' : ''}{value.deltaNum}{def.unit}</small>}
      </Section>)}
    </>}
  </>
}

function ForeshadowingView({ path, refresh, onRefresh, onOpenChapter, onManage }: { path: string; refresh: number; onRefresh: () => void; onOpenChapter: (chapter: number) => void; onManage: () => void }) {
  const { t } = useTranslation('panels')
  const read = useScopedRead(path, 'foreshadowing', () => ipc.invoke('db:foreshadow-get-all'), refresh)
  const items = (read?.data ?? []) as ForeshadowingData[]
  if (!read || read.error) return <LoadingNotice loading={read?.loading} error={read?.error} />
  return <>
    <ReadActions onRefresh={onRefresh} onManage={onManage} manageLabel={t('sidebar.foreshadowing')} />
    {items.length === 0 && <LoadingNotice loading={false} />}
    {items.map(item => <section className="chapter-ref-section" key={item.id}>
      <h3>{item.content}</h3>
      <p>{t('references.foreshadowingPlanted', { chapter: item.plantedChapter })}</p>
      <p>{item.status === 'open' ? t('references.foreshadowingExpected', { chapter: item.expectedChapter ?? '—' }) : t(`references.foreshadowingStatus.${item.status}`)}</p>
      <button type="button" className="chapter-ref-action" onClick={() => onOpenChapter(item.plantedChapter)}>{t('manuscript.chapterFormat', { number: item.plantedChapter })}</button>
    </section>)}
  </>
}

function TimelineView({ path, refresh, onRefresh, onOpenChapter }: { path: string; refresh: number; onRefresh: () => void; onOpenChapter: (chapter: number) => void }) {
  const { t } = useTranslation('panels')
  const read = useScopedRead(path, 'timeline', () => Promise.all([
    ipc.invoke('db:canon-timeline-get', 1_000_000_000, true), ipc.invoke('db:canon-timeline-pending'),
    ipc.invoke('db:canon-arc-summary-list'), ipc.invoke('db:blueprint-get-all', path),
  ]), refresh)
  const [query, setQuery] = useState('')
  const [includeFlashback, setIncludeFlashback] = useState(true)
  if (!read || read.error) return <LoadingNotice loading={read?.loading} error={read?.error} />
  const [rawEvents, rawPending, rawSummaries, rawBlueprints] = (read.data ?? [[], [], [], []]) as [
    CanonTimelineEvent[] | null, CanonTimelineEvent[] | null, CanonArcSummary[] | null, BlueprintData[] | null,
  ]
  const events = rawEvents ?? []
  const pending = rawPending ?? []
  const summaries = rawSummaries ?? []
  const blueprints = rawBlueprints ?? []
  const filter = { keyword: query, includeFlashback }
  const arcs = groupTimeline(events, summaries, filter)
  const bookSummary = findBookSummary(summaries)
  const titles = new Map(blueprints.map(blueprint => [blueprint.chapterNumber, blueprint.title]))
  return <>
    <label className="chapter-ref-search"><Search size={13} /><input value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder={t('storyTimeline.filterPlaceholder')} aria-label={t('storyTimeline.filterPlaceholder')} /></label>
    <div className="chapter-ref-scope">
      <button type="button" aria-pressed={includeFlashback} onClick={() => setIncludeFlashback(value => !value)}>{t('storyTimeline.includeFlashback')}</button>
      <button type="button" onClick={onRefresh}>{t('assets.refresh')}</button>
    </div>
    {bookSummary && <Section title={t('storyTimeline.bookSummary')}>{bookSummary.summary}</Section>}
    {!query.trim() && pending.length > 0 && <Section title={t('storyTimeline.pendingTitle', { count: pending.length })}>
      {(pending as CanonTimelineEvent[]).map(event => <button className="book-inspector-row" type="button" key={event.id ?? `${event.chapterNumber}:${event.sequence}`} onClick={() => onOpenChapter(event.chapterNumber)}>
        <strong>{t('manuscript.chapterFormat', { number: event.chapterNumber })}</strong><span>{event.summary}</span>
      </button>)}
    </Section>}
    {arcs.length === 0 && <LoadingNotice loading={false} />}
    {arcs.map(arc => <Section key={arc.startChapter} title={`${t('storyTimeline.chapterRange', { start: arc.startChapter, end: arc.endChapter })}${arc.summary?.title ? ` · ${arc.summary.title}` : ''}`}>
      {arc.summary?.summary && <p>{arc.summary.summary}</p>}
      {arc.chapters.flatMap(group => group.events.map(event => <button className="book-inspector-row" type="button" key={event.id ?? `${group.chapterNumber}:${event.sequence}`} onClick={() => onOpenChapter(group.chapterNumber)}>
        <strong>{t('manuscript.chapterFormatWithTitle', { number: group.chapterNumber, title: titles.get(group.chapterNumber) ?? '' })}</strong>
        <span>{event.summary}</span>
        {event.location && <small>{event.location}</small>}
      </button>))}
    </Section>)}
  </>
}

function StyleView({ path, refresh, onRefresh, onManage }: { path: string; refresh: number; onRefresh: () => void; onManage: () => void }) {
  const { t } = useTranslation('panels')
  const read = useScopedRead(path, 'style', () => Promise.all([
    ipc.invoke('db:project-core-get'), ipc.invoke('db:style-list'),
  ]), refresh)
  if (!read || read.error) return <LoadingNotice loading={read?.loading} error={read?.error} />
  const [core, profiles] = (read.data ?? [null, []]) as [ProjectCoreData | null, StyleProfile[]]
  const active = profiles.find(profile => profile.isActive)
  return <>
    <ReadActions onRefresh={onRefresh} onManage={onManage} manageLabel={t('bookSettings')} />
    {core?.writingStyle && <Section title={t('storyRevision.fields.writingStyle')}>{core.writingStyle}</Section>}
    {active && <Section title={active.name}>
      {active.promptHint && <p>{active.promptHint}</p>}
      {active.rules.map(rule => <p key={rule}>• {rule}</p>)}
    </Section>}
    {!core?.writingStyle && !active && <LoadingNotice loading={false} />}
  </>
}

export function BookInspectorView({
  tab, path, chapter, refresh, onRefresh, onManageSettings, onOpenSidebarView, onOpenBlueprint, onEditBlueprint,
}: {
  tab: Tab
  path: string
  chapter: number | null
  refresh: number
  onRefresh: () => void
  onManageSettings: () => void
  onOpenSidebarView: (view: 'assets' | 'outline' | 'characters' | 'knowledge' | 'status' | 'foreshadowing' | 'timeline') => void
  onOpenBlueprint: (chapter: number) => void
  onEditBlueprint: (chapter: number) => void
}) {
  if (tab === 'book-settings') return <SettingsView path={path} refresh={refresh} onRefresh={onRefresh} onManage={onManageSettings} />
  if (tab === 'files') return <ProjectTree />
  if (tab === 'assets') return <AssetView path={path} refresh={refresh} onRefresh={onRefresh} onManage={() => onOpenSidebarView('assets')} />
  if (tab === 'chapter-index') return <ChapterIndexView path={path} refresh={refresh} onOpenBlueprint={onEditBlueprint} />
  if (tab === 'characters') return <CharactersView path={path} refresh={refresh} onRefresh={onRefresh} onManage={() => onOpenSidebarView('characters')} />
  if (tab === 'knowledge') return <KnowledgeView path={path} refresh={refresh} onRefresh={onRefresh} onManage={() => onOpenSidebarView('knowledge')} />
  if (tab === 'status') return <StatusView path={path} chapter={chapter} refresh={refresh} onRefresh={onRefresh} onManage={() => onOpenSidebarView('status')} />
  if (tab === 'foreshadowing') return <ForeshadowingView path={path} refresh={refresh} onRefresh={onRefresh} onOpenChapter={onOpenBlueprint} onManage={() => onOpenSidebarView('foreshadowing')} />
  if (tab === 'timeline') return <TimelineView path={path} refresh={refresh} onRefresh={onRefresh} onOpenChapter={onOpenBlueprint} />
  return <StyleView path={path} refresh={refresh} onRefresh={onRefresh} onManage={onManageSettings} />
}
