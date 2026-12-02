import type { WorkflowDefinition } from '../../stores/workflow-store'
import type { DraftMeta } from '../draft-index'
import type { ChapterScene } from '../blueprint-scenes'
import type { ChapterBlueprint } from './directory-workflow'
import i18n from '../../i18n'
import { getBatchRange, getBatchResults, resetBatchReport, summarizeBatch } from './batch-report'

import type { DraftStatus } from '../../shared/draft-status'
import type { AuthorCoreConfig } from '../../shared/author-core'

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'commands', ...opts })

// ==========================================
// 1. 结构与类型导出 (保留对外的向后兼容)
// ==========================================
export type { DraftStatus, DraftMeta }

export interface ChapterInfo {
  /** 本次正文写手。null 表示标准写手，省略则沿用本书配置。 */
  authorOverride?: AuthorCoreConfig | null
  /** 只控制本次人格构思的阅历召回。 */
  authorUseExperience?: boolean
  authorReferenceIds?: string[]
  chapterNumber: number
  title: string
  role: string
  purpose: string
  characters: string[]
  keyEvents: string
  suspenseHook?: string
  userGuidance?: string
  /** 用户自定义知识库检索关键词（追加到向量搜索 query） */
  knowledgeQueryHint?: string
  /**
   * 本章目标字数（创作对话框可单章覆盖）。
   * 缺省时回退到小说配置的「每章字数」。
   */
  wordsTarget?: number
  /**
   * P1：本章引用的资产（来自蓝图 asset_refs，id 已解析为可读名称）。
   * 仅注入 prompt，暂不校验实际是否出现。
   */
  assetRefs?: ChapterAssetRef[]
  /**
   * P1：本章场景拆解（来自蓝图 scenes）。
   * 有值时写稿 prompt 会额外注入「按场推进 + 每场预算」的强约束。
   */
  scenes?: ChapterScene[]
}

/** 注入 prompt 的资产引用（type/name/expect） */
export interface ChapterAssetRef {
  type: string
  name: string
  expect: string
  excerpt?: string
}

export interface RefineOnlyParams {
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  userRefinePrompt?: string
}

export interface RefineFromReviewParams {
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  reviewReport: string
  reviewFileName: string
  userRefinePrompt?: string
}

export interface ReviewOnlyParams {
  expectedProjectPath?: string
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  /** 审稿维度侧重点（可选） */
  reviewFocus?: string
}

export interface FinalizeOnlyParams {
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  /** 作者已在确认弹窗中显式豁免 warning 级审稿 finding（P3-5） */
  acceptWarnings?: boolean
}

// ==========================================
// 2. 草稿文件工具函数 (供前端 UI 侧调用)
// ==========================================

export function getDraftDir(_projectPath: string, chapterNumber: number): string {
  return `moshu://draft/ch${chapterNumber}`
}

export function getDraftPath(_projectPath: string, chapterNumber: number, version: number): string {
  return `moshu://draft/ch${chapterNumber}/v${version}`
}

export async function parseDraftMeta(filePath: string): Promise<DraftMeta | null> {
  const { ipc } = await import('../ipc-client')

  // 优先处理 moshu://draft/{id} 纯数字 ID 格式（DB 化后的标准路径）
  const idMatch = filePath.match(/^moshu:\/\/(?:draft|manuscript)\/(\d+)$/)
  if (idMatch) {
    const draftId = parseInt(idMatch[1])
    const dbMeta = await ipc.invoke('db:draft-get-meta', draftId)
    if (!dbMeta) return null
    return {
      ...dbMeta,
      status: dbMeta.status as DraftStatus,
      source: dbMeta.source as 'write' | 'rewrite',
      fileName: `draft_v${dbMeta.version}.md`,
      filePath: `moshu://draft/${dbMeta.id}`,
    } as unknown as DraftMeta
  }

  // 兼容旧格式 draft_v(\d+).md 和 moshu://draft/ch{N}/v{V}
  const versionMatch = filePath.match(/v(\d+)(?:\.md)?$/)
  if (!versionMatch) return null
  const version = parseInt(versionMatch[1])

  // 提取章节号
  const chMatch = filePath.match(/ch(\d+)/)
  if (!chMatch) return null
  const chapterNumber = parseInt(chMatch[1])

  const drafts = await ipc.invoke('db:draft-list', chapterNumber)
  const d = (drafts as unknown as Array<Record<string, unknown>>).find((d) => d.version === version)
  return d ? (d as unknown as DraftMeta) : null
}

