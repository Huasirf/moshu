import { memo } from 'react'
import { AlertCircle, ClipboardCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { AgentEvent } from '../../../stores/agent-store'
import { useLayoutStore } from '../../../stores/layout-store'
import MarkdownContent from '../../ui/MarkdownContent'
import ToolCallBlock from './ToolCallBlock'
import ConfirmCard from './ConfirmCard'
import ArtifactCard from './ArtifactCard'
import '../../../styles/agent-tools.css'

function reviewChapters(result?: string): number[] {
  if (!result) return []
  try {
    const value = JSON.parse(result)
    if (!Array.isArray(value?.reports)) return []
    return [...new Set<number>(value.reports.flatMap((report: { chapter?: number }) =>
      Number.isSafeInteger(report?.chapter) && Number(report.chapter) > 0 ? [Number(report.chapter)] : [],
    ))]
  } catch {
    return []
  }
}

function AgentMessage({ event, details }: { event: AgentEvent; details: Set<string> }) {
  const { t } = useTranslation('panels')
  switch (event.type) {
    case 'user':
      return <div className="agent-event agent-event-user">
        {event.queued && <small>{t('agentThread.queued')}</small>}
        <p>{event.content}</p>
      </div>
    case 'assistant':
      return <div className="agent-event agent-event-assistant"><MarkdownContent content={event.content} /></div>
    case 'error':
      return <div className="agent-event agent-event-error" role="status"><AlertCircle size={15} /><span>{event.content}</span></div>
    case 'approval':
      return <div className="agent-event agent-event-approval"><ConfirmCard toolCall={event.toolCall} /></div>
    case 'artifact':
      return <div className="agent-event agent-event-artifact"><ArtifactCard artifact={event.artifact} /></div>
    case 'tool': {
      const chapters = event.toolCall.toolName === 'review_chapters' ? reviewChapters(event.toolCall.result) : []
      return <div className="agent-event agent-event-tool">
        <ToolCallBlock toolCall={event.toolCall} initiallyExpanded={details.has(event.id)} onExpandedChange={open => {
          if (open) details.add(event.id)
          else details.delete(event.id)
        }} />
        {chapters.length > 0 && <div className="agent-event-review">
          <ClipboardCheck size={15} />
          <span>{t('agentThread.reviewReady')}</span>
          {chapters.map(chapter => <button key={chapter} type="button"
            onClick={() => useLayoutStore.getState().openReference('review', chapter)}>
            {t('agentThread.chapter', { chapter })}
          </button>)}
        </div>}
      </div>
    }
  }
}

export default memo(AgentMessage)
