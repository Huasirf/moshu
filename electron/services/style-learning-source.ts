import { createHash } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import { basename, extname } from 'node:path'

type Encoding = 'utf-8' | 'utf-8-bom' | 'utf-16le' | 'utf-16be' | 'gb18030'
type BookField = 'writingStyle' | 'promptHint' | 'rules'

export interface StyleTextExcerpt {
  /** UTF-16 offsets in the decoded, LF-normalized text. The end is exclusive. */
  start: number
  end: number
  startLine: number
  endLine: number
  text: string
}

export interface StyleTextSource {
  kind: 'txt'
  title: string
  sha256: string
  sizeBytes: number
  encoding: Encoding
  excerpts: StyleTextExcerpt[]
}

export interface StyleBookSource {
  kind: 'book'
  bookId: string
  title: string
  sha256: string
  fields: Array<{ key: BookField; text: string; truncated: boolean }>
}

interface BookStyleInput {
  bookId: string
  title: string
  writingStyle?: string | null
  activeProfile?: { promptHint?: string | null; rules?: readonly string[] | string | null } | null
}

class StyleSourceError extends Error {}

const maxFileBytes = 32 * 1024 * 1024
const maxExcerptLength = 480
const maxExcerpts = 4
const readChunkBytes = 64 * 1024
const maxFieldLength = 1200
const maxBookLineLength = 360

function normalizeLines(text: string) {
  return text.replace(/\r\n?/g, '\n')
}

function rejectControlCharacters(text: string) {
  // eslint-disable-next-line no-control-regex -- Plain-text files may contain tab, LF, CR and form feed.
  if (/[\x00-\x08\x0B\x0E-\x1F\x7F-\x9F]/.test(text)) throw new StyleSourceError('STYLE_SOURCE_BINARY')
}

function decode(decoder: TextDecoder, bytes?: Buffer) {
  try {
    return decoder.decode(bytes, { stream: bytes !== undefined })
  } catch {
    throw new StyleSourceError('STYLE_SOURCE_ENCODING')
  }
}

/** Decoding and hashing are streamed. Consumers can retain only the approved preview windows. */
async function scan(file: FileHandle, sizeBytes: number, encoding: Encoding, onText: (text: string) => void) {
  const decoder = new TextDecoder(encoding === 'utf-8-bom' ? 'utf-8' : encoding, { fatal: true })
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(readChunkBytes)
  let offset = 0
  let pendingCR = ''
  while (offset < sizeBytes) {
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, sizeBytes - offset), offset)
    if (!bytesRead) throw new StyleSourceError('STYLE_SOURCE_CHANGED')
    const bytes = buffer.subarray(0, bytesRead)
    hash.update(bytes)
    const text = pendingCR + decode(decoder, bytes)
    rejectControlCharacters(text)
    pendingCR = text.endsWith('\r') ? '\r' : ''
    onText(normalizeLines(pendingCR ? text.slice(0, -1) : text))
    offset += bytesRead
  }
  const tail = pendingCR + decode(decoder)
  rejectControlCharacters(tail)
  onText(normalizeLines(tail))
  if ((await file.stat()).size !== sizeBytes) throw new StyleSourceError('STYLE_SOURCE_CHANGED')
  return hash.digest('hex')
}

function countLines(text: string) {
  return text.match(/\n/g)?.length ?? 0
}

function safeEnd(text: string, end: number) {
  end = Math.min(text.length, end)
  const trailing = text.charCodeAt(end - 1)
  return trailing >= 0xd800 && trailing <= 0xdbff ? end - 1 : end
}

interface Window {
  start: number
  end: number
  excerpt: StyleTextExcerpt | null
}

