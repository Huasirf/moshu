import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowUp, AtSign, BookOpen, ChevronDown, FileText, ListChecks, MessageSquare, Plus, Square, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useAgentStore, type AgentMode } from '../../../stores/agent-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useProjectStore } from '../../../stores/project-store'
import { globalEventBus } from '../../../shared/event-bus'
import { submitSelectionRevision, useSelectionRevision } from '../../../services/selection-revision-client'
import type { SelectionRevisionOperation } from '../../../shared/selection-revision'
import { searchMentionTargets, searchSlashCommands, type MentionTarget, type SlashCommand } from '../../../services/agent/intent-router'
import AgentPopover from './AgentPopover'
import MentionMenu from './MentionMenu'
import SlashCommandMenu from './SlashCommandMenu'
import './agent-workbench.css'

interface Props {
  chapter?: number | null
  onOpenThread?: () => void
  compact?: boolean
}

type Menu = 'add' | 'mode' | 'model' | null

export default function AgentInputBox({ chapter, onOpenThread, compact }: Props) {
  const { t } = useTranslation('panels')
  const projectPath = useProjectStore(state => state.currentProject?.path)
  const projectLoading = useProjectStore(state => state.loading)
  const pendingSelection = useSelectionRevision(state => state.attachment)
  const selection = pendingSelection?.projectPath === projectPath ? pendingSelection : null
  const [selectionMode, setSelectionMode] = useState<{ target: NonNullable<typeof selection>; operation: SelectionRevisionOperation }>()
  const selectionOperation = selectionMode?.target === selection ? selectionMode.operation : 'replace'
  const [selectionBusy, setSelectionBusy] = useState(false)
  const [selectionFailure, setSelectionFailure] = useState<{ target: NonNullable<typeof selection>; message: string }>()
  const selectionError = selectionFailure?.target === selection ? selectionFailure.message : ''
  const selectionRequest = useRef<AbortController | null>(null)
  const [noteTarget, setNoteTarget] = useState<{ path: string; threadId: string | null; chapter: number }>()
  const activeId = useAgentStore(state => state.activeConversationId)
  const noteChapter = noteTarget?.path === projectPath && noteTarget?.threadId === activeId ? noteTarget.chapter : undefined
  const scope = noteChapter ?? chapter
  const threadId = useAgentStore(state => state.getComposerConversation(scope)?.id)
  const threadChapter = useAgentStore(state => state.getComposerConversation(scope)?.chapterNumber)
  const status = useAgentStore(state => state.getComposerConversation(scope)?.status)
  const queued = useAgentStore(state => !!threadId && !!state.queuedByThread[threadId])
  const mode = useAgentStore(state => state.getComposerConversation(scope)?.mode ?? state.defaultMode)
  const modelOverride = useAgentStore(state => state.getComposerConversation(scope)?.modelId)
  const models = useLLMStore(state => state.models)
  const defaultModelId = useLLMStore(state => state.defaultModelId)
  const toolsReady = useAgentStore(state => state.initializeTools)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [menu, setMenu] = useState<Menu>(null)
  const [suppressCompletions, setSuppressCompletions] = useState(false)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const modeButton = useRef<HTMLButtonElement>(null)
  const modelButton = useRef<HTMLButtonElement>(null)
  const draftKey = composerKey(projectPath, scope, threadId)
  const unsentKey = composerKey(projectPath, scope ?? threadChapter, undefined)
  const input = drafts[draftKey] ?? drafts[unsentKey] ?? ''
  const running = status === 'running' || status === 'waiting_approval'
  const busy = running || status === 'queued'
  const displayedChapter = scope === null ? undefined : scope ?? threadChapter
  const chatModels = models.filter(model => !model.purposes.length || model.purposes.some(purpose => purpose !== 'embedding' && purpose !== 'image'))
  const model = models.find(item => item.id === (modelOverride ?? defaultModelId))
  const projectReady = !!projectPath && !projectLoading
  const slashQuery = !selection && !menu && !suppressCompletions && input.match(/^\/([^\s]*)$/)?.[1]
  const mentionQuery = !selection && !menu && !suppressCompletions && input.match(/(?:^|\s)@([^\s@]*)$/)?.[1]
  const showSlash = typeof slashQuery === 'string' && searchSlashCommands(slashQuery).length > 0
  const showMention = typeof mentionQuery === 'string' && searchMentionTargets(mentionQuery).length > 0

  useEffect(() => { toolsReady() }, [toolsReady])
  useEffect(() => { if (selection) textarea.current?.focus() }, [selection])
  useEffect(() => () => selectionRequest.current?.abort(), [])
  useEffect(() => globalEventBus.on('COMPOSE_NOTE', note => {
    if (note.projectPath !== projectPath || !note.text.trim()) return
    const state = useAgentStore.getState()
    if (note.conversationId !== null && state.getActiveConversation()?.id !== note.conversationId) return
    const targetChapter = note.chapterNumber ?? scope
    const target = note.chapterNumber !== undefined
      ? state.getComposerConversation(note.chapterNumber)
      : note.conversationId ? state.getActiveConversation() : state.getComposerConversation(targetChapter)
    const nextScope = note.chapterNumber ?? target?.chapterNumber ?? targetChapter
    if (typeof nextScope === 'number') {
      setNoteTarget({ path: note.projectPath, threadId: activeId, chapter: nextScope })
    }
    const key = composerKey(projectPath, nextScope, target?.id)
    setDrafts(current => ({ ...current, [key]: [current[key], note.text.trim()].filter(Boolean).join('\n\n') }))
    setMenu(null)
    setSuppressCompletions(true)
    requestAnimationFrame(() => textarea.current?.focus())
  }), [activeId, projectPath, scope])

  const setInput = (value: string) => {
    setSuppressCompletions(false)
    setDrafts(current => {
      const next = { ...current, [draftKey]: value }
      if (unsentKey !== draftKey && current[draftKey] === undefined) delete next[unsentKey]
      return next
    })
  }

  const fill = (value: string) => {
    setMenu(null)
    setInput(value)
    requestAnimationFrame(() => textarea.current?.focus())
  }

  const send = (value = input) => {
    if (!value.trim() || queued || selectionRequest.current || !projectReady || useProjectStore.getState().loading) return
    if (selection) {
      if (busy || value.trim().length > 2000) return
      const controller = new AbortController()
      selectionRequest.current = controller
      setSelectionBusy(true)
      setSelectionFailure(undefined)
      setMenu(null)
      void submitSelectionRevision(selection, selectionOperation, value.trim(), { modelId: model?.id, signal: controller.signal })
        .then(() => setInput(''), cause => {
          if (!controller.signal.aborted) setSelectionFailure({ target: selection, message: cause instanceof Error ? cause.message : String(cause) })
        }).finally(() => {
          selectionRequest.current = null
          setSelectionBusy(false)
        })
      return
    }
    if (busy && /^\/clear(?:\s|$)/.test(value.trim())) return
    const state = useAgentStore.getState()
    void state.sendMessage(value, scope)
    setInput('')
    setNoteTarget(undefined)
    setMenu(null)
    onOpenThread?.()
  }

  const configure = (apply: () => void) => {
    setMenu(null)
    const state = useAgentStore.getState()
    const target = state.getComposerConversation(scope)
    if (target) state.selectConversation(target.id)
    else if (scope !== undefined) state.createConversation(scope ?? undefined)
    apply()
    preserveDraft(state.getActiveConversation()?.id)
  }

  const preserveDraft = (id?: string) => {
    if (!id || !input) return
    const nextKey = composerKey(projectPath, scope, id)
    if (nextKey !== draftKey) setDrafts(current => ({ ...current, [nextKey]: input, [draftKey]: '' }))
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      setSuppressCompletions(true)
      setMenu(null)
    }
    if (event.key === 'Enter' && !event.shiftKey && !showSlash && !showMention) {
      event.preventDefault()
      send()
    }
  }

  const handleSlash = (command: SlashCommand) => {
    if (command.source === 'skill') fill('/' + command.name + ' ')
    else if (queued || (busy && command.name === 'clear')) fill('/' + command.name)
    else send('/' + command.name)
    setSuppressCompletions(true)
  }

  const handleMention = (target: MentionTarget) => {
    fill(input.slice(0, input.lastIndexOf('@')) + '@' + target.displayName + ' ')
    setSuppressCompletions(true)
  }

  const toggleMenu = (next: Menu) => {
    setSuppressCompletions(true)
    setMenu(menu === next ? null : next)
  }
  const closeMenu = () => setMenu(null)
  const closeCompletions = () => setSuppressCompletions(true)
  const stop = (queuedOnly = false) => {
    if (threadId) void useAgentStore.getState().cancelGeneration(threadId, queuedOnly)
  }
  const label = displayedChapter === undefined ? t('agentThread.book') : t('agentThread.chapter', { chapter: displayedChapter })

  return (
    <section className={'agent-composer' + (compact ? ' agent-composer--compact' : '')} data-tour="agent-input" aria-label={t('agentThread.assistant')}>
      <div className="agent-composer-head">
        <span className="agent-composer-scope" title={t('agentThread.scope')}>
          {displayedChapter === undefined ? <BookOpen size={13} /> : <FileText size={13} />}
          {label}
        </span>
        {busy && <span className={'agent-composer-status agent-composer-status--' + status} role="status">{t('agentThread.' + status)}</span>}
        {running && queued && <button type="button" className="agent-composer-control agent-composer-pending"
          title={t('agentThread.cancelQueued')} aria-label={t('agentThread.cancelQueued')}
          onClick={() => stop(true)}>{t('agentThread.nextQueued')}</button>}
        {onOpenThread && <button
          type="button" className="agent-composer-control agent-composer-open" title={t('agentThread.openThread')}
          aria-label={t('agentThread.openThread')} onClick={() => {
            const state = useAgentStore.getState()
            const target = state.getComposerConversation(scope)
            if (target) state.selectConversation(target.id)
            else if (typeof scope === 'number') state.openChapterConversation(scope)
            preserveDraft(state.getActiveConversation()?.id)
            onOpenThread()
          }}
        ><MessageSquare size={14} /></button>}
      </div>
      {selection && <div className="flex min-w-0 flex-wrap items-center gap-2 px-2 pb-1.5 text-xs">
        <span className="min-w-0 flex-1 truncate" title={`${selection.bookName} · ${selection.title} · #${selection.draftId}\n${selection.range.text}`}>
          {selection.bookName} · {t('agentThread.selectionChip', { title: selection.title, excerpt: selection.range.text.slice(0, 34) })}
        </span>
        <select className="rounded border border-[var(--color-border)] bg-[var(--color-panel)]" disabled={selectionBusy}
          aria-label={t('selectionEdit.position', { ns: 'editors' })} value={selectionOperation}
          onChange={e => setSelectionMode({ target: selection, operation: e.currentTarget.value as SelectionRevisionOperation })}>
          {(['replace', 'before', 'after'] as const).map(operation =>
            <option key={operation} value={operation}>{t(`selectionEdit.${operation}`, { ns: 'editors' })}</option>)}
        </select>
        <button type="button" className="agent-composer-control" title={t('agentThread.detachSelection')}
          aria-label={t('agentThread.detachSelection')} disabled={selectionBusy}
          onClick={() => useSelectionRevision.setState({ attachment: null })}><X size={13} /></button>
      </div>}
      {selection && selectionError && <p className="px-2 text-xs text-[var(--color-error)]" role="alert">{selectionError}</p>}
      {showSlash && <AgentPopover anchor={textarea} onClose={closeCompletions}>
        <SlashCommandMenu query={slashQuery} onSelect={handleSlash} onClose={closeCompletions} />
      </AgentPopover>}
      {showMention && <AgentPopover anchor={textarea} onClose={closeCompletions}>
        <MentionMenu query={mentionQuery} onSelect={handleMention} onClose={closeCompletions} />
      </AgentPopover>}
      <textarea
        ref={textarea} value={input} onChange={event => setInput(event.target.value)} onKeyDown={handleKeyDown}
        placeholder={t(!projectReady ? 'agentThread.noProject' : selection ? 'agentThread.selectionPlaceholder' : 'agentThread.placeholder')}
        disabled={!projectReady || selectionBusy} maxLength={selection ? 2000 : undefined}
        aria-label={t('agentThread.placeholder')} rows={1}
      />
      <div className="agent-composer-toolbar">
        <button type="button" ref={addButton} className="agent-composer-control agent-composer-icon"
          title={t('agent.addContext')} aria-label={t('agent.addContext')} aria-expanded={menu === 'add'}
          disabled={!projectReady || !!selection} onClick={() => toggleMenu('add')}><Plus size={17} /></button>
        {menu === 'add' && <AgentPopover anchor={addButton} onClose={closeMenu}>
          <div className="agent-composer-menu">
            <p>{t('agent.addContext')}</p>
            <MenuChoice title={t('agentThread.reference')} icon={<AtSign size={15} />} onClick={() => fill(input ? input.trimEnd() + ' @' : '@')} />
            <MenuChoice title={t('agentThread.skills')} icon={<ListChecks size={15} />} onClick={() => fill('/')} />
            {displayedChapter !== undefined && <div className="agent-composer-menu-divider">
              {(['review', 'outline', 'draft'] as const).map(action => <MenuChoice key={action}
                title={t('agentThread.' + action + 'Action')} onClick={() => fill(t('agentThread.' + action + 'Prompt'))}
              />)}
            </div>}
          </div>
        </AgentPopover>}
        <button type="button" ref={modeButton} className="agent-composer-control"
          aria-label={t('agent.dialogMode')} aria-expanded={menu === 'mode'} disabled={!projectReady}
          onClick={() => toggleMenu('mode')}>
          {t(mode === 'planning' ? 'agent.modeDeep' : 'agent.modeFast')} <ChevronDown size={12} />
        </button>
        {menu === 'mode' && <AgentPopover anchor={modeButton} onClose={closeMenu}>
          <div className="agent-composer-menu">
            <p>{t('agent.dialogMode')}</p>
            {(['planning', 'fast'] as AgentMode[]).map(option => <MenuChoice key={option}
              title={t(option === 'planning' ? 'agent.deepMode' : 'agent.fastMode')}
              description={t(option === 'planning' ? 'agent.deepModeDesc' : 'agent.fastModeDesc')}
              selected={mode === option} onClick={() => configure(() => useAgentStore.getState().setMode(option))}
            />)}
          </div>
        </AgentPopover>}
        <button type="button" ref={modelButton} className="agent-composer-control agent-composer-model"
          title={model?.name ?? t('agent.selectModel')} aria-label={t('agent.selectModel')}
          aria-expanded={menu === 'model'} disabled={!projectReady} onClick={() => toggleMenu('model')}>
          <span>{model?.name ?? t('agent.noModelConfigured')}</span> <ChevronDown size={12} />
        </button>
        {menu === 'model' && <AgentPopover anchor={modelButton} onClose={closeMenu}>
          <div className="agent-composer-menu">
            <p>{t('agent.selectModel')}</p>
            {chatModels.length === 0 && <p>{t('agent.configureModelFirst')}</p>}
            {chatModels.map(option => <MenuChoice key={option.id} title={option.name} description={option.provider}
              selected={model?.id === option.id} onClick={() => configure(() => useAgentStore.getState().setModelId(option.id))} />)}
          </div>
        </AgentPopover>}
        <div className="agent-composer-spacer" />
        {(busy || selectionBusy) && <button type="button" className="agent-composer-stop"
          aria-label={t(!selectionBusy && status === 'queued' ? 'agentThread.cancelQueued' : 'agentThread.stop')}
          title={t(!selectionBusy && status === 'queued' ? 'agentThread.cancelQueued' : 'agentThread.stop')}
          onClick={() => { if (selectionBusy) selectionRequest.current?.abort(); else stop() }}><Square size={10} fill="currentColor" /></button>}
        <button type="button" className="agent-composer-send" disabled={queued || !input.trim() || !projectReady || selectionBusy || (!!selection && (busy || input.trim().length > 2000))}
          aria-label={t(running ? 'agentThread.queueNext' : 'agent.sendMessage')}
          title={t(running ? 'agentThread.queueNext' : 'agent.sendMessage')}
          onClick={() => send()}>
          <ArrowUp size={17} strokeWidth={2.4} />
        </button>
      </div>
    </section>
  )
}

function composerKey(path: string | undefined, scope: number | null | undefined, threadId: string | undefined) {
  return JSON.stringify([path, threadId ?? scope ?? ''])
}

function MenuChoice({ title, description, icon, selected, onClick }: {
  title: string; description?: string; icon?: ReactNode; selected?: boolean; onClick: () => void
}) {
  return <button type="button" className="agent-composer-choice" aria-pressed={selected} onClick={onClick}>
    {icon}
    <span><strong>{title}</strong>{description && <small>{description}</small>}</span>
  </button>
}
