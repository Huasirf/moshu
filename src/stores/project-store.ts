import { create } from 'zustand'
import { ipc } from '../services/ipc-client'
import { clearProjectCustomPrompts, loadProjectCustomPrompts } from '../services/prompt-templates'
import type { ProjectData, NovelConfig, FileNode, ProjectRegistryEntry } from '../shared/ipc-channels'
import { alertError } from '../components/ui/AlertDialog'
import i18n from '../i18n'
import { useWorkflowStore } from './workflow-store'

/**
 * 从 currentProject 中提取纯净的 ProjectData 字段，
 * 防止 Zustand 状态中混入非序列化属性导致 Electron IPC structured clone 挂起。
 */
function toPlainProjectData(p: ProjectData): ProjectData {
  return {
    id: p.id,
    name: p.name,
    path: p.path,
    novelConfig: p.novelConfig ? { ...p.novelConfig } : p.novelConfig,
    characterStates: p.characterStates,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }
}

/** 给 Promise 包裹超时保护，防止 IPC 调用永远不返回 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(i18n.t('project.timeout', { ns: 'stores', label, ms })))
    }, ms)
    promise.then(
      (v) => { clearTimeout(timer); resolve(v) },
      (e) => { clearTimeout(timer); reject(e) },
    )
  })
}
// 延迟导入 ProjectService，避免循环依赖
let _onProjectOpened: (() => Promise<void>) | null = null
let _onProjectClosed: (() => void) | null = null
async function callProjectOpened() {
  if (!_onProjectOpened) {
    const { onProjectOpened } = await import('../services/project-service')
    _onProjectOpened = onProjectOpened
  }
  await _onProjectOpened()
}
async function callProjectClosed() {
  if (!_onProjectClosed) {
    const { onProjectClosed } = await import('../services/project-service')
    _onProjectClosed = onProjectClosed
  }
  _onProjectClosed()
}

interface ProjectState {
  /** 当前打开的项目 */
  currentProject: ProjectData | null
  /** 项目文件树 */
  fileTree: FileNode[]
  /** 最近项目列表 */
  recentProjects: Array<{ name: string; path: string; updatedAt: string }>
  /** 项目登记表（主页工作台数据源） */
  registry: ProjectRegistryEntry[]
  /** 是否正在加载 */
  loading: boolean

  // ===== Actions =====
  /** 新建项目 */
  createProject: (config: {
    name: string
    path: string
    genre: string
    targetAudience: string
  }) => Promise<boolean>
  /** 打开项目 */
  openProject: (projectPath: string) => Promise<boolean>
  /** 保存项目 */
  saveProject: () => Promise<boolean>
  /** 更新小说配置 */
  updateNovelConfig: (config: Partial<NovelConfig>) => void
  /** 刷新文件树 */
  refreshFileTree: () => Promise<void>
  /** 加载最近项目 */
  loadRecentProjects: () => Promise<void>
  /** 加载项目登记表（工作台） */
  loadRegistry: () => Promise<void>
  /** 置顶 / 取消置顶项目 */
  setProjectPinned: (projectPath: string, pinned: boolean) => Promise<void>
  /** 从工作台移除项目（保留磁盘目录） */
  forgetProject: (projectPath: string) => Promise<void>
  /** 仅从最近项目列表移除，不删除磁盘目录 */
  removeRecentProject: (projectPath: string) => Promise<{ success: boolean; error?: string }>
  /** 在系统文件管理器中打开项目目录 */
  revealProject: (projectPath: string) => Promise<{ success: boolean; error?: string }>
  /** 删除项目（目录移入系统回收站） */
  deleteProject: (projectPath: string) => Promise<{ success: boolean; error?: string; missing?: boolean }>
  /** 关闭项目 */
  closeProject: () => void
  /** 更新角色状态（内存 + 持久化） */
  updateCharacterStates: (states: string) => Promise<void>
}

