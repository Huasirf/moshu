import { BaseWorkflowCommand, CommandExecuteParams } from './base-command'
import { useProjectStore } from '../../../stores/project-store'
import { getPromptTemplate } from '../../prompt-templates'
import { ChapterPromptBuilder } from '../../prompts/prompt-builder'
import { loadBookStyle } from '../../prompts/book-style'
import { ipc } from '../../ipc-client'
import { openConfiguredProse, writePersonaProse } from '../../author-core-client'
import i18n from '../../../i18n'

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'commands', ...opts })

import type { ChapterInfo } from '../chapter-workflow'
import {
  buildCanonContext,
  renderCanonContext,
  runConsistencyGate,
} from '../../narrative-consistency'

export interface RefineDraftParams {
  draftPath: string
  draftContent: string
  chapterNumber: number
  chapterInfo: ChapterInfo
  mergedGuidance?: string
  userRefinePrompt?: string
  shortSummary?: string
}

export class RefineDraftCommand extends BaseWorkflowCommand<string> {
  constructor(private params: RefineDraftParams) {
    super()
  }

  async execute({ context, callbacks }: CommandExecuteParams): Promise<string> {
    const project = useProjectStore.getState().currentProject
    if (!project) throw new Error(t('common.noProject'))

    const draft = this.params.draftContent
    if (!draft) throw new Error(t('common.noDraftContent'))

    callbacks.log(t('refineDraft.refining'))

    const template = getPromptTemplate('refine_chapter')
    if (!template) throw new Error(t('refineDraft.templateNotFound'))

    const mergedGuidance = this.params.mergedGuidance || project.novelConfig.globalGuidance || ''
    const writingStyle = await loadBookStyle(project.novelConfig)

    const promptBuilder = new ChapterPromptBuilder(template)
      .withDraftContent(draft)
      .withChapterInfo(this.params.chapterInfo)
      .withGlobalGuidance(mergedGuidance)
      .withGlobalSummary(this.params.shortSummary || '')
      .withShortSummary(this.params.shortSummary || '')
      .withWordNumber(project.novelConfig.wordsPerChapter)
      // 模板正文引用 {{writing_style}} 但此前从未注入（一直残留字面占位符，
      // 文风只能靠 Canon 渲染间接带入；Canon 渲染去重后此处必须显式注入）
      .withWritingStyle(writingStyle.text)
      .withRulebook(project.novelConfig.rulebook || '')
      .withUserRefinePrompt(this.params.userRefinePrompt?.trim() || '')
      .withCanonContext('')

    // ==========================================
    // [Canon] 注入叙事一致性上下文（精修时绝不破坏既有事实）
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
        chapterGoal: typeof this.params.chapterInfo === 'object' ? JSON.stringify(this.params.chapterInfo) : String(this.params.chapterInfo),
        previousEnding: '',
        ragContext: '',
        writingStyle: project.novelConfig.writingStyle || '',
        globalGuidance: mergedGuidance,
      })
      promptBuilder.withCanonContext(renderCanonContext(canon))
      callbacks.log(t('canon.refineContextInjected', { timeline: canon.timeline.length, characters: canon.characterStates.length }))
      // 暂存以便后处理
      ;(context.data as Record<string, unknown>).__canonForRefine = canon
    } catch (e) {
      callbacks.log(t('canon.refineContextFailed', { error: String(e) }))
    }

    // 传入 context：用户取消时能中断正在进行的流
    const author = await openConfiguredProse(project.novelConfig.authorCore, project.path)
    const refined = author
      ? await writePersonaProse(author, promptBuilder.build(), promptBuilder.getSystemRole(), undefined, context, undefined, undefined,
        { chapterNumber: this.params.chapterNumber, stage: 'revision' })
      : await this.callLLMWithBuilder(promptBuilder, callbacks, undefined, context)
    if (author) callbacks.appendText(refined)
    const cleanRefined = this.stripThinkingTags(refined)

    // ==========================================
    // [Canon] 精修后一致性 Gate（isRewrite=true：禁止破坏既有事实）
    // ==========================================
    let finalRefined = cleanRefined
    const canonForRefine = (context.data as Record<string, unknown>).__canonForRefine as import('../../narrative-consistency').CanonContext | undefined
    if (canonForRefine) {
      try {
        const gateResult = await runConsistencyGate({
          chapterNumber: this.params.chapterNumber,
          chapterContent: cleanRefined,
          canon: canonForRefine,
          isRewrite: true,
        })
        callbacks.log(t('canon.refineGateVerdict', { verdict: gateResult.verdict, report: gateResult.report }))
        if (gateResult.verdict === 'BLOCK') {
          throw new Error(t('refineDraft.gateBlocked', { reasons: gateResult.blockingReasons.join('；') }))
        }
        if (gateResult.verdict === 'REPAIR' && gateResult.repairedContent) {
          finalRefined = gateResult.repairedContent
          callbacks.log(t('canon.refineAutoRepair', { attempts: gateResult.repairAttempts }))
        }
        if (gateResult.issues.length === 0) {
          callbacks.log(t('canon.refineCheckPassed'))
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
        callbacks.log(t('canon.refineGateError', { error: String(e) }))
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
      revisionType: 'refine',
      content: finalRefined,
      wordCount: finalRefined.length,
    }) as { success: boolean; id: number }

    const { useEditorStore } = await import('../../../stores/editor-store')
    useEditorStore.getState().openFile({
      id: `diff-${this.params.draftPath}-${createRes.id}`,
      name: t('refineDraft.tabName', { chapter: this.params.chapterNumber }),
      type: 'diff',
      filePath: this.params.draftPath,
      originalContent: this.params.draftContent,
      content: finalRefined,
      revisionPath: String(createRes.id),
      chapterNumber: this.params.chapterNumber,
      chapterDir: `moshu://draft/ch${this.params.chapterNumber}`,
    })

    context.data.refined = finalRefined
    context.data.refinedPath = this.params.draftPath
    callbacks.log(t('refineDraft.completed', { length: finalRefined.length, version: revIndex }))
    return finalRefined
  }
}
