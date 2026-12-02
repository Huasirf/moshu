import { describe, expect, it } from 'vitest'
import { getAgentSkillRoute, matchAgentSkill } from '../skill-registry'
import { builtinTools } from '../tools'

describe('draft chapter routing', () => {
  it('registers draft_chapters as a real built-in tool', () => {
    expect(builtinTools.map(tool => tool.name)).toContain('draft_chapters')
  })

  it.each([
    '按第8章章纲写正文',
    '按第2到第6章批量起草',
  ])('matches %s to write-draft', intent => {
    expect(matchAgentSkill(intent)?.id).toBe('write-draft')
  })

  it('allows draft_chapters only for write-draft', () => {
    expect(getAgentSkillRoute('write-draft')?.allowedTools).toContain('draft_chapters')
    expect(getAgentSkillRoute('review-chapter')?.allowedTools).toContain('review_chapters')
    expect(getAgentSkillRoute('review-chapter')?.allowedTools).not.toContain('draft_chapters')
    expect(getAgentSkillRoute('revise-draft')?.allowedTools).toContain('rewrite_draft')
    expect(getAgentSkillRoute('revise-draft')?.allowedTools).not.toContain('draft_chapters')
  })
})
