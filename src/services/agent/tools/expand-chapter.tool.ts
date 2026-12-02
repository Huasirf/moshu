import { buildAgentTool } from '../tool-registry'

export const expandChapterTool = buildAgentTool({
  name: 'expand_chapter',
  userFacingName: '章内补足篇幅',
  source: 'builtin',
  isReadOnly: true,
  requiresConfirmation: false,
  timeoutMs: 5 * 60 * 1000,
  description: '按全章目标字数做章内插入建议，保留原句和结尾。可指定章节、明确字数区间、准确的原文锚点或已打开的选段 AI 选区。省略篇幅时用本章或本书目标。候选只在对话卡片预览，由作者点击采纳。',
  inputSchema: { type: 'object', properties: {
    chapter_number: { type: 'integer', description: '明确指定时传章号；补当前稿时省略。' },
    target_words: { type: 'integer', description: '作者指定的目标字数；默认允许高出约5%。' },
    min_words: { type: 'integer', description: '作者明确给出的允许下限。' },
    max_words: { type: 'integer', description: '作者明确给出的允许上限。' },
    anchor_text: { type: 'string', description: '作者指定的唯一原文片段，新增正文插在其后。' },
    use_selection: { type: 'boolean', description: '作者明确要求在当前选段后插入时设为 true，需正文已打开选段 AI 工具。' },
    instruction: { type: 'string', description: '本次补写的具体方向，如“补足码头应对，保留结尾”。' },
  } },
  execute: async (args, context) => {
    for (const field of ['chapter_number', 'target_words', 'min_words', 'max_words']) {
      const value = args[field]
      if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)) throw new Error('章号和字数必须是正整数。')
    }
    if (args.anchor_text !== undefined && typeof args.anchor_text !== 'string') throw new Error('补写位置须为原文片段。')
    if (args.instruction !== undefined && typeof args.instruction !== 'string') throw new Error('补写方向应为文字。')
    if (args.anchor_text && args.use_selection === true) throw new Error('请只指定原文片段或当前选段中的一种。')
    const { proposeChapterExpansion } = await import('../chapter-expansion')
    const result = await proposeChapterExpansion({
      chapterNumber: args.chapter_number as number | undefined,
      targetWords: args.target_words as number | undefined,
      minWords: args.min_words as number | undefined,
      maxWords: args.max_words as number | undefined,
      anchorText: args.anchor_text as string | undefined,
      useSelection: args.use_selection === true,
      instruction: args.instruction as string | undefined,
    }, context)
    if (!result.proposalId) return { success: true, content: `本章已有 ${result.previousCount} 字，已达到目标下限 ${result.minWords} 字，未生成补写。` }
    return {
      success: true,
      content: `第 ${result.chapterNumber} 章从 ${result.previousCount} 字补到 ${result.wordCount} 字的候选已生成。请在预览卡片核对各处新增内容并决定是否采纳。`,
      artifacts: [{ type: 'chapter_expansion', name: `第 ${result.chapterNumber} 章补写建议`, proposalId: result.proposalId }],
    }
  },
})
