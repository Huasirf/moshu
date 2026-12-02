import { BaseWorkflowCommand, CommandExecuteParams } from './base-command'
import { useProjectStore } from '../../../stores/project-store'
import { authorWriter, openConfiguredProse, writePersonaProse, type ActiveAuthor } from '../../author-core-client'
import { getPromptTemplate } from '../../prompt-templates'
import { ChapterPromptBuilder } from '../../prompts/prompt-builder'
import { loadBookStyle } from '../../prompts/book-style'
import { ipc } from '../../ipc-client'
import i18n from '../../../i18n'

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'commands', ...opts })

import {
  buildCanonContext,
  renderCanonContext,
  runConsistencyGate,
} from '../../narrative-consistency'


export interface RefineFromReviewParams {
  author?: ActiveAuthor | null
  draftPath: string
  draftContent: string
  reviewReport: string
  reviewFileName?: string
  chapterNumber: number
  userRefinePrompt?: string
  /** 静默模式：为 true 时不打开 diff Tab（供自动审校闭环批量调用） */
  silent?: boolean
  /** 指定本次调用使用的模型（按任务派模型）；为空走默认模型 */
  modelId?: string
}

export class RefineFromReviewCommand extends BaseWorkflowCommand<string> {
  lastWriter?: ReturnType<typeof authorWriter>
  /** 最近一次执行生成的修订稿 id（供自动闭环读取以合并版本） */
  lastRevisionId?: number
  /** 最近一次执行生成的清洗后修订正文（供自动闭环读取） */
  lastRefinedContent?: string

  constructor(private params: RefineFromReviewParams) {
    super()
  }