export const useProjectStore = create<ProjectState>()((set, get) => ({
  currentProject: null,
  fileTree: [],
  recentProjects: [],
  registry: [],
  loading: false,

  createProject: async (config) => {
    if (get().loading) return false
    if (get().currentProject && useWorkflowStore.getState().hasActiveRun()) {
      alertError(i18n.t('inspector.waitForWorkflow', { ns: 'panels' }))
      return false
    }
    set({ loading: true })
    try {
      const result = await ipc.invoke('project:create', config, true)
      if (!result.success) {
        console.error('[Project] 创建失败:', result.error)
        alertError(result.error ?? i18n.t('project.unknownError', { ns: 'stores' }), { title: i18n.t('project.createFailed', { ns: 'stores' }) })
        return false
      }
      // 使用主进程返回的实际项目路径（跨平台安全，避免路径分隔符问题）
      const projectDir = result.projectPath ?? `${config.path}/${config.name}`
      set({ loading: false })
      return await get().openProject(projectDir)
    } catch (e) {
      console.error('[Project] createProject 异常:', e)
      alertError(String(e), { title: i18n.t('project.createError', { ns: 'stores' }) })
      return false
    } finally {
      set({ loading: false })
    }
  },


  openProject: async (projectPath) => {
    if (get().loading) return false
    if (get().currentProject && useWorkflowStore.getState().hasActiveRun()) {
      alertError(i18n.t('inspector.waitForWorkflow', { ns: 'panels' }))
      return false
    }
    set({ loading: true })
    // 是否已为切换项目清掉了旧项目的 Tab 与数据（打开失败时据此把界面也回到「无项目」状态）
    let switchedAway = false
    try {
      const prev = get().currentProject
      if (prev && prev.path !== projectPath) {
        // 切换项目前先把旧项目的未保存编辑写回旧项目的库，再清掉旧项目的 Tab 与数据。
        // 否则旧 Tab 留在新项目里，保存 / 自动保存会按草稿 ID 写进新项目的库
        const { flushDirtyTabs } = await import('../services/editor-autosave')
        const failed = await flushDirtyTabs('switch-project')
        if (failed.length > 0) {
          const { confirm } = await import('../components/ui/Confirm')
          const ok = await confirm(
            i18n.t('project.switchSaveFailed', { ns: 'stores', names: failed.join('、') }),
            { danger: true },
          )
          if (!ok) return false
        }
        // onProjectClosed 内部也会清 Tab，但那是异步的；这里先同步清掉，确保新项目打开前旧 Tab 已不在
        const { useEditorStore } = await import('./editor-store')
        useEditorStore.getState().clearTabs()
        await callProjectClosed()
        clearProjectCustomPrompts()
        switchedAway = true
      }
      const result = await ipc.invoke('project:open', projectPath)
      if (result.success && result.project) {
        await loadProjectCustomPrompts(result.project.path)
        set({ currentProject: result.project })
        // 加载文件树
        await get().refreshFileTree()
        // 自动展开侧边栏并切换到项目结构视图
        const { useLayoutStore } = await import('./layout-store')
        useLayoutStore.setState({ sidebarOpen: true, sidebarView: 'project' })
        // 统一初始化 Layer 2 Store（角色卡、草稿等）
        await callProjectOpened()
        return true
      }
      console.error('[Project] 打开失败:', result.error)
      // 旧项目已经关掉（Tab、数据已清，主进程的库也可能已切走），不能再显示为「已打开」
      if (switchedAway) set({ currentProject: null, fileTree: [] })
      alertError(result.error ?? i18n.t('project.unknownError', { ns: 'stores' }), { title: i18n.t('project.openFailed', { ns: 'stores' }) })
      return false
    } catch (e) {
      console.error('[Project] IPC 通信异常:', e)
      if (switchedAway) set({ currentProject: null, fileTree: [] })
      alertError(String(e), { title: i18n.t('project.openError', { ns: 'stores' }) })
      return false
    } finally {
      set({ loading: false })
    }
  },

  saveProject: async () => {
    const project = get().currentProject
    console.log('[project-store.saveProject] 开始保存，项目ID:', project?.id)
    if (!project) {
      console.log('[project-store.saveProject] 项目为空，跳过保存')
      return false
    }
    try {
      // 提取纯净数据，防止 structured clone 序列化异常属性
      const plainData = toPlainProjectData(project)
      console.log('[project-store.saveProject] 准备调用 IPC，数据大小:', JSON.stringify(plainData).length)
      const result = await withTimeout(
        ipc.invoke('project:save', plainData.id, plainData),
        15_000,
        'project:save',
      )
      console.log('[project-store.saveProject] IPC 调用完成，结果:', result)
      return result.success
    } catch (err) {
      console.error('[project-store.saveProject] 保存失败:', err)
      return false
    }
  },

  updateNovelConfig: (config) => {
    const project = get().currentProject
    if (!project) return
    set({
      currentProject: {
        ...project,
        novelConfig: { ...project.novelConfig, ...config },
      },
    })
  },

  refreshFileTree: async () => {
    const project = get().currentProject
    if (!project) return
    const tree = await ipc.invoke('fs:list-dir', project.path)
    if (get().currentProject?.path === project.path) set({ fileTree: tree })
  },

  loadRecentProjects: async () => {
    const list = await ipc.invoke('project:recent-list')
    set({ recentProjects: list })
  },

  loadRegistry: async () => {
    try {
      const list = await ipc.invoke('project:registry-list')
      set({ registry: list })
    } catch (e) {
      console.warn('[Project] 加载项目登记表失败:', e)
    }
  },

  setProjectPinned: async (projectPath, pinned) => {
    await ipc.invoke('project:registry-pin', projectPath, pinned)
    await get().loadRegistry()
  },

  forgetProject: async (projectPath) => {
    await ipc.invoke('project:registry-forget', projectPath)
    await get().loadRegistry()
  },

  removeRecentProject: async (projectPath) => {
    const result = await ipc.invoke('project:remove-recent', projectPath)
    if (result.success) await get().loadRecentProjects()
    return result
  },

  revealProject: async (projectPath) => {
    return ipc.invoke('project:reveal', projectPath)
  },

  deleteProject: async (projectPath) => {
    const isCurrent = get().currentProject?.path === projectPath
    // 先让渲染层关闭项目，避免主进程释放数据库后仍有页面在读写
    if (isCurrent) get().closeProject()
    const result = await ipc.invoke('project:delete', projectPath)
    if (result.success) await get().loadRecentProjects()
    return result
  },

  closeProject: () => {
    // 统一清空 Layer 2 Store + 编辑器 Tab
    clearProjectCustomPrompts()
    callProjectClosed()
    set({ currentProject: null, fileTree: [] })
  },

  updateCharacterStates: async (states) => {
    const project = get().currentProject
    if (!project) return
    const updated = { ...project, characterStates: states }
    set({ currentProject: updated })
    try {
      await withTimeout(
        ipc.invoke('project:save', project.id, toPlainProjectData(updated)),
        15_000,
        'project:save(characterStates)',
      )
    } catch (err) {
      console.error('[project-store.updateCharacterStates] 持久化失败:', err)
    }
    // 【迁移优化】: project:save 已经持久化到 project_core 表的 characterStates 字段，
    // 此处无需为了全局（-1）再进行一次 db:save-summary-snapshot 的冗余调用。
    // try {
    //   await ipc.invoke('db:save-summary-snapshot', -1, states)
    // } catch { /* SQLite 可能未初始化 */ }
  },
}))
