import { describe, expect, it } from 'vitest'
import { assembleChapterExpansion } from '../chapter-expansion-patch'
import { countDraftWords } from '../../text-integrity'

const original = '第一段结束。\n\n第二段结束。\n\n结尾完整保留。'
const anchorOffset = original.indexOf('\n\n')
const anchors = [{ id: 'p1', offset: anchorOffset }]
const insertion = '风从门缝里钻进来。'
const withinRange: [number, number] = [1, 1000]

function response(insertions: unknown[]) {
  return JSON.stringify({ insertions })
}

describe('assembleChapterExpansion', () => {
  it('inserts prose at the anchor without changing the original intervals', () => {
    const result = assembleChapterExpansion(
      original,
      anchors,
      response([{ anchorId: 'p1', text: insertion }]),
      withinRange[0],
      withinRange[1],
    )

    expect(result.content).toBe(original.slice(0, anchorOffset) + '\n\n' + insertion + original.slice(anchorOffset))
    expect(result.content.endsWith(original.slice(anchorOffset))).toBe(true)
    expect(result.wordCount).toBe(countDraftWords(result.content))
    expect(result.insertions).toEqual([{ anchorId: 'p1', text: insertion }])
  })

  it('accepts a complete Markdown JSON fence and sorts insertions by offset', () => {
    const later = original.indexOf('第二段')
    const fenced = '```json\n' + JSON.stringify({ insertions: [
      { anchorId: 'p2', text: '第二段新增。' },
      { anchorId: 'p1', text: '第一段新增。' },
    ] }) + '\n```'
    const result = assembleChapterExpansion(
      original,
      [{ id: 'p2', offset: later }, { id: 'p1', offset: anchorOffset }],
      fenced,
      withinRange[0],
      withinRange[1],
    )

    expect(result.content.indexOf('第一段新增。')).toBeLessThan(result.content.indexOf('第二段新增。'))
    expect(result.insertions.map(item => item.anchorId)).toEqual(['p1', 'p2'])
  })

  it('preserves CRLF line endings and the exact chapter ending', () => {
    const crlfOriginal = '开头。\r\n\r\n结尾。\r\n'
    const offset = crlfOriginal.indexOf('\r\n')
    const result = assembleChapterExpansion(
      crlfOriginal,
      [{ id: 'p1', offset }],
      response([{ anchorId: 'p1', text: '补写。' }]),
      withinRange[0],
      withinRange[1],
    )

    expect(result.content.endsWith('\r\n\r\n结尾。\r\n')).toBe(true)
    expect(result.content).toContain(crlfOriginal.slice(offset))
  })

  it('rejects duplicate, missing, and invalid anchors', () => {
    expect(() => assembleChapterExpansion(
      original,
      anchors,
      response([
        { anchorId: 'p1', text: '第一次。' },
        { anchorId: 'p1', text: '第二次。' },
      ]),
      withinRange[0],
      withinRange[1],
    )).toThrow(/重复插入/)

    expect(() => assembleChapterExpansion(
      original,
      anchors,
      response([{ anchorId: 'p9', text: '不存在的锚点。' }]),
      withinRange[0],
      withinRange[1],
    )).toThrow(/不存在/)

    expect(() => assembleChapterExpansion(
      original,
      [{ id: 'p1', offset: 0 }],
      response([{ anchorId: 'p1', text: '错误锚点。' }]),
      withinRange[0],
      withinRange[1],
    )).toThrow(/安全整数/)
  })

  it('rejects out-of-range word counts with the actual count in the error', () => {
    expect(() => assembleChapterExpansion(
      original,
      anchors,
      response([{ anchorId: 'p1', text: insertion }]),
      100,
      200,
    )).toThrow(/实际字数：\d+ 字/)

    expect(() => assembleChapterExpansion(
      original,
      anchors,
      response([{ anchorId: 'p1', text: insertion }]),
      1,
      2,
    )).toThrow(/实际字数：\d+ 字/)
  })

  it('rejects non-JSON, explanation-wrapped JSON, and malformed JSON', () => {
    expect(() => assembleChapterExpansion(original, anchors, '不是 JSON', ...withinRange)).toThrow(/完整 JSON/)
    expect(() => assembleChapterExpansion(
      original,
      anchors,
      '以下是结果：\n' + response([{ anchorId: 'p1', text: insertion }]),
      ...withinRange,
    )).toThrow(/未从解释文字中猜测 JSON/)
    expect(() => assembleChapterExpansion(original, anchors, '{"insertions":[}', ...withinRange)).toThrow(/合法 JSON/)
  })

  it.each([
    ['模型套话', '好的，以下是扩写内容：他推门进来。', /模型套话/],
    ['孤立省略', '……', /占位内容/],
    ['技术标记', '<insert>他推门进来。</insert>', /技术标记/],
  ])('rejects %s in insertion text', (_name, text, expected) => {
    expect(() => assembleChapterExpansion(
      original,
      anchors,
      response([{ anchorId: 'p1', text }]),
      withinRange[0],
      withinRange[1],
    )).toThrow(expected)
  })
})