async function collectExcerpts(file: FileHandle, sizeBytes: number, encoding: Encoding, textLength: number) {
  const count = Math.min(maxExcerpts, Math.ceil(textLength / maxExcerptLength))
  const windows: Window[] = Array.from({ length: count }, (_, index) => {
    const left = Math.floor((textLength * index) / count)
    const right = Math.floor((textLength * (index + 1)) / count)
    const width = Math.min(maxExcerptLength, Math.ceil((right - left) / 2))
    const start = Math.floor((left + right - width) / 2)
    return { start, end: start + width, excerpt: null }
  })
  let offset = 0
  let line = 1
  const sha256 = await scan(file, sizeBytes, encoding, chunk => {
    for (const window of windows) {
      const start = Math.max(0, window.start - offset)
      const end = Math.min(chunk.length, window.end - offset)
      if (start >= end) continue
      const leading = chunk.charCodeAt(start)
      const begin = leading >= 0xdc00 && leading <= 0xdfff ? start + 1 : start
      const finish = safeEnd(chunk, end)
      if (begin >= finish) continue
      const text = chunk.slice(begin, finish)
      const startLine = line + countLines(chunk.slice(0, begin))
      const endLine = startLine + countLines(text.slice(0, -1))
      window.excerpt = {
        start: window.excerpt?.start ?? offset + begin,
        end: offset + finish,
        startLine: window.excerpt?.startLine ?? startLine,
        endLine,
        text: (window.excerpt?.text ?? '') + text,
      }
    }
    offset += chunk.length
    line += countLines(chunk)
  })
  return { sha256, excerpts: windows.flatMap(({ excerpt }) => excerpt?.text.trim() ? [excerpt] : []) }
}

function detectEncoding(prefix: Buffer): Encoding {
  if (prefix[0] === 0xff && prefix[1] === 0xfe && prefix[2] === 0 && prefix[3] === 0 ||
    prefix[0] === 0 && prefix[1] === 0 && prefix[2] === 0xfe && prefix[3] === 0xff) {
    throw new StyleSourceError('STYLE_SOURCE_ENCODING')
  }
  if (prefix[0] === 0xff && prefix[1] === 0xfe) return 'utf-16le'
  if (prefix[0] === 0xfe && prefix[1] === 0xff) return 'utf-16be'
  if (prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf) return 'utf-8-bom'
  return 'utf-8'
}

/** filePath comes from the host's native file picker. */
async function withTextSource<T>(filePath: string,
  read: (file: FileHandle, sizeBytes: number, encoding: Encoding) => Promise<T>,
  signal?: AbortSignal): Promise<T> {
  if (extname(filePath).toLowerCase() !== '.txt') throw new StyleSourceError('STYLE_SOURCE_FILE_TYPE')
  try {
    signal?.throwIfAborted()
    const file = await open(filePath, 'r')
    try {
      const stat = await file.stat()
      if (!stat.isFile()) throw new StyleSourceError('STYLE_SOURCE_FILE_TYPE')
      const sizeBytes = stat.size
      if (!sizeBytes) throw new StyleSourceError('STYLE_SOURCE_EMPTY')
      if (sizeBytes > maxFileBytes) throw new StyleSourceError('STYLE_SOURCE_TOO_LARGE')
      const prefix = Buffer.alloc(Math.min(4, sizeBytes))
      const { bytesRead } = await file.read(prefix, 0, prefix.length, 0)
      if (bytesRead !== prefix.length) throw new StyleSourceError('STYLE_SOURCE_CHANGED')
      const result = await read(file, sizeBytes, detectEncoding(prefix))
      const current = await file.stat()
      if (current.size !== sizeBytes || current.mtimeMs !== stat.mtimeMs || current.ctimeMs !== stat.ctimeMs) {
        throw new StyleSourceError('STYLE_SOURCE_CHANGED')
      }
      return result
    } finally {
      await file.close()
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof StyleSourceError) throw error
    throw new StyleSourceError('STYLE_SOURCE_READ_FAILED')
  }
}

