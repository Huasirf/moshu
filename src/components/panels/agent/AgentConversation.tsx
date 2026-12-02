import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, Bot, ChevronLeft, Circle, LoaderCircle, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useAgentStore } from '../../../stores/agent-store'
import { useProjectStore } from '../../../stores/project-store'
import AgentMessage from './AgentMessage'
import AgentInputBox from './AgentInputBox'
import { formatRelativeTime } from '../../../utils/time'
import './agent-workbench.css'

interface ScrollPosition {
  top: number
  follow: boolean
  start: number
}

const savedScroll = new Map<string, ScrollPosition>()
const expandedEvents = new Set<string>()

export default function AgentConversation({ embedded = false }: { embedded?: boolean }) {
  const { t } = useTranslation('panels')
  const path = useProjectStore(state => state.currentProject?.path)
  const thread = useAgentStore(state => state.getActiveConversation())
  const showHistory = useAgentStore(state => state.showHistory)
  const events = thread?.events
  const status = thread?.status
  const id = thread?.id

  return <div className="agent-thread">
    {showHistory ? <AgentHistoryPanel /> : events?.length && id ? (
      <EventStream key={id} threadId={id} />
    ) : <div className="agent-thread-empty">
      <div className="agent-thread-empty-mark"><Bot size={22} strokeWidth={1.5} /></div>
      <h2>{t('agentThread.emptyTitle')}</h2>
      <p>{t(path ? (thread?.chapterNumber ? 'agentThread.chapterHint' : 'agentThread.bookHint') : 'agentThread.noProject')}</p>
    </div>}
    {status === 'waiting_approval' && !showHistory && <div className="agent-thread-attention" role="status">
      <span className="agent-thread-dot agent-thread-dot--waiting_approval" />
      {t('agentThread.pauseOnApproval')}
    </div>}
    {!embedded && <div className="agent-thread-legacy-composer"><AgentInputBox /></div>}
  </div>
}

function EventStream({ threadId }: { threadId: string }) {
  const { t } = useTranslation('panels')
  const [initial] = useState(() => savedScroll.get(threadId))
  const scroll = useRef<HTMLDivElement>(null)
  const stream = useRef<HTMLDivElement>(null)
  const follow = useRef(initial?.follow ?? true)
  const [atBottom, setAtBottom] = useState(initial?.follow ?? true)
  const events = useAgentStore(state => state.getActiveConversation()?.events)
  const status = useAgentStore(state => state.getActiveConversation()?.status)
  const [visibleStart, setVisibleStart] = useState(Math.min(initial?.start ?? Infinity, Math.max(0, (events?.length ?? 0) - 100)))
  const beforeReveal = useRef<{ height: number; top: number }>(null)
  useLayoutEffect(() => {
    const area = scroll.current
    const content = stream.current
    if (!area || !content) return
    let restored = false
    const resize = () => {
      if (!area.clientHeight) return
      if (follow.current) area.scrollTop = area.scrollHeight
      else if (!restored) area.scrollTop = initial?.top ?? 0
      restored = true
    }
    resize()
    const observe = new ResizeObserver(resize)
    observe.observe(content)
    observe.observe(area)
    return () => { observe.disconnect() }
  }, [initial])

  useLayoutEffect(() => {
    const area = scroll.current
    if (area?.clientHeight && beforeReveal.current) {
      const previous = beforeReveal.current
      beforeReveal.current = null
      area.scrollTop = previous.top + area.scrollHeight - previous.height
    }
    if (area?.clientHeight && follow.current) area.scrollTop = area.scrollHeight
  }, [events, status, visibleStart])

  const trackScroll = () => {
    const area = scroll.current
    if (!area?.clientHeight) return
    const atEnd = area.scrollHeight - area.scrollTop - area.clientHeight < 56
    follow.current = atEnd
    setAtBottom(atEnd)
    savedScroll.set(threadId, { top: area.scrollTop, follow: atEnd, start: visibleStart })
  }

  const jump = () => {
    const area = scroll.current
    if (!area) return
    follow.current = true
    area.scrollTop = area.scrollHeight
    trackScroll()
  }

  return <div className="agent-stream-wrap">
    <div ref={scroll} onScroll={trackScroll} className="agent-stream-scroll"
      tabIndex={0} aria-label={t('agentThread.openThread')}>
      <div ref={stream} className="agent-stream-content">
        {visibleStart > 0 && <button type="button" className="agent-thread-load" onClick={() => {
          const area = scroll.current
          if (area) beforeReveal.current = { height: area.scrollHeight, top: area.scrollTop }
          setVisibleStart(Math.max(0, visibleStart - 100))
        }}>{t('agentThread.olderEvents')}</button>}
        {events?.slice(visibleStart).map(event => <AgentMessage key={event.id} event={event} details={expandedEvents} />)}
        {(status === 'running' || status === 'queued') && <div className="agent-thread-running" role="status">
          {status === 'running' ? <LoaderCircle size={14} className="tool-spinner" /> : <Circle size={12} />}
          {t('agentThread.' + status)}
        </div>}
      </div>
    </div>
    {!atBottom && <button type="button" className="agent-stream-jump" onClick={jump}>
      <ArrowDown size={14} />{t('agentConversation.scrollToBottom')}
    </button>}
  </div>
}

function AgentHistoryPanel() {
  const { t } = useTranslation('panels')
  const conversations = useAgentStore(state => state.conversations)
  const activeId = useAgentStore(state => state.activeConversationId)
  const path = useProjectStore(state => state.currentProject?.path)
  const current = conversations.filter(thread => thread.projectPath === path).sort((a, b) => b.updatedAt - a.updatedAt)
  return <div className="agent-thread-history">
    <header>
      <button type="button" onClick={() => useAgentStore.getState().setShowHistory(false)}
        aria-label={t('agentConversation.close')}><ChevronLeft size={16} /></button>
      <strong>{t('agentConversation.allConversations')}</strong>
    </header>
    {current.length ? <ul>
      {current.map(thread => <li key={thread.id}>
        <button type="button" className="agent-history-title" aria-current={activeId === thread.id ? 'true' : undefined}
          onClick={() => useAgentStore.getState().selectConversation(thread.id)}>
          <span>{thread.title}</span><small>{formatRelativeTime(thread.updatedAt)}</small>
        </button>
        <button type="button" title={t('agentConversation.deleteConversation')} aria-label={t('agentConversation.deleteConversation')}
          disabled={thread.status === 'queued' || thread.status === 'running' || thread.status === 'waiting_approval'}
          onClick={() => useAgentStore.getState().deleteConversation(thread.id)}><Trash2 size={13} /></button>
      </li>)}
    </ul> : <p>{t('agentConversation.noConversations')}</p>}
  </div>
}