  async execute({ callbacks, context }: CommandExecuteParams): Promise<string> {
    const project = useProjectStore.getState().currentProject
    if (!project) throw new Error(t('common.noProject'))

    callbacks.log(t('refineFromReview.repairing'))

    const template = getPromptTemplate('refine_from_review')
    if (!template) throw new Error(t('refineFromReview.templateNotFound'))

    const writingStyle = await loadBookStyle(project.novelConfig)

    const promptBuilder = new ChapterPromptBuilder(template)
      .withReviewReport(this.params.reviewReport)
      .withDraftContent(this.params.draftContent)
      .withGlobalGuidance(project.novelConfig.globalGuidance || '')
      .withRulebook(project.novelConfig.rulebook || '')
      .withWritingStyle(writingStyle.text)
      .withUserRefinePrompt(this.params.userRefinePrompt?.trim() || '')
      .withCanonContext('')

    // ==========================================
    // [Canon] 注入叙事一致性上下文（审稿修复时绝不破坏既有事实）
    // ==========================================
    try {
      const [core, allCharacters] = await Promise.all([
        ipc.invoke('db:project-core-get').catch(() => null as null | { premise?: string; charactersArch?: string; worldbuilding?: string; synopsis?: string }),
        ipc.invoke('db:character-get-all').catch(() => [] as Array<{ name: string; role: string; currentState?: { location?: string; powerLevel?: string; physicalState?: string; mentalState?: string; keyItems?: string; recentEvents?: string; updatedAtChapter?: number } }>),
      ])
      const canon = await buildCanonContext({
        chapterNumber: this.params.chapterNumber,
        architecture: {
          premise: core?.premise || '',
          charactersArch: core?.charactersArch || '',
          worldbuilding: core?.worldbuilding || '',
          synopsis: core?.synopsis || '',
        },
        characters: (allCharacters || []).map(c => ({
          name: c.name,
          role: c.role,
          currentState: c.currentState,
        })),
        chapterGoal: `第${this.params.chapterNumber}章审稿修复`,
        previousEnding: '',
        ragContext: '',
        writingStyle: project.novelConfig.writingStyle || '',
        globalGuidance: project.novelConfig.globalGuidance || '',
      })
      promptBuilder.withCanonContext(renderCanonContext(canon))
      callbacks.log(t('canon.reviewFixContextInjected', { timeline: canon.timeline.length, characters: canon.characterStates.length }))
      ;(context.data as Record<string, unknown>).__canonForReviewRefine = canon
    } catch (e) {
      callbacks.log(t('canon.reviewFixContextFailed', { error: String(e) }))
    }

    // 传入 context：用户取消时能中断正在进行的流
    const author = this.params.author === undefined ? await openConfiguredProse(project.novelConfig.authorCore, project.path) : this.params.author
    this.lastWriter = author ? authorWriter(author) : undefined
    const refined = author
      ? await writePersonaProse(author, promptBuilder.build(), promptBuilder.getSystemRole(), undefined, context, undefined, undefined,
        { chapterNumber: this.params.chapterNumber, stage: 'revision' })
      : await this.callLLMWithBuilder(promptBuilder, callbacks, undefined, context, this.params.modelId)
    if (author) callbacks.appendText(refined)
    const cleanRefined = this.stripThinkingTags(refined)

    // ==========================================
    // [Canon] 审稿修复后一致性 Gate（isRewrite=true）
    // ==========================================
    let finalRefined = cleanRefined
    const canonForReviewRefine = (context.data as Record<string, unknown>).__canonForReviewRefine as import('../../narrative-consistency').CanonContext | undefined
    if (canonForReviewRefine) {
      try {
        const gateResult = await runConsistencyGate({
          chapterNumber: this.params.chapterNumber,
          chapterContent: cleanRefined,
          canon: canonForReviewRefine,
          isRewrite: true,
        })
        callbacks.log(t('canon.reviewFixGateVerdict', { verdict: gateResult.verdict, report: gateResult.report }))
        if (gateResult.verdict === 'BLOCK') {
          throw new Error(t('refineFromReview.gateBlocked', { reasons: gateResult.blockingReasons.join('；') }))
        }
        if (gateResult.verdict === 'REPAIR' && gateResult.repairedContent) {
          finalRefined = gateResult.repairedContent
          callbacks.log(t('canon.reviewFixAutoRepair', { attempts: gateResult.repairAttempts }))
        }
        if (gateResult.issues.length === 0) {
          callbacks.log(t('canon.reviewFixCheckPassed'))
        }
        const remaining = gateResult.issues.map(i => i.issue)
        if (remaining.length > 0) context.data.consistencyWarnings = remaining
        context.data.consistencyReport = {
          verdict: gateResult.verdict,
          totalIssues: gateResult.issues.length,
          repairAttempts: gateResult.repairAttempts,
          remaining: gateResult.issues.length,
        }
      } catch (e) {
        callbacks.log(t('canon.reviewFixGateError', { error: String(e) }))
        throw e
      }
    }

    const { parseDraftMeta } = await import('../chapter-workflow')
    const baseDraft = await parseDraftMeta(this.params.draftPath)
    if (!baseDraft) throw new Error(t('common.baseDraftNotFound'))

    const revIndex = await ipc.invoke('db:revision-next-index', baseDraft.id)

    // 清理该草稿下已有的 pending 状态修稿，保证只保留最新的一条
    const pendingRevs = await ipc.invoke('db:revision-get-pending', baseDraft.id)
    for (const rev of pendingRevs) {
      await ipc.invoke('db:revision-mark-discarded', rev.id)
    }

    const createRes = await ipc.invoke('db:revision-create', {
      baseDraftId: baseDraft.id,
      revisionIndex: revIndex,
      revisionType: 'review-fix',
      content: finalRefined,
      wordCount: finalRefined.length,
      userPrompt: this.params.userRefinePrompt,
    }) as { success: boolean; id: number }

    // 暴露给自动审校闭环：修订 id + 最终保存的正文（经一致性 Gate 处理）
    this.lastRevisionId = createRes.id
    this.lastRefinedContent = finalRefined

    if (!this.params.silent) {
      const { useEditorStore } = await import('../../../stores/editor-store')
      useEditorStore.getState().openFile({
        id: `diff-${this.params.draftPath}-${createRes.id}`,
        name: `审稿修复：第${this.params.chapterNumber}章`,
        type: 'diff',
        filePath: this.params.draftPath,
        originalContent: this.params.draftContent,
        content: finalRefined,
        revisionPath: String(createRes.id),
        chapterNumber: this.params.chapterNumber,
        chapterDir: `moshu://draft/ch${this.params.chapterNumber}`,
      })
    }

    callbacks.log(t('refineFromReview.completed', { length: finalRefined.length, version: revIndex }))
    return finalRefined
  }
}
