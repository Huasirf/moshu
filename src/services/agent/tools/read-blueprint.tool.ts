/**
 * read_blueprint — 读取章节蓝图
 */
import i18n from '../../../i18n'
import { buildAgentTool } from '../tool-registry'
import { ipc } from '../../ipc-client'
import { useProjectStore } from '../../../stores/project-store'
import { renderScenePlan, toChapterScenes } from '../../blueprint-scenes'
import { projectChapterMaterials } from '../../scene-writing-materials'

const t = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { ns: 'panels', ...opts })

export const readBlueprintTool = buildAgentTool({
  name: 'read_blueprint',
  description: t('agent.tools.readBlueprint.desc'),
  source: 'builtin',
  maxResultChars: 12000,
  inputSchema: {
    type: 'object',
    properties: {
      chapter_number: {
        type: 'number',
        description: t('agent.tools.readBlueprint.chapterNumberDesc'),
      },
    },
  },
  requiresConfirmation: false,
  execute: async (args, context) => {
    const project = useProjectStore.getState().currentProject
    if (!project) {
      return { success: false, content: '', error: t('agent.tools.noProject') }
    }

    const chapterNum = (args.chapter_number as number | undefined) ?? context?.chapterNumber

    if (chapterNum !== undefined) {
      // 读取指定章节蓝图
      const bp = await ipc.invoke('db:blueprint-get', chapterNum)
      if (!bp) {
        return { success: false, content: '', error: t('agent.tools.readBlueprint.notFound', { chapter: chapterNum }) }
      }
      let scenePlan = ''
      if (bp.scenes?.length) {
        if (context?.signal?.aborted || useProjectStore.getState().currentProject?.path !== project.path) {
          return { success: false, content: '', error: t('agentThread.projectSwitch') }
        }
        const assets = await ipc.invoke('db:asset-list').catch(() => [])
        const chapter = { chapterNumber: bp.chapterNumber, title: bp.title, role: bp.role, purpose: bp.purpose,
          keyEvents: bp.keyEvents, characters: bp.characters, scenes: toChapterScenes(bp.scenes) }
        const scenes = projectChapterMaterials(chapter, bp, assets).scenes ?? []
        scenePlan = renderScenePlan(scenes, bp.wordsTarget || project.novelConfig.wordsPerChapter || 3000)
      }
      const labels = 'agent.tools.readBlueprint.labels.'
      const outline = [
        t('agent.tools.readBlueprint.title', { chapter: chapterNum }), '',
        t(labels + 'title') + ': ' + bp.title,
        t(labels + 'role') + ': ' + bp.role,
        t(labels + 'purpose') + ': ' + bp.purpose,
        t(labels + 'keyEvents') + ': ' + bp.keyEvents,
        t(labels + 'characters') + ': ' + bp.characters.join(', '),
        t(labels + 'suspense') + ': ' + bp.suspenseHook,
        t(labels + 'notes') + ': ' + bp.notes,
        t(labels + 'guidance') + ': ' + bp.userGuidance,
      ].join('\n')
      return { success: true, content: [outline, scenePlan].filter(Boolean).join('\n\n') }
    }

    // 列出所有蓝图文件
    try {
      const bps = await ipc.invoke('db:blueprint-get-all')
      if (!bps || bps.length === 0) {
        return { success: true, content: t('agent.tools.readBlueprint.empty') }
      }

      const list = bps.map((b: unknown) => `  - 第 ${(b as { chapterNumber?: number }).chapterNumber} 章: ${(b as { title?: string }).title || t('agent.tools.readBlueprint.noTitle')}`).join('\n')
      return { success: true, content: `${t('agent.tools.readBlueprint.listTitle', { count: bps.length })}\n${list}\n\n${t('agent.tools.readBlueprint.listHint')}` }
    } catch (error) {
      return { success: false, content: '', error: t('agent.tools.readBlueprint.readFailed', { error: String(error) }) }
    }
  },
})
