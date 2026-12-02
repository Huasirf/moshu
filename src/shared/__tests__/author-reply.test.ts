import { describe, expect, it } from 'vitest'
import { sanitizeAuthorAssistantEvents, stripAuthorSafetyAnnotation } from '../author-reply'

const note = '<ds_safety>[用户未成年]否\n\n[分类]其他\n\n[判定]用户发送了问候语。\n\n[规则]无</ds_safety>Safe'

describe('stripAuthorSafetyAnnotation', () => {
  it('strips a complete known safety annotation at the end of a reply', () => {
    expect(stripAuthorSafetyAnnotation('你好。我是墨枢。\n' + note)).toBe('你好。我是墨枢。')
    expect(stripAuthorSafetyAnnotation('你好。' + note)).toBe('你好。')
  })

  it('keeps ordinary text, a normal refusal, and a standalone Safe', () => {
    expect(stripAuthorSafetyAnnotation('Safe')).toBe('Safe')
    expect(stripAuthorSafetyAnnotation('我不能协助这个请求。' + note.slice(0, -4))).toBe('我不能协助这个请求。' + note.slice(0, -4))
    expect(stripAuthorSafetyAnnotation('我认为 [规则] 应当保留。')).toBe('我认为 [规则] 应当保留。')
  })

  it('keeps code examples and annotations that are not a final suffix', () => {
    const fenced = '```xml\n' + note + '\n```'
    expect(stripAuthorSafetyAnnotation(fenced)).toBe(fenced)
    expect(stripAuthorSafetyAnnotation(note + '\n下面是解释。')).toBe(note + '\n下面是解释。')
    expect(stripAuthorSafetyAnnotation('<ds_safety>[分类]其他</ds_safety>Safe')).toBe('<ds_safety>[分类]其他</ds_safety>Safe')
  })

  it('sanitizes old assistant events on read while preserving other event types and stored input', () => {
    const events = [
      { type: 'user', data: '你好' },
      { type: 'assistant', data: '你好。我是墨枢。' + note },
      { type: 'tool', data: note },
    ]
    const visible = sanitizeAuthorAssistantEvents(events)
    expect(visible.map(event => event.data)).toEqual(['你好', '你好。我是墨枢。', note])
    expect(events[1].data).toContain('<ds_safety>')
  })
})
