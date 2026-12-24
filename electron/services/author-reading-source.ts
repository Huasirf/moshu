import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { CHAPTER_PATTERNS } from './novel-headings'
import { scanAuthorText } from './style-learning-source'

export interface AuthorReadingUnit {
  ordinal: number
  chapterOrdinal: number
  title: string
  /** UTF-16 offsets in LF-normalized text. End is exclusive. */
  start: number
  end: number
  /** One-based lines of the first and last character. */
  startLine: number
  endLine: number
  hash: string
}

export interface AuthorReadingIndex {
  title: string
  sha256: string
  units: AuthorReadingUnit[]
}

const unitMin = 2000
const unitMax = 4000
const maxHeadingLength = 240

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

function cutOffset(text: string) {
  const paragraphEnd = text.lastIndexOf('\n\n', unitMax - 2) + 2
  if (paragraphEnd >= unitMin) return paragraphEnd
  const lineEnd = text.lastIndexOf('\n', unitMax - 1) + 1
  if (lineEnd >= unitMin) return lineEnd
  const endsInHighSurrogate = /[\uD800-\uDBFF]/.test(text[unitMax - 1])
  return endsInHighSurrogate ? unitMax - 1 : unitMax
}

function indexCollector(preserveChapterBreaks: boolean) {
  const units: AuthorReadingUnit[] = []
  let buffer = ''
  let tail = ''
  let longLine = false
  let offset = 0
  let lineNumber = 1
  let chapterOrdinal = 1
  let chapterStart = 0
  let title = '正文'
  let headingOnly = false

  function emit(length: number) {
    if (!length) return
    const text = buffer.slice(0, length)
    const lineBreaks = text.match(/\n/g)?.length ?? 0
    units.push({
      ordinal: units.length + 1, chapterOrdinal, title,
      start: offset, end: offset + length,
      startLine: lineNumber, endLine: lineNumber + lineBreaks - Number(text.endsWith('\n')),
      hash: digest(text),
    })
    offset += length
    lineNumber += lineBreaks
    buffer = buffer.slice(length)
  }

  function append(text: string) {
    buffer += text
    while (buffer.length > unitMax) emit(cutOffset(buffer))
  }

  function acceptLine(line: string) {
    const heading = line.trim()
    if (CHAPTER_PATTERNS.some(pattern => pattern.test(heading))) {
      // Some exports repeat the title at the beginning of the first body line.
      // Keep the raw line for evidence offsets, but do not start a second chapter.
      if (!preserveChapterBreaks && headingOnly && heading.startsWith(title)) {
        headingOnly = heading === title
        append(line)
        return
      }
      if (offset > chapterStart || /\S/u.test(buffer)) {
        emit(buffer.length)
        chapterStart = offset
        chapterOrdinal++
      }
      title = heading
      headingOnly = true
    } else if (heading) {
      headingOnly = false
    }
    append(line)
  }

  return {
    onText(chunk: string) {
      const text = tail + chunk
      tail = ''
      let start = 0
      while (start < text.length) {
        const newline = text.indexOf('\n', start)
        const end = newline < 0 ? text.length : newline + 1
        const piece = text.slice(start, end)
        if (longLine || piece.length > maxHeadingLength) {
          if (/\S/u.test(piece)) headingOnly = false
          append(piece)
        }
        else if (newline < 0) tail = piece
        else acceptLine(piece)
        longLine = newline < 0 && !tail
        start = end
      }
    },
    finish() {
      if (tail) acceptLine(tail)
      emit(buffer.length)
      return units
    },
  }
}

async function scanReadingSource<T>(filePath: string, collect: () => {
  onText: (chunk: string) => void; finish: () => T
}, signal?: AbortSignal) {
  try {
    return await scanAuthorText(filePath, collect, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && /^STYLE_SOURCE_[A-Z_]+$/.test(error.message)) {
      throw new Error('AUTHOR_READING_' + error.message.slice('STYLE_'.length))
    }
    throw error
  }
}

export async function indexReadingSource(filePath: string, signal?: AbortSignal,
  { preserveChapterBreaks = false } = {}): Promise<AuthorReadingIndex> {
  const { sha256, result } = await scanReadingSource(filePath, () => indexCollector(preserveChapterBreaks), signal)
  return { title: basename(filePath), sha256, units: result }
}

/** Hash the source bytes and return only the requested indexed span. */
export async function readReadingUnit(filePath: string, expectedSha256: string,
  { start, end, hash }: Pick<AuthorReadingUnit, 'start' | 'end' | 'hash'>, signal?: AbortSignal): Promise<string> {
  const [body] = await readReadingUnits(filePath, expectedSha256, [{ start, end, hash }], signal)
  return body
}

export const AUTHOR_READING_BATCH_UNITS = 6
export const AUTHOR_READING_BATCH_CHARS = 20_000
export const AUTHOR_FULL_STUDY_UNITS = 16
export const AUTHOR_FULL_STUDY_CHARS = 8_000

/** One full-file fingerprint for a small adjacent group, and a separate digest for each returned span. */
export async function readReadingUnits(filePath: string, expectedSha256: string,
  units: Array<Pick<AuthorReadingUnit, 'start' | 'end' | 'hash'>>, signal?: AbortSignal): Promise<string[]> {
  if (!units.length || units.length > AUTHOR_FULL_STUDY_UNITS ||
    !/^[a-f0-9]{64}$/.test(expectedSha256) || units.some(({ start, end, hash }, i) =>
      !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start ||
      end - start > unitMax || !/^[a-f0-9]{64}$/.test(hash) || (i > 0 && units[i - 1].end !== start)) ||
    units.at(-1)!.end - units[0].start > AUTHOR_READING_BATCH_CHARS) {
    throw new Error('AUTHOR_READING_SOURCE_CHANGED')
  }
  const { sha256, result: bodies } = await scanReadingSource(filePath, () => {
    let offset = 0
    const bodies = units.map(() => '')
    return {
      onText(chunk) {
        const next = offset + chunk.length
        for (const [i, { start, end }] of units.entries()) {
          if (offset < end && next > start) bodies[i] += chunk.slice(Math.max(0, start - offset), end - offset)
        }
        offset = next
      },
      finish: () => bodies,
    }
  }, signal)
  if (sha256 !== expectedSha256 || units.some(({ start, end, hash }, i) => bodies[i].length !== end - start || digest(bodies[i]) !== hash)) {
    throw new Error('AUTHOR_READING_SOURCE_CHANGED')
  }
  return bodies
}