async function scanWithFallback<T>(file: FileHandle, sizeBytes: number, encoding: Encoding,
  collect: () => { onText: (chunk: string) => void; finish: () => T },
  signal?: AbortSignal) {
  async function read(encoding: Encoding) {
    const collector = collect()
    let hasText = false
    const sha256 = await scan(file, sizeBytes, encoding, chunk => {
      signal?.throwIfAborted()
      hasText ||= /\S/u.test(chunk)
      collector.onText(chunk)
    })
    if (!hasText) throw new StyleSourceError('STYLE_SOURCE_EMPTY')
    return { encoding, sha256, result: collector.finish() }
  }
  try {
    return await read(encoding)
  } catch (error) {
    if (encoding !== 'utf-8' || !(error instanceof StyleSourceError) || error.message !== 'STYLE_SOURCE_ENCODING') throw error
    return read('gb18030')
  }
}

/** Stream LF-normalized TXT and keep only the caller's bounded collection. */
export function scanAuthorText<T>(filePath: string, collect: () => {
  onText: (chunk: string) => void; finish: () => T
}, signal?: AbortSignal) {
  return withTextSource(filePath, (file, sizeBytes, encoding) =>
    scanWithFallback(file, sizeBytes, encoding, collect, signal), signal)
}

/** filePath comes from the host's native file picker. The result never includes its directory. */
export async function prepareStyleTextSource(filePath: string): Promise<StyleTextSource> {
  return withTextSource(filePath, async (file, sizeBytes, initialEncoding) => {
    const measured = await scanWithFallback(file, sizeBytes, initialEncoding, () => {
      let textLength = 0
      return { onText: chunk => { textLength += chunk.length }, finish: () => textLength }
    })
    const { sha256, encoding, result: textLength } = measured
    const preview = await collectExcerpts(file, sizeBytes, encoding, textLength)
    if (sha256 !== preview.sha256) throw new StyleSourceError('STYLE_SOURCE_CHANGED')
    if (!preview.excerpts.length) throw new StyleSourceError('STYLE_SOURCE_EMPTY_SAMPLE')
    return { kind: 'txt', title: basename(filePath), sizeBytes, encoding, sha256, excerpts: preview.excerpts }
  })
}

function compactField(key: BookField, value: string): StyleBookSource['fields'][number] {
  const original = normalizeLines(value).trim()
  let fence = ''
  const lines: string[] = []
  for (const rawLine of original.split('\n')) {
    const line = rawLine.trim()
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker[0]
      else if (fence === marker[0]) fence = ''
      continue
    }
    if (fence || /^(?:>|(?:示例|例句|原文|example|excerpt)\s*[：:])/i.test(line)) continue
    lines.push(line.slice(0, safeEnd(line, maxBookLineLength)))
  }
  const compact = lines.join('\n').trim()
  const text = compact.slice(0, safeEnd(compact, maxFieldLength)).trimEnd()
  return { key, text, truncated: text !== original }
}

/** Accept only the book's second-level style fields. No project content or file access. */
export function prepareBookStyleSource(input: BookStyleInput): StyleBookSource {
  const title = input.title.trim()
  if (!/^[\w:.-]{1,160}$/.test(input.bookId) || !title) throw new StyleSourceError('STYLE_SOURCE_BOOK_INVALID')
  const suppliedRules = input.activeProfile?.rules
  const raw = {
    writingStyle: input.writingStyle ?? '',
    promptHint: input.activeProfile?.promptHint ?? '',
    rules: Array.isArray(suppliedRules)
      ? suppliedRules.filter(rule => typeof rule === 'string')
      : typeof suppliedRules === 'string' ? suppliedRules : '',
  }
  const values = { ...raw, rules: Array.isArray(raw.rules) ? raw.rules.join('\n') : raw.rules }
  const fields = (Object.entries(values) as Array<[BookField, string]>)
    .map(([key, value]) => compactField(key, value))
    .filter(field => field.text || field.truncated)
  if (!fields.some(field => field.text)) throw new StyleSourceError('STYLE_SOURCE_EMPTY')
  return {
    kind: 'book',
    bookId: input.bookId,
    title: title.slice(0, safeEnd(title, 200)),
    sha256: createHash('sha256').update(JSON.stringify(raw)).digest('hex'),
    fields,
  }
}
