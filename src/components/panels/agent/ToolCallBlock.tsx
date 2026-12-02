/**
 * ToolCallBlock — Tool 调用可视化区块
 *
 * 显示 Agent 调用的每个 Tool：
 * - 折叠的头部：Tool 名称 + 来源徽章 + 状态指示
 * - 展开的主体：参数 JSON + 执行结果
 *
 * 参考 Cursor/Antigravity 的 tool-use 可视化设计。
 */
import { useState } from 'react'
import {
  Wrench,
  ChevronRight,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ToolCallInfo } from '../../../services/agent/agent-engine'
import { validateMutationPlan, type MutationPlan } from '../../../shared/mutation-plan'

interface Props {
  toolCall: ToolCallInfo
  initiallyExpanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
}

/** 状态图标映射 */
function StatusIcon({ status }: { status: ToolCallInfo['status'] }) {
  switch (status) {
    case 'completed':
      return <CheckCircle2 size={13} className="tool-call-status completed" />
    case 'failed':
      return <XCircle size={13} className="tool-call-status failed" />
    case 'running':
      return <Loader2 size={13} className="tool-call-status running tool-spinner" />
    case 'waiting_confirm':
      return <AlertTriangle size={13} className="tool-call-status waiting_confirm tool-pulse" />
    case 'pending':
    default:
      return <Loader2 size={13} className="tool-call-status running" style={{ opacity: 0.3 }} />
  }
}

/** 状态文字 */
function statusLabel(status: ToolCallInfo['status'], t: (key: string) => string): string {
  switch (status) {
    case 'completed': return t('toolCall.completed')
    case 'failed': return t('toolCall.failed')
    case 'running': return t('toolCall.running')
    case 'waiting_confirm': return t('toolCall.waitingConfirm')
    case 'pending': return t('toolCall.pending')
    default: return ''
  }
}

export default function ToolCallBlock({ toolCall, initiallyExpanded = false, onExpandedChange }: Props) {
  const { t } = useTranslation('panels')
  const [expanded, setExpanded] = useState(initiallyExpanded)
  const { toolName, arguments: args, status, result, error, source } = toolCall
  const plan = expanded && toolName === 'apply_mutation_plan' ? committedPlan(toolCall) : null

  return (
    <div className="tool-call-block">
      {/* 折叠头部 */}
      <button type="button" className="tool-call-header w-full text-left" aria-expanded={expanded} onClick={() => {
        setExpanded(!expanded)
        onExpandedChange?.(!expanded)
      }}>
        <span className="tool-call-icon">
          <Wrench size={12} style={{ color: 'var(--color-text-muted)' }} />
        </span>

        <span className="tool-call-name" title={toolName}>{source === 'builtin'
          ? t('toolNames.' + toolName, { defaultValue: toolCall.displayName ?? toolName })
          : toolCall.displayName ?? toolName}</span>

        {/* 来源徽章 */}
        {source && source !== 'builtin' && (
          <span className={`tool-call-source-badge ${source}`}>
            {source === 'mcp' ? 'MCP' : 'Skill'}
          </span>
        )}

        {/* 状态 */}
        <span className="tool-call-status" style={{ marginLeft: 'auto' }}>
          <StatusIcon status={status} />
          <span>{statusLabel(status, t)}</span>
        </span>

        {/* 展开箭头 */}
        <ChevronRight
          size={12}
          className={`tool-call-arrow ${expanded ? 'expanded' : ''}`}
        />
      </button>

      {/* 展开区域 */}
      {expanded && (
        <div className="tool-call-body">
          {plan && <div className="agent-plan-result">
            <strong>{plan.intent}</strong>
            <ol>
              {plan.steps.map(step => {
                const outcome = stepOutcome(toolCall, step.id)
                return <li key={step.id}>
                  {outcome === 'applied' ? <CheckCircle2 size={13} /> : <span className="agent-plan-step-unapplied" />}
                  <span>{step.title}</span>
                  <small>{t('agentThread.planStep.' + outcome)}</small>
                </li>
              })}
            </ol>
          </div>}
          {/* 参数 */}
          {!plan && Object.keys(args).length > 0 && (
            <div className="tool-call-params">
              {JSON.stringify(args, null, 2)}
            </div>
          )}

          {/* 结果 */}
          {result && (
            <div className="tool-call-result" style={{ position: 'relative' }}>
              {result}
              <button
                onClick={() => navigator.clipboard.writeText(result).catch(() => {})}
                className="absolute top-1 right-1 text-[0.65rem] px-1.5 py-0.5 rounded transition-opacity opacity-0 hover:opacity-100"
                style={{
                  backgroundColor: 'var(--color-hover)',
                  color: 'var(--color-text-secondary)',
                  border: '1px solid var(--color-border)',
                }}
                title={t('toolCall.copyResult')}
              >
                {t('toolCall.copy')}
              </button>
            </div>
          )}

          {/* 错误 */}
          {error && (
            <div className="tool-call-result" style={{ color: '#ef4444' }}>
              ❌ {error}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function committedPlan(toolCall: ToolCallInfo): MutationPlan | null {
  const input = toolCall.arguments.plan ?? toolCall.arguments
  return validateMutationPlan(input).valid ? input as MutationPlan : null
}

function stepOutcome(toolCall: ToolCallInfo, stepId: string): 'applied' | 'skipped' | 'notApplied' {
  if (toolCall.status !== 'completed') return 'notApplied'
  if (toolCall.planSteps) return toolCall.planSteps.find(step => step.stepId === stepId)?.status ?? 'notApplied'
  // Earlier journal entries only contain the author's selected steps.
  const skipped = toolCall.arguments.skipStepIds
  return Array.isArray(skipped) && skipped.includes(stepId) ? 'skipped' : 'applied'
}
