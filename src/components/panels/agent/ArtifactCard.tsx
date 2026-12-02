/**
 * ArtifactCard — 产物卡片
 *
 * 当 Agent 创建/修改文件或触发工作流时，
 * 显示可点击的产物卡片，用户可直接跳转到对应资源。
 */
import { FileText, FolderOpen, Play, ExternalLink } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ToolArtifact } from '../../../services/agent/tool-registry'
import { useEditorStore } from '../../../stores/editor-store'
import { ipc } from '../../../services/ipc-client'
import { useAgentStore } from '../../../stores/agent-store'
import { useProjectStore } from '../../../stores/project-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { toast } from '../../ui/Toast'
import ChapterExpansionCard from './ChapterExpansionCard'

interface Props {
  artifact: ToolArtifact
}

/** 根据产物类型选择图标 */
function ArtifactIcon({ type }: { type: ToolArtifact['type'] }) {
  switch (type) {
    case 'file_created':
      return <FileText size={13} />
    case 'file_modified':
      return <FolderOpen size={13} />
    case 'workflow_started':
      return <Play size={13} />
    case 'tab_opened':
      return <ExternalLink size={13} />
    default:
      return <FileText size={13} />
  }
}

/** 产物类型标签 */
function typeLabel(type: ToolArtifact['type'], t: (key: string) => string): string {
  switch (type) {
    case 'file_created': return t('artifact.fileCreated')
    case 'file_modified': return t('artifact.fileModified')
    case 'workflow_started': return t('artifact.workflowStarted')
    case 'tab_opened': return t('artifact.tabOpened')
    default: return ''
  }
}

export default function ArtifactCard({ artifact }: Props) {
  const { t } = useTranslation('panels')
  const { type, name, path } = artifact

  if (type === 'chapter_expansion' && artifact.proposalId) {
    return <ChapterExpansionCard proposalId={artifact.proposalId} name={name} />
  }

  if (type === 'story_revision') return <button className="artifact-card w-full text-left" onClick={() => useAgentStore.getState().setShowStoryHistory(true)}><FileText size={14} /><span className="artifact-name">{name}</span><span className="artifact-type">{t('storyRevision.view')}</span></button>

  if (type === 'chapter_draft') {
    const { draftId, projectPath: artifactProjectPath } = artifact

    const openCandidateDraft = async () => {
      const { currentProject: project, loading } = useProjectStore.getState()
      if (!project || loading || project.path !== artifactProjectPath) {
        toast.error(t('artifact.draftProjectMismatch'))
        return
      }
      if (typeof draftId !== 'number' || !Number.isSafeInteger(draftId) || draftId < 1) {
        toast.error(t('artifact.draftNotFound'))
        return
      }

      try {
        const draft = await ipc.invoke('db:draft-get-full', draftId, artifactProjectPath)
        const projectState = useProjectStore.getState()
        if (
          projectState.loading ||
          !projectState.currentProject ||
          projectState.currentProject.path !== artifactProjectPath
        ) {
          toast.error(t('artifact.draftProjectBusy'))
          return
        }

        const draftPath = `moshu://draft/${draftId}`
        const manuscriptPath = `moshu://manuscript/${draftId}`
        const editorState = useEditorStore.getState()
        const existingTab = editorState.tabs.find(tab =>
          tab.type === 'chapter' && (tab.filePath === draftPath || tab.filePath === manuscriptPath)
        )
        if (existingTab) {
          editorState.setActiveTab(existingTab.id)
          useLayoutStore.getState().focusWorkspace(artifactProjectPath, null, 'document')
          return
        }

        if (!draft || typeof draft.content !== 'string' || !Number.isSafeInteger(draft.chapterNumber)) {
          toast.error(t('artifact.draftNotFound'))
          return
        }

        editorState.openFile({
          id: draftPath,
          name,
          type: 'chapter',
          filePath: draftPath,
          content: draft.content,
          chapterNumber: draft.chapterNumber,
        })
        useLayoutStore.getState().focusWorkspace(artifactProjectPath, null, 'document')
      } catch (error) {
        toast.error(t('artifact.draftOpenFailed', {
          error: error instanceof Error ? error.message : String(error),
        }))
      }
    }

    return (
      <button type="button" className="artifact-card w-full text-left" onClick={openCandidateDraft}>
        <span className="artifact-icon">
          <FileText size={13} />
        </span>
        <span className="artifact-name">{name}</span>
        <span className="artifact-type">{t('artifact.chapterDraft')}</span>
      </button>
    )
  }

  const openFile = async () => {
    const project = useProjectStore.getState()
    const projectPath = project.currentProject?.path
    if (!path || !projectPath || project.loading) return
    try {
      const result = await ipc.invoke('fs:read-file', path)
      const current = useProjectStore.getState()
      if (current.loading || current.currentProject?.path !== projectPath) return
      if (!result.success) throw new Error(result.error || name)
      const existing = useEditorStore.getState().tabs.find(tab => tab.filePath === path)
      if (existing) useEditorStore.getState().setActiveTab(existing.id)
      else useEditorStore.getState().openFile({
        id: path, name, type: 'chapter', filePath: path, content: result.content,
      })
      useLayoutStore.getState().focusWorkspace(projectPath, null, 'document')
    } catch (error) {
      toast.error(t('artifact.draftOpenFailed', { error: error instanceof Error ? error.message : String(error) }))
    }
  }

  const card = <>
      <span className="artifact-icon">
        <ArtifactIcon type={type} />
      </span>
      <span className="artifact-name">{name}</span>
      <span className="artifact-type">{typeLabel(type, t)}</span>
  </>
  return path && (type === 'file_created' || type === 'file_modified' || type === 'tab_opened')
    ? <button type="button" className="artifact-card w-full text-left" onClick={() => void openFile()}>{card}</button>
    : <div className="artifact-card">{card}</div>
}
