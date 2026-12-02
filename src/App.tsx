import { useEffect } from 'react'
import i18n from './i18n'
import { useThemeStore } from './stores/theme-store'
import { useLayoutStore } from './stores/layout-store'
import { useLLMStore } from './stores/llm-store'
import { useProjectStore } from './stores/project-store'
import { useMCPStore } from './stores/mcp-store'
import { useWorkflowStore } from './stores/workflow-store'
import { ipc } from './services/ipc-client'
import WritingWorkbench from './components/layout/WritingWorkbench'
import NewProjectDialog from './components/dialogs/NewProjectDialog'
import ImportNovelDialog from './components/dialogs/ImportNovelDialog'
import ChapterCreationDialog from './components/dialogs/ChapterCreationDialog'
import BatchGenerateDialog from './components/dialogs/BatchGenerateDialog'
import AssetProposalDialog from './components/dialogs/AssetProposalDialog'
import ExportDialog from './components/dialogs/ExportDialog'
import SettingsModal from './components/settings/SettingsModal'
import { actionToast } from './components/ui/ActionToast'
import { globalEventBus } from './shared/event-bus'
import FeatureTour from './components/onboarding/FeatureTour'
import { startEditorAutoSave } from './services/editor-autosave'

/**
 * 墨枢主应用组件
 * 工作区、书架和检查器共享命令与应用级对话框。
 */
export default function App() {
  const initTheme = useThemeStore((s) => s.initTheme)
  const settingsOpen = useLayoutStore(s => s.settingsOpen)
  const settingsStartSection = useLayoutStore(s => s.settingsStartSection)
  const closeSettings = useLayoutStore(s => s.closeSettings)
  const newProjectOpen = useLayoutStore(s => s.newProjectOpen)
  const closeNewProject = useLayoutStore(s => s.closeNewProject)
  const exportOpen = useLayoutStore(s => s.exportOpen)
  const closeExport = useLayoutStore(s => s.closeExport)
  const importNovelOpen = useLayoutStore(s => s.importNovelOpen)
  const closeImportNovel = useLayoutStore(s => s.closeImportNovel)
  const chapterCreationOpen = useLayoutStore(s => s.chapterCreationOpen)
  const chapterCreationPrefill = useLayoutStore(s => s.chapterCreationPrefill)
  const closeChapterCreation = useLayoutStore(s => s.closeChapterCreation)
  const batchGenerateOpen = useLayoutStore(s => s.batchGenerateOpen)
  const closeBatchGenerate = useLayoutStore(s => s.closeBatchGenerate)
  const initLLM = useLLMStore((s) => s.init)
  const loadRecentProjects = useProjectStore((s) => s.loadRecentProjects)

  // 初始化：主题 + LLM 模型 + 最近项目 + 缩放级别
  useEffect(() => {
    initTheme()
    initLLM()
    loadRecentProjects()
    // 加载全局自定义提示词覆盖（此前 loadCustomPrompts 从未被调用，导致全局覆盖重启即失效）
    import('./services/prompt-templates').then(({ loadCustomPrompts }) => loadCustomPrompts()).catch(e => console.warn('[Prompts] 加载全局覆盖失败:', e))
    // 初始化 MCP Store
    useMCPStore.getState().init().catch(e => console.warn('[MCP] 初始化失败:', e))
    if (ipc.isElectron) {
      const savedZoom = localStorage.getItem('moshu-zoom-level') ?? localStorage.getItem('vela-zoom-level')
      if (savedZoom) ipc.setZoomLevel(parseFloat(savedZoom))
    }
    // 初始化 ProjectService — 注册全局事件监听（生命周期与 App 一致）
    import('./services/project-service').then(({ initProjectService }) => {
      initProjectService()
    }).catch(e => console.warn('[ProjectService] 初始化失败:', e))

    // 编辑器定时自动保存 + 关窗前刷盘
    const stopAutoSave = startEditorAutoSave()

    // C) 工作流完成时弹出 ActionToast 通知（不依赖任何面板状态）
    const unsubActionToast = globalEventBus.on('WORKFLOW_COMPLETE', () => {
      const { history } = useWorkflowStore.getState()
      const latest = history.find(r => r.status === 'completed')
      if (!latest) return
      const shortTitle = latest.title.replace(/^[^\s]+\s/, '')
      // 用 i18n.t 而非组件的 t：这个初始化 effect 不应因切换语言而整体重跑
      actionToast.workflowComplete(
        `✅ 「${shortTitle}」${i18n.t('completed', { ns: 'common' })}`,
        () => useLayoutStore.getState().openRightPanel('ai-output')
      )
    })

    return () => {
      // App 卸载时销毁 ProjectService（开发环境 HMR 时会触发）
      import('./services/project-service').then(({ disposeProjectService }) => {
        disposeProjectService()
      }).catch(() => {})
      unsubActionToast()
      stopAutoSave()
    }
  }, [initTheme, initLLM, loadRecentProjects])

  // 全局快捷键: Cmd+N 新建项目，Cmd+O 打开项目，Cmd+Shift+F 全局搜索
  // 注意：Cmd+=/- 缩放已由 TitleBar.tsx 统一处理，此处不重复注册
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      if (e.shiftKey && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault()
        // 选中了一小段单行文字（如编辑器里的人名）时直接拿来当搜索词
        const selected = window.getSelection()?.toString().trim() ?? ''
        const prefill = selected && selected.length <= 100 && !selected.includes('\n') ? selected : undefined
        useLayoutStore.getState().openSearch(prefill)
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault()
        useLayoutStore.getState().openNewProject()
      } else if (e.key === 'o' || e.key === 'O') {
        e.preventDefault()
        const folder = await ipc.invoke('dialog:select-folder')
        if (folder) {
          useProjectStore.getState().openProject(folder)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  return (
    <div className="flex flex-col w-full h-full overflow-hidden">
      <WritingWorkbench />

      {/* 全局对话框 — 由 layout-store 控制开关，不再依赖 window.dispatchEvent */}
      <NewProjectDialog
        open={newProjectOpen}
        onClose={closeNewProject}
      />
      <ImportNovelDialog
        open={importNovelOpen}
        onClose={closeImportNovel}
      />
      <ChapterCreationDialog
        isOpen={chapterCreationOpen}
        prefill={chapterCreationPrefill}
        onClose={closeChapterCreation}
      />
      <BatchGenerateDialog
        isOpen={batchGenerateOpen}
        onClose={closeBatchGenerate}
      />
      <AssetProposalDialog />
      <ExportDialog
        isOpen={exportOpen}
        onClose={closeExport}
      />
      {/* 全屏设置弹窗 */}
      <SettingsModal
        key={settingsStartSection ?? 'settings'}
        open={settingsOpen}
        onClose={closeSettings}
      />
      <FeatureTour />

    </div>
  )
}
