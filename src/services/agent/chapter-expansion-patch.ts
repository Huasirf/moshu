import { countDraftWords } from '../text-integrity'

export interface ChapterInsertionAnchor {
  id: string
  offset: number
}

export interface ChapterExpansionInsertion {
  anchorId: string
  text: string
}

export interface ChapterExpansionResult {
  content: string
  wordCount: number
  insertions: ChapterExpansionInsertion[]
}

interface ValidatedInsertion extends ChapterExpansionInsertion { offset: number }

const TECHNICAL_MARKERS: RegExp[] = [
  /```/,
  /<<<[\s\S]*?>>>/,
  /<!--[\s\S]*?-->/,
  /<\/?[A-Za-z][^>\r\n]*>/,
  /\{\{[\s\S]*?\}\}/,
  /\[\[[\s\S]*?\]\]/,
  /\$\{[\s\S]*?\}/,
  /\b(?:anchorId|INSERT_HERE|PLACEHOLDER|TODO)\b/i,
  /\[\s*(?:anchor|insert|insertion|todo|placeholder)\b[^\]]*\]/i,
  /【\s*(?:待插入|插入|扩写|占位|省略)\s*】/,
]

const BOILERPLATE_PATTERNS: RegExp[] = [
  /^(?:好的|当然|没问题|可以)[，,。!！\s]+(?:以下|下面|这)/,
  /^(?:以下是|下面是|这是|以下为|下面为)(?:我)?(?:为[你您])?(?:新增|扩写|续写|补写|修改|改写)?(?:的)?(?:内容|正文|段落|文本)[：:\s]/,
  /^(?:扩写|续写|补写)(?:内容|文本)?(?:如下|：)/,
  /^(?:Sure|Certainly|Of course|Here(?:'s| is))\b/i,
  /(?:作为|作为一个)(?:AI|人工智能|语言模型)/i,
  /(?:我无法|我不能)(?:协助|完成|提供)/,
  /(?:希望|但愿)[^。！？!?\n]{0,20}(?:对你有帮助|能帮到你|有所帮助)[。！？!?]?\s*$/,
]

const PLACEHOLDER_TOKEN = /…+|。{3,}|\.{3,}|(?:（|\(|\[|【)\s*(?:此处|以下|后文|这里)?\s*(?:省略|略去|待补|待补充|待插入|扩写内容|插入内容)\s*(?:）|\)|\]|】)|(?:后文|此处|以下)?(?:同上|省略|略去)|待插入|待补充?/gi

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(message: string, actualWords: number): never {
  throw new Error(`${message} 实际字数：${actualWords} 字。`)
}

function validateAnchors(original: string, anchors: ChapterInsertionAnchor[]): Map<string, ChapterInsertionAnchor> {
  const byId = new Map<string, ChapterInsertionAnchor>()
  const offsets = new Set<number>()
  anchors.forEach(anchor => {
    if (!anchor || typeof anchor.id !== 'string' || !anchor.id) {
      fail('锚点清单中存在空 ID，无法扩写。', countDraftWords(original))
    }
    if (byId.has(anchor.id)) {
      fail(`锚点清单中存在重复 ID「${anchor.id}」，无法确定插入位置。`, countDraftWords(original))
    }
    if (!Number.isSafeInteger(anchor.offset) || anchor.offset <= 0 || anchor.offset >= original.length) {
      fail(`锚点「${anchor.id}」的 offset 必须是安全整数，且满足 0 < offset < 原稿长度 ${original.length}。`, countDraftWords(original))
    }
    if (offsets.has(anchor.offset)) fail('两个锚点指向同一位置。', countDraftWords(original))
    const previous = original.charCodeAt(anchor.offset - 1)
    const following = original.charCodeAt(anchor.offset)
    if (previous >= 0xd800 && previous <= 0xdbff && following >= 0xdc00 && following <= 0xdfff) {
      fail('锚点分开了同一个字符，请重新选段。', countDraftWords(original))
    }
    if (original[anchor.offset - 1] === '\r' && original[anchor.offset] === '\n') {
      fail('锚点落在换行之间，请重新选段。', countDraftWords(original))
    }
    offsets.add(anchor.offset)
    byId.set(anchor.id, anchor)
  })
  return byId
}

function parseModelResponse(modelResponse: string, actualWords: number): Record<string, unknown> {
  if (typeof modelResponse !== 'string') {
    fail('模型没有返回扩写结果 JSON。', actualWords)
  }

  const response = modelResponse.replace(/^\uFEFF/, '').trim()
  if (!response) fail('模型返回的扩写结果是空的。', actualWords)

  let jsonText: string | null = null
  if (response.startsWith('{') && response.endsWith('}')) {
    jsonText = response
  } else {
    const fenced = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i.exec(response)
    if (fenced) jsonText = fenced[1]
  }
  if (jsonText === null) {
    fail('模型返回内容不是完整 JSON 对象或 Markdown JSON 代码围栏，未从解释文字中猜测 JSON。', actualWords)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    fail('模型返回的扩写结果不是合法 JSON。', actualWords)
  }
  if (!isRecord(parsed)) {
    fail('模型返回的扩写结果必须是包含 insertions 数组的 JSON 对象。', actualWords)
  }
  if (!Array.isArray(parsed.insertions) || parsed.insertions.length === 0) {
    fail('模型返回的 insertions 必须是非空数组。', actualWords)
  }
  return parsed
}

function placeholderOnly(text: string): boolean {
  const remainder = text
    .replace(PLACEHOLDER_TOKEN, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
  return remainder.length === 0
}

function validateInsertionText(text: string, anchorId: string, actualWords: number): void {
  const trimmed = text.trim()
  if (!trimmed) {
    fail(`锚点「${anchorId}」的扩写文本为空。`, actualWords)
  }
  if (placeholderOnly(trimmed)) {
    fail(`锚点「${anchorId}」的扩写文本只是孤立省略或占位内容。`, actualWords)
  }
  if (TECHNICAL_MARKERS.some(pattern => pattern.test(trimmed))) {
    fail(`锚点「${anchorId}」的扩写文本包含技术标记。`, actualWords)
  }
  if (BOILERPLATE_PATTERNS.some(pattern => pattern.test(trimmed))) {
    fail(`锚点「${anchorId}」的扩写文本包含模型套话。`, actualWords)
  }
}

function validateInsertions(
  modelResponse: string,
  anchors: Map<string, ChapterInsertionAnchor>,
  actualWords: number,
): ValidatedInsertion[] {
  const parsed = parseModelResponse(modelResponse, actualWords)
  const seen = new Set<string>()
  const insertions = parsed.insertions as unknown[]

  return insertions.map((value, index) => {
    if (!isRecord(value)) {
      fail(`模型返回的第 ${index + 1} 条扩写不是对象。`, actualWords)
    }
    const anchorId = value.anchorId
    const text = value.text
    if (typeof anchorId !== 'string' || !anchorId) {
      fail(`模型返回的第 ${index + 1} 条扩写缺少有效 anchorId。`, actualWords)
    }
    if (typeof text !== 'string') {
      fail(`模型返回的第 ${index + 1} 条扩写缺少文本。`, actualWords)
    }
    const anchor = anchors.get(anchorId)
    if (!anchor) {
      fail(`模型返回了清单中不存在的锚点「${anchorId}」。`, actualWords)
    }
    if (seen.has(anchorId)) {
      fail(`锚点「${anchorId}」被重复插入，同一锚点只能使用一次。`, actualWords)
    }
    seen.add(anchorId)
    validateInsertionText(text, anchorId, actualWords)
    return { anchorId, text, offset: anchor.offset }
  })
}

function isWhitespace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char)
}

function appendWithSpacing(content: string, text: string, nextChar: string | undefined, separator: string): string {
  const previousChar = content[content.length - 1]
  const firstInsertedChar = text[0]
  const lastInsertedChar = text[text.length - 1]
  const before = isWhitespace(previousChar) || isWhitespace(firstInsertedChar) ? '' : separator
  const after = isWhitespace(lastInsertedChar) || isWhitespace(nextChar) ? '' : separator
  return content + before + text + after
}

export function assembleChapterExpansion(
  original: string,
  anchors: ChapterInsertionAnchor[],
  modelResponse: string,
  minWords: number,
  maxWords: number,
): ChapterExpansionResult {
  const originalWords = countDraftWords(original)
  if (!Number.isSafeInteger(minWords) || !Number.isSafeInteger(maxWords) || minWords < 0 || maxWords < minWords) {
    fail('字数区间无效。请使用非负整数，并让下限小于或等于上限。', originalWords)
  }

  const anchorById = validateAnchors(original, anchors)
  const insertions = validateInsertions(modelResponse, anchorById, originalWords)
    .sort((left, right) => left.offset - right.offset)

  let content = ''
  let cursor = 0
  const separator = original.includes('\r\n') ? '\r\n\r\n' : '\n\n'
  for (const insertion of insertions) {
    content += original.slice(cursor, insertion.offset)
    content = appendWithSpacing(content, insertion.text, original[insertion.offset], separator)
    cursor = insertion.offset
  }
  content += original.slice(cursor)

  const wordCount = countDraftWords(content)
  if (wordCount < minWords || wordCount > maxWords) {
    fail(`扩写结果未达到目标区间 ${minWords}–${maxWords} 字。`, wordCount)
  }
  if (wordCount <= originalWords) {
    fail(`扩写后全章 ${wordCount} 字，未比原稿 ${originalWords} 字增加有效字数。`, wordCount)
  }

  return {
    content,
    wordCount,
    insertions: insertions.map(({ anchorId, text }) => ({ anchorId, text })),
  }
}
