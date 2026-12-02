import { useEffect, useRef } from 'react'
import { BookOpen, Check, ChevronRight, CircleDot, Monitor, PanelLeft, PanelRight, SquareTerminal, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useProjectStore } from '../../stores/project-store'
import { useAgentStore } from '../../stores/agent-store'
import { useThemeStore } from '../../stores/theme-store'
import { useEditorStore } from '../../stores/editor-store'
import { useLayoutStore } from '../../stores/layout-store'
import { useWorkflowStore } from '../../stores/workflow-store'
import { useOnboardingStore } from '../../stores/onboarding-store'

const isMac = navigator.userAgent.includes('Mac')

interface TitleBarProps {
  navigationOpen: boolean
  onToggleNavigation: () => void
  onOpenThread: () => void
}

export default function TitleBar({ navigationOpen, onToggleNavigation, onOpenThread }: TitleBarProps) {
  const { t } = useTranslation('layout')
  const project = useProjectStore(s => s.currentProject)
  const mode = useLayoutStore(s => s.workspaceMode)
  const inspectorOpen = useLayoutStore(s => s.inspectorOpen)
  const setInspectorOpen = useLayoutStore(s => s.setInspectorOpen)
  const terminalOpen = useLayoutStore(s => s.bottomPanelOpen)
  const consoleTab = useLayoutStore(s => s.bottomTab)
  const approval = useAgentStore(s => s.conversations.find(c => c.projectPath === project?.path && s.pendingApprovals[c.id] > 0)?.id)
  const pendingCount = useAgentStore(s => s.conversations.reduce((n, c) => n + (c.projectPath === project?.path ? s.pendingApprovals[c.id] ?? 0 : 0), 0))
  const threadTitle = useAgentStore(s => s.getActiveConversation()?.title)
  const documentTitle = useEditorStore(s => s.tabs.find(tab => tab.id === s.activeTabId)?.name)
  const dirty = useEditorStore(s => s.tabs.some(tab => tab.dirty))
  const activeCount = useWorkflowStore(s => s.activeRuns.length)
  const { zoomIn, zoomOut, zoomReset } = useThemeStore()
  const consoleMenu = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    const closeMenuOutside = (e: PointerEvent) => {
      if (consoleMenu.current?.open && e.target instanceof Node && !consoleMenu.current.contains(e.target)) {
        consoleMenu.current.open = false
      }
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && consoleMenu.current?.open) {
        consoleMenu.current.open = false
        consoleMenu.current.querySelector('summary')?.focus()
        e.preventDefault()
        return
      }
      if ((!e.metaKey && !e.ctrlKey) || e.altKey || e.isComposing) return
      if (e.key === '=' || e.key === '+') zoomIn()
      else if (e.key === '-') zoomOut()
      else if (e.key === '0') zoomReset()
      else if (!e.shiftKey && e.key.toLowerCase() === 'j') {
        const state = useLayoutStore.getState()
        if (state.bottomPanelOpen) state.toggleBottomPanel()
        else state.openBottomTab('log')
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', handleKey)
    window.addEventListener('pointerdown', closeMenuOutside)
    return () => {
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('pointerdown', closeMenuOutside)
    }
  }, [zoomIn, zoomOut, zoomReset])
  const location = mode === 'thread' ? threadTitle : documentTitle
  const pendingLabel = t('workbenchFrame.pending', { count: pendingCount })
  const activityLabel = activeCount ? t('workbenchFrame.workflowActivity', { count: activeCount }) : t('workbenchFrame.openConsole')

  return (
    <header className="workbench-titlebar" data-mac={isMac || undefined}>
      <button type="button" className="workbench-icon" aria-pressed={navigationOpen}
        aria-label={t('workbenchFrame.books')} title={t('workbenchFrame.books')} onClick={onToggleNavigation}>
        <PanelLeft size={17} />
      </button>
      <div className="workbench-location">
        <BookOpen size={15} aria-hidden="true" />
        <span title={project?.name}>{project?.name ?? '墨枢'}</span>
        {location && <><ChevronRight size={13} aria-hidden="true" /><span title={location}>{location}</span></>}
        {dirty && <span className="workbench-unsaved" title={t('workbenchFrame.unsaved')} aria-label={t('workbenchFrame.unsaved')} />}
      </div>
      {project && <span className="workbench-local" title={t('workbenchFrame.localHint')}><Monitor size={13} />{t('workbenchFrame.local')}</span>}
      <div className="workbench-title-actions">
        {!!approval && <button className="workbench-approval-chip" title={pendingLabel} aria-label={pendingLabel} onClick={() => {
          useAgentStore.getState().selectConversation(approval)
          onOpenThread()
        }}><CircleDot size={14} /><span>{pendingLabel}</span></button>}
        <button className="workbench-icon workbench-guide" title={t('featureTour.label')} aria-label={t('featureTour.label')}
          data-tour="guide-entry" onClick={() => useOnboardingStore.getState().start()}><Sparkles size={16} /></button>
        <details ref={consoleMenu} className="workbench-console-trigger">
          <summary className="workbench-icon" aria-label={activityLabel} title={activityLabel + (isMac ? ' (⌘J)' : ' (Ctrl+J)')} data-active={terminalOpen || activeCount > 0 || undefined}>
            <SquareTerminal size={17} />{activeCount > 0 && <i className="workbench-task-dot" />}
          </summary>
          <div className="workbench-console-menu">
            {(['tasks', 'log', 'models'] as const).map(tab => <button key={tab} onClick={() => {
              useLayoutStore.getState().openBottomTab(tab)
              if (consoleMenu.current) consoleMenu.current.open = false
            }}>{t('bottomPanel.tabs.' + tab, { ns: 'panels' })}
              {terminalOpen && consoleTab === tab && <Check size={13} />}</button>)}
            <button onClick={() => {
              useLayoutStore.getState().openRightPanel('ai-output')
              if (consoleMenu.current) consoleMenu.current.open = false
            }}>{t('aiPanel.aiOutput', { ns: 'panels' })}</button>
            {terminalOpen && <button onClick={() => {
              useLayoutStore.getState().toggleBottomPanel()
              if (consoleMenu.current) consoleMenu.current.open = false
            }}>{t('workbenchFrame.close')}</button>}
          </div>
        </details>
        <button type="button" className="workbench-icon" aria-pressed={inspectorOpen} disabled={!project}
          aria-label={t(inspectorOpen ? 'workbenchFrame.hideInspector' : 'workbenchFrame.revealInspector')}
          title={t(inspectorOpen ? 'workbenchFrame.hideInspector' : 'workbenchFrame.revealInspector')}
          onClick={() => setInspectorOpen(!inspectorOpen)}><PanelRight size={17} /></button>
      </div>
    </header>
  )
}
