import type { ReadingCraftPractice } from '../../src/shared/author-experience'

export const readingCraftInstruction = `先从当前片段找一个最具体、最值得学习的完整场景；若确有这样的场景，优先只写一条 notes，并完整填写 craft，不要写两三条泛泛复述。craft 字段固定为 favorite（我喜欢的具体一处）、why（我为什么动心）、technique（作者怎么写出的）、boundary（何时用、何时失效）、imitation（换情境、人物和表达实际写一小段）、outcome（我读过这段原创试写后觉得哪一句起效、缺了什么），可附 tags（1 至 5 个短标签）。格式示例 \`"craft":{"favorite":"...","why":"...","technique":"...","boundary":"...","imitation":"...","outcome":"...","tags":["..."]}\`。请用第一人称写感受；原创试写不要借用原句、姓名、物件或情节。六项完整才交 craft，证据仍用对应正文 quote；没有具体场景就省略 craft。若确有一件很想在主会话分享的发现，可另填 share（第一人称一句，100 字内），否则省略。确实值得以后再找的疑问可附 clueTerms（1 至 5 个已在当前正文出现的人名、物件或线索词）。后文要支持、改变或重开既有判断时，在 updates 内用 verdict（supports、revises、reopens）、旧笔记 id、新判断 resolution 和当前正文的 quote。不要把假设写成已经发生的事。`

export const publicCraftInstruction = '如果正文、字幕、音频转写或画面实际提供了一个可试写的处理，可选 craft。依次填写 favorite（我喜欢的具体一处）、why（我为何动心）、technique（作者怎么写）、boundary（何时适用及局限）、imitation（更换人物、情境、表达后写出一小段原创正文）、outcome（试写中具体哪里有效、哪里欠缺），可附 tags（1 至 5 个相关写法标签）。若这一段不够确定则标 uncertain: true，不产出 craft。公开观众评论和弹幕不用于生成 craft。'

const fields: Record<Exclude<keyof ReadingCraftPractice, 'tags'>, number> = {
  favorite: 180, why: 240, technique: 240, boundary: 220, imitation: 420, outcome: 240,
}

const normalized = (value: string) => value.normalize('NFKC').replace(/[\p{Z}\p{P}\s]/gu, '')

export function readCraftPractice(value: unknown, evidence: readonly string[]): ReadingCraftPractice | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const supplied = value as Record<string, unknown>
  const result: Record<string, string> = {}
  for (const [key, limit] of Object.entries(fields)) {
    const field = supplied[key]
    if (typeof field !== 'string' || !field.trim() || field.length > limit || Array.from(field).some(character => character === '\0')) return
    result[key] = field.trim()
  }
  const imitation = normalized(result.imitation)
  const source = evidence.map(normalized)
  if (imitation.length < 22 || new Set(Object.values(result)).size !== Object.keys(fields).length) return
  for (let offset = 0; offset + 14 <= imitation.length; offset++) {
    if (source.some(item => item.includes(imitation.slice(offset, offset + 14)))) return
  }
  const tags = Array.isArray(supplied.tags)
    ? [...new Set(supplied.tags.filter((tag): tag is string => typeof tag === 'string' &&
      /^[\p{L}\p{N}][\p{L}\p{N} -]{1,23}$/u.test(tag)))].slice(0, 5) : []
  return {
    favorite: result.favorite, why: result.why, technique: result.technique, boundary: result.boundary,
    imitation: result.imitation, outcome: result.outcome, ...(tags.length ? { tags } : {}),
  }
}
