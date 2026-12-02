import { describe, it, expect } from 'vitest'
import { getPromptTemplate } from '../../prompt-templates'
import { ChapterPromptBuilder, truncateRulebook, truncateWorldSetting } from '../../prompts/prompt-builder'

const LONG_WORLD = [
  '## 一、世界总览',
  'A'.repeat(3000),
  '【人物与势力】',
  'B'.repeat(4000),
  '【关卡体系】',
  '### 关卡1：零号基准矩阵',
  'C'.repeat(12000),
  '## 三、试炼副本生成规则',
  'D'.repeat(6000),
].join('\n')

describe('世界设定注入', () => {
  it('两个章节模板都预留了 world_setting 占位符', () => {
    for (const key of ['first_chapter_draft', 'next_chapter_draft']) {
      const tpl = getPromptTemplate(key)
      expect(tpl, key).toBeTruthy()
      expect(tpl?.content || '', key).toContain('{{world_setting}}')
    }
  })

  it('超出预算时保留首尾并明确标记未覆盖范围', () => {
    const world = `这是开头${'中段'.repeat(13000)}这是末尾`
    const out = truncateWorldSetting(world, 4000)
    expect(out.startsWith('这是开头')).toBe(true)
    expect(out.endsWith('这是末尾')).toBe(true)
    expect(out).toContain('未纳入本次上下文')
    expect(out.length).toBeLessThanOrEqual(4000)
  })

  it('Builder 会把世界设定真正渲染进最终 prompt', () => {
    const tpl = getPromptTemplate('first_chapter_draft')
    expect(tpl).toBeTruthy()
    const prompt = new ChapterPromptBuilder(tpl!).withWorldSetting(LONG_WORLD).build()
    expect(prompt).toContain('关卡1：零号基准矩阵')
    expect(prompt).not.toContain('{{world_setting}}')
  })
})

describe('规则区与章节命名规则注入', () => {
  it('写作/修稿/蓝图模板预留 rulebook，审稿模板预留 system_rules', () => {
    for (const key of [
      'first_chapter_draft',
      'next_chapter_draft',
      'refine_chapter',
      'refine_from_review',
      'refresh_chapter_blueprint',
    ]) {
      expect(getPromptTemplate(key)?.content || '', key).toContain('{{rulebook}}')
    }
    expect(getPromptTemplate('consistency_check')?.content || '').toContain('{{system_rules}}')
  })

  it('审稿模板要求引用本书规则及例外，文风问题只作提示', () => {
    const review = getPromptTemplate('consistency_check')?.content || ''
    expect(review).toContain('项目规则及其例外')
    expect(review).toContain('只作编辑建议')
    expect(review).toContain('{{chapter_outline}}')

    const deaify = getPromptTemplate('deaify_polish')?.content || ''
    expect(deaify).toContain('无来源的感官描写')
    expect(deaify).toContain('允许保留有意义的反复')
  })

  it('4 个蓝图模板都包含章节命名规则', () => {
    for (const key of [
      'chapter_blueprint',
      'chapter_blueprint_chunk',
      'refresh_chapter_blueprint',
      'infer_single_chapter_blueprint',
    ]) {
      expect(getPromptTemplate(key)?.content || '', key).toContain('【章节命名规则（必须遵守）】')
    }
  })

  it('Builder 会把规则区渲染进最终 prompt，超长时截断', () => {
    const tpl = getPromptTemplate('first_chapter_draft')
    expect(tpl).toBeTruthy()
    const prompt = new ChapterPromptBuilder(tpl!).withRulebook('【规则区】属性只能通过结算增长').build()
    expect(prompt).toContain('属性只能通过结算增长')
    expect(prompt).not.toContain('{{rulebook}}')

    const long = truncateRulebook('A'.repeat(10000))
    expect(long.length).toBeLessThan(10000)
    expect(long).toContain('已省略')
  })
})