export async function updateDraftStatus(filePath: string, newStatus: DraftStatus): Promise<void> {
  const meta = await parseDraftMeta(filePath)
  if (meta) {
    const { ipc } = await import('../ipc-client')
    await ipc.invoke('db:draft-update-status', meta.id, newStatus)
  }
}

// ==========================================
// 3. 工作流定义映射工厂 (Command 调度层)
// 将原有的 1500 多行核心面条代码剥离为微内核执行器。
// ==========================================

export function createChapterWorkflow(chapterInfo: ChapterInfo): WorkflowDefinition {
  return {
    type: 'chapter_creation',
    chapterNumber: chapterInfo.chapterNumber,
    title: t('workflowDefs.chapterWriteTitle', { chapter: chapterInfo.chapterNumber, title: chapterInfo.title }),
    steps: [
      {
        name: t('workflowDefs.chapterWriteStepName'),
        description: t('workflowDefs.chapterWriteStepDesc'),
        executor: async (step, context, callbacks) => {
          const { GenerateDraftCommand } = await import('./commands/generate-draft.command')
          const cmd = new GenerateDraftCommand(chapterInfo)
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: { mode: 'open', message: t('workflowDefs.chapterWriteCompleted', { chapter: chapterInfo.chapterNumber }) },
  }
}

export function createRefineOnlyWorkflow(params: RefineOnlyParams): WorkflowDefinition {
  return {
    type: 'chapter_creation',
    chapterNumber: params.chapterNumber,
    title: t('workflowDefs.chapterRefineTitle', { chapter: params.chapterNumber, title: params.chapterTitle }),
    steps: [
      {
        name: t('workflowDefs.chapterRefineStepName'),
        description: t('workflowDefs.chapterRefineStepDesc'),
        executor: async (step, context, callbacks) => {
          const { RefineDraftCommand } = await import('./commands/refine-draft.command')
          const cmd = new RefineDraftCommand({
            draftPath: params.draftPath,
            draftContent: params.draftContent,
            chapterNumber: params.chapterNumber,
            chapterInfo: { chapterNumber: params.chapterNumber, title: params.chapterTitle, role: '', purpose: '', characters: [], keyEvents: '' },
            userRefinePrompt: params.userRefinePrompt,
          })
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: { mode: 'open', openResult: async () => { } },
  }
}

export function createRefineFromReviewWorkflow(params: RefineFromReviewParams): WorkflowDefinition {
  return {
    type: 'chapter_creation',
    chapterNumber: params.chapterNumber,
    title: t('workflowDefs.chapterReviewFixTitle', { chapter: params.chapterNumber, title: params.chapterTitle }),
    steps: [
      {
        name: t('workflowDefs.chapterReviewFixStepName'),
        description: t('workflowDefs.chapterReviewFixStepDesc'),
        executor: async (step, context, callbacks) => {
          const { RefineFromReviewCommand } = await import('./commands/refine-from-review.command')
          const cmd = new RefineFromReviewCommand({
            draftPath: params.draftPath,
            draftContent: params.draftContent,
            reviewReport: params.reviewReport,
            reviewFileName: params.reviewFileName,
            chapterNumber: params.chapterNumber,
            userRefinePrompt: params.userRefinePrompt,
          })
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: { mode: 'open', openResult: async () => { } },
  }
}

export function createReviewOnlyWorkflow(params: ReviewOnlyParams): WorkflowDefinition {
  return {
    type: 'chapter_creation',
    chapterNumber: params.chapterNumber,
    title: t('workflowDefs.chapterReviewTitle', { chapter: params.chapterNumber, title: params.chapterTitle }),
    steps: [
      {
        name: t('workflowDefs.chapterReviewStepName'),
        description: t('workflowDefs.chapterReviewStepDesc'),
        executor: async (step, context, callbacks) => {
          const { ReviewChapterCommand } = await import('./commands/review-chapter.command')
          const cmd = new ReviewChapterCommand({
            draftPath: params.draftPath,
            draftContent: params.draftContent,
            chapterNumber: params.chapterNumber,
            reviewFocus: params.reviewFocus,
            expectedProjectPath: params.expectedProjectPath,
          })
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: { mode: 'open', message: t('workflowDefs.chapterReviewCompleted', { chapter: params.chapterNumber }) },
  }
}

export function createFinalizeWorkflow(params: FinalizeOnlyParams): WorkflowDefinition {
  const chapterInfo = { chapterNumber: params.chapterNumber, title: params.chapterTitle, role: '', purpose: '', characters: [], keyEvents: '' }
  return {
    type: 'chapter_creation',
    chapterNumber: params.chapterNumber,
    title: t('workflowDefs.chapterFinalizeTitle', { chapter: params.chapterNumber, title: params.chapterTitle }),
    steps: [
      {
        name: t('workflowDefs.chapterFinalizeStepName'),
        description: t('workflowDefs.chapterFinalizeStepDesc'),
        executor: async (step, context, callbacks) => {
          const { FinalizeChapterCommand } = await import('./commands/finalize-chapter.command')
          const cmd = new FinalizeChapterCommand({
            draftPath: params.draftPath,
            draftContent: params.draftContent,
            chapterNumber: params.chapterNumber,
            chapterInfo,
            acceptWarnings: params.acceptWarnings,
          })
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: {
      mode: 'open', message: t('workflowDefs.chapterFinalizeCompleted', { chapter: params.chapterNumber }), openResult: async () => {
        const { useEditorStore } = await import('../../stores/editor-store')
        const { useProjectStore } = await import('../../stores/project-store')
        const project = useProjectStore.getState().currentProject
        if (!project) return
        const { ipc } = await import('../ipc-client')
        const draftMeta = await ipc.invoke('db:draft-get-finalized', params.chapterNumber)
        if (draftMeta) {
          const fullContent = await ipc.invoke('db:draft-get-full', draftMeta.id)
          // 从数据库蓝图读取正式标题
          let displayTitle = params.chapterTitle
          try {
            const bp = await ipc.invoke('db:blueprint-get', params.chapterNumber)
            if (bp?.title) displayTitle = bp.title
          } catch { /* 蓝图读取失败时回退到 params */ }
          const dbPath = `moshu://manuscript/${draftMeta.id}`
          useEditorStore.getState().openFile({
            id: dbPath,
            name: t('generateDraft.chapterNumberTitle', { chapter: params.chapterNumber, title: displayTitle }),
            type: 'chapter',
            filePath: dbPath,
            content: fullContent?.content || '',
          })
        }
      }
    },
  }
}

/**
 * 修复定稿后处理工作流 — 当定稿后的三路推演失败时可重跑
 * 从 manuscript/ 读取已定稿内容，重新执行 FinalizeChapterCommand 的后处理部分
 */
export function createRepairFinalizeWorkflow(chapterNumber: number): WorkflowDefinition {
  return {
    type: 'chapter_creation',
    chapterNumber,
    title: t('workflowDefs.repairFinalizeTitle', { chapter: chapterNumber }),
    steps: [
      {
        name: t('workflowDefs.repairFinalizeStepName'),
        description: t('workflowDefs.repairFinalizeStepDesc'),
        executor: async (_step, context, callbacks) => {
          const { useProjectStore } = await import('../../stores/project-store')
          const { ipc } = await import('../ipc-client')
          const project = useProjectStore.getState().currentProject
          if (!project) throw new Error(t('common.noProject'))

          // 使用数据库定稿源
          const draftMeta = await ipc.invoke('db:draft-get-finalized', chapterNumber)
          if (!draftMeta) throw new Error(t('workflowDefs.repairFinalizeNoRecord', { chapter: chapterNumber }))
          const full = await ipc.invoke('db:draft-get-full', draftMeta.id)
          if (!full) throw new Error(t('workflowDefs.repairFinalizeContentFailed', { id: draftMeta.id }))

          // 从数据库蓝图读取正式标题
          let chapterTitle = t('workflowDefs.chapterTitleFallback', { chapter: chapterNumber })
          try {
            const bp = await ipc.invoke('db:blueprint-get', chapterNumber)
            if (bp?.title) chapterTitle = bp.title
          } catch { /* 蓝图读取失败时使用默认标题 */ }

          // 构建后处理步骤并以修复模式执行（跳过已成功的步骤）
          const { buildFinalizePostProcessSteps } = await import('./commands/finalize-chapter.command')
          const { runPostProcessPipeline, getChapterFinalizeScope } = await import('./workflow-utils')
          const scope = getChapterFinalizeScope(chapterNumber)
          const steps = buildFinalizePostProcessSteps(project, chapterNumber, chapterTitle, full.content, context)

          await runPostProcessPipeline(project.path, scope, t('finalize.chapterGoalPrefix', { chapter: chapterNumber }), steps, callbacks, { onlyFailed: true })

          // 通知刷新
          const { globalEventBus } = await import('../../shared/event-bus')
          globalEventBus.emit('FINALIZE_COMPLETE', { chapterNumber })
        },
      },
    ],
    onComplete: { mode: 'open', message: t('workflowDefs.repairFinalizeCompleted', { chapter: chapterNumber }) },
  }
}

export interface AutoReviewLoopWorkflowParams {
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  /** 最多循环轮数，默认 3 */
  maxRounds?: number
  /** 门控：error（默认）| error+warning */
  gate?: 'error' | 'error+warning'
  /** 审稿维度侧重点（可选） */
  reviewFocus?: string
}

/**
 * 自动审校 → 重写 闭环工作流（设计文档 #1）
 * 单 step 包裹 AutoReviewLoopCommand：审稿→修复→合并→复审，最多 N 轮。
 * 非破坏性：每轮修复合并为新草稿版本，历史全留痕；不自动定稿。
 */
export function createAutoReviewLoopWorkflow(params: AutoReviewLoopWorkflowParams): WorkflowDefinition {
  return {
    type: 'chapter_creation',
    chapterNumber: params.chapterNumber,
    title: `🔁 自动审校闭环 — 第${params.chapterNumber}章 · ${params.chapterTitle}`,
    steps: [
      {
        name: '审校闭环',
        description: `审稿→修复→复审，最多 ${params.maxRounds ?? 3} 轮`,
        executor: async (step, context, callbacks) => {
          const { AutoReviewLoopCommand } = await import('./commands/auto-review-loop.command')
          const cmd = new AutoReviewLoopCommand({
            chapterNumber: params.chapterNumber,
            chapterTitle: params.chapterTitle,
            draftPath: params.draftPath,
            draftContent: params.draftContent,
            maxRounds: params.maxRounds,
            gate: params.gate,
            reviewFocus: params.reviewFocus,
          })
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: { mode: 'open', message: `✅ 第${params.chapterNumber}章审校闭环结束` },
  }
}

export interface DeaifyWorkflowParams {
  chapterNumber: number
  chapterTitle: string
  draftPath: string
  draftContent: string
  /** 清洗强度：轻/中/重，默认 中 */
  intensity?: '轻' | '中' | '重'
}

/**
 * 去 AI 味润色工作流（设计文档 #2 Tier 1）
 * 单 step 包裹 DeaifyCommand：对当前草稿做去 AI 味清洗，产出修订稿并打开 diff 供合并。
 */
export function createDeaifyWorkflow(params: DeaifyWorkflowParams): WorkflowDefinition {
  return {
    type: 'chapter_creation',
    chapterNumber: params.chapterNumber,
    title: `✨ 去AI味 — 第${params.chapterNumber}章 · ${params.chapterTitle}`,
    steps: [
      {
        name: '去AI味',
        description: '清除段尾升华/比喻滥用/万能过渡等 AI 腔，保持情节与篇幅',
        executor: async (step, context, callbacks) => {
          const { DeaifyCommand } = await import('./commands/deaify.command')
          const cmd = new DeaifyCommand({
            chapterNumber: params.chapterNumber,
            draftPath: params.draftPath,
            draftContent: params.draftContent,
            intensity: params.intensity,
          })
          return cmd.execute({ step, context, callbacks })
        },
      },
    ],
    onComplete: { mode: 'open', message: `✅ 第${params.chapterNumber}章去AI味完成，请在 diff 视图确认合并` },
  }
}

/**
 * 单章滚动蓝图刷新工作流
 *
 * 手动入口：按当前剧情进度把某一章的蓝图修正到可执行状态，
 * 不写稿、不定稿，仅更新蓝图（主线定位锚定不变）。
 */
export function createRefreshBlueprintWorkflow(chapterNumber: number, modelId?: string): WorkflowDefinition {
  return {
    type: 'directory',
    title: `🧭 刷新第${chapterNumber}章蓝图`,
    steps: [
      {
        name: '按剧情进度刷新蓝图',
        description: '依据已定稿正文、角色状态、未回收伏笔与节奏位置修正本章蓝图',
        executor: async (step, context, callbacks) => {
          const { RefreshBlueprintCommand } = await import('./commands/refresh-blueprint.command')
          const cmd = new RefreshBlueprintCommand(chapterNumber, modelId)
          const res = await cmd.execute({ step, context, callbacks })
          return res.changed
            ? `第${chapterNumber}章蓝图已刷新：${res.reason}`
            : `第${chapterNumber}章蓝图无需调整：${res.reason}`
        },
      },
    ],
    onComplete: { mode: 'silent', message: `🧭 第${chapterNumber}章蓝图刷新完成` },
  }
}

export interface BatchGenerateWorkflowParams {
  author?: import('../author-core-client').ActiveAuthor | null
  authorOverride?: ChapterInfo['authorOverride']
  authorUseExperience?: boolean
  startChapter: number
  endChapter: number
  autoReview: boolean
  reviewMaxRounds: number
  reviewGate: 'error' | 'error+warning'
  reviewFocus?: string
  deaify: boolean
  deaifyIntensity: '轻' | '中' | '重'
  onReviewFail: 'stop' | 'continue'
  resume: boolean
  /** 滚动蓝图：写稿前按已写剧情自适应刷新本章蓝图（默认开启） */
  rollingBlueprint?: boolean
  /** 按任务派模型（为空走默认模型）：蓝图刷新/写稿/审校/去AI味 */
  models?: { blueprint?: string; write?: string; review?: string; deaify?: string }
  /** 单章失败策略：continue（默认，记录后继续下一章）| stop */
  onChapterError?: 'continue' | 'stop'
  /** 正文完整性守卫（默认开启） */
  enableIntegrityGuard?: boolean
  /** 字数分档门禁（默认开启） */
  enableWordGate?: boolean
  /** 写稿前场景拆解（默认开启） */
  enableScenePlanning?: boolean
}

/**
 * 批量无人值守生成工作流（设计文档 #3）
 * 每章一个 step：写稿 →（可选）审校闭环 →（可选）去AI味 → 定稿。
 * 复用 workflow 引擎的顺序执行、进度、取消（context.cancelled）、失败即停。
 */
export function createBatchGenerateWorkflow(params: BatchGenerateWorkflowParams): WorkflowDefinition {
  const start = Math.max(1, params.startChapter)
  const end = Math.max(start, params.endChapter)
  const rolling = params.rollingBlueprint !== false
  const stepPrefix = rolling ? '刷新蓝图→' : ''
  const stepSuffix = `${params.autoReview ? '→审校闭环' : ''}${params.deaify ? '→去AI味' : ''}`

  // 单章失败不再中断整批：台账按批次清空，末尾统一汇总
  resetBatchReport(start, end)

  const steps: WorkflowDefinition['steps'] = []
  for (let n = start; n <= end; n++) {
    steps.push({
      name: `第${n}章`,
      description: `${stepPrefix}写稿${stepSuffix}→定稿`,
      executor: async (step, context, callbacks) => {
        const { BatchChapterCommand } = await import('./commands/batch-chapter.command')
        const cmd = new BatchChapterCommand(n, {
          authorOverride: params.authorOverride,
          author: params.author,
          authorUseExperience: params.authorUseExperience,
          autoReview: params.autoReview,
          reviewMaxRounds: params.reviewMaxRounds,
          reviewGate: params.reviewGate,
          reviewFocus: params.reviewFocus,
          deaify: params.deaify,
          deaifyIntensity: params.deaifyIntensity,
          onReviewFail: params.onReviewFail,
          resume: params.resume,
          rollingBlueprint: rolling,
          models: params.models,
          onChapterError: params.onChapterError ?? 'continue',
          enableIntegrityGuard: params.enableIntegrityGuard,
          enableWordGate: params.enableWordGate,
          enableScenePlanning: params.enableScenePlanning,
        })
        return cmd.execute({ step, context, callbacks })
      },
    })
  }

  // 批次汇总：成功/偏长/失败/跳过清单，便于决定重跑哪些章
  steps.push({
    name: '批次汇总',
    description: '输出每章字数、审稿轮数与失败清单',
    executor: async (_step, _context, callbacks) => {
      const summary = summarizeBatch(getBatchResults(), getBatchRange())
      summary.lines.forEach((line) => callbacks.log(line))
      callbacks.log(summary.text.split('\n')[0])
      return summary.text
    },
  })

  return {
    type: 'batch_generate',
    title: `📚 批量生成 第${start}-${end}章`,
    steps,
    onComplete: { mode: 'open', message: `📚 批量生成结束（第${start}-${end}章）` },
  }
}

/**
 * 单章场景拆解工作流（章纲编辑器里的「AI 拆解场景」按钮）
 * 拆解结果直接写回蓝图 scenes，编辑器收到完成事件后自动刷新。
 */
export function createPlanScenesWorkflow(bp: ChapterBlueprint): WorkflowDefinition {
  const n = bp.chapterNumber
  const info: ChapterInfo = {
    chapterNumber: n,
    title: bp.title || `第${n}章`,
    role: bp.role || '',
    purpose: bp.purpose || '',
    characters: Array.isArray(bp.characters) ? bp.characters : [],
    keyEvents: bp.keyEvents || '',
    suspenseHook: bp.suspenseHook || undefined,
    userGuidance: bp.userGuidance || undefined,
    wordsTarget: bp.wordsTarget || undefined,
  }
  return {
    type: 'plan_scenes',
    title: `🗂 第${n}章场景拆解`,
    steps: [
      {
        name: `第${n}章场景拆解`,
        description: '按本章蓝图拆成 3–5 场，并分配字数预算',
        executor: async (step, context, callbacks) => {
          const { PlanScenesCommand } = await import('./commands/plan-scenes.command')
          const cmd = new PlanScenesCommand(n, info)
          await cmd.execute({ step, context, callbacks })
          return cmd.result
            ? `已拆解 ${cmd.result.scenes.length} 场，预算 ${cmd.result.budget} 字`
            : '未产出可用场景表'
        },
      },
    ],
    onComplete: { mode: 'open', message: `🗂 第${n}章场景拆解结束` },
  }
}
