import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { indexReadingSource, readReadingUnit } from '../services/author-reading-source'

describe('author reading source', () => {
  let directory: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'moshu-reading-source-'))
  })

  afterEach(async () => {
    for (const name of await readdir(directory)) await unlink(join(directory, name))
    await rmdir(directory)
  })

  async function fixture(data: Buffer | string) {
    const path = join(directory, '素材.txt')
    await writeFile(path, data)
    return path
  }

  it('covers preamble and repeated chapter numbers without sending later chapters', async () => {
    const text = [
      '设定前言',
      '第一章 门口',
      '其一'.repeat(1400),
      '',
      '其二'.repeat(800),
      '第一章 再见',
      '临末哨声',
      '## Chapter 2: Passing',
      '终页标记',
    ].join('\n')
    const raw = Buffer.from(text.replaceAll('\n', '\r\n'))
    const path = await fixture(raw)
    const index = await indexReadingSource(path)
    expect(index.title).toBe('素材.txt')
    expect(index.sha256).toBe(createHash('sha256').update(raw).digest('hex'))
    expect(index.units.map(unit => unit.chapterOrdinal)).toEqual([1, 2, 2, 3, 4])
    expect(index.units[1].title).toBe('第一章 门口')
    expect(index.units[2].title).toBe('第一章 门口')
    expect(index.units[3].title).toBe('第一章 再见')
    expect(index.units[2].start).toBe(text.indexOf('其二'))
    const collected: string[] = []
    for (const [position, unit] of index.units.entries()) {
      const slice = await readReadingUnit(path, index.sha256, unit)
      collected.push(slice)
      expect(slice).toBe(text.slice(unit.start, unit.end))
      expect(unit.startLine).toBe(text.slice(0, unit.start).split('\n').length)
      expect(unit.endLine).toBe(text.slice(0, unit.end - 1).split('\n').length)
      expect(unit.ordinal).toBe(position + 1)
      if (position !== index.units.length - 1) expect(slice).not.toContain('终页标记')
    }
    expect(collected.join('')).toBe(text)
    expect(JSON.stringify(index)).not.toContain('终页标记')
    expect(JSON.stringify(index)).not.toContain(directory)
  })

  it('preserves CRLF at a decode boundary and surrogate pairs at hard cuts', async () => {
    const prefix = 'a'.repeat(3999) + '🛶'
    const line = prefix + 'b'.repeat(65_535 - Buffer.byteLength(prefix))
    const path = await fixture(line + '\r\n## Chapter 2: Bridge\rOne line')
    const { sha256, units } = await indexReadingSource(path)
    expect(units[0].end).toBe(3999)
    expect(units.at(-1)?.chapterOrdinal).toBe(2)
    const pieces = await Promise.all(units.map(unit => readReadingUnit(path, sha256, unit)))
    expect(pieces.join('')).toBe(line + '\n## Chapter 2: Bridge\nOne line')
    expect(pieces[1].startsWith('🛶')).toBe(true)
    expect(pieces.every(piece => piece.length <= 4000 && Buffer.from(piece).toString() === piece)).toBe(true)
  })

  it('joins adjacent duplicated title lines into one chapter without changing the source text', async () => {
    const opening = '第1章 雨水\n\n第1章 雨水火车进站了。\n车厢里亮着灯。\n'
    const second = '第2章 乘客\n第2章 乘客\n她把箱子提下来。'
    const path = await fixture(opening + second)
    const index = await indexReadingSource(path)
    expect(index.units.map(unit => [unit.chapterOrdinal, unit.title])).toEqual([[1, '第1章 雨水'], [2, '第2章 乘客']])
    expect(await readReadingUnit(path, index.sha256, index.units[0])).toBe(opening)
    expect(await readReadingUnit(path, index.sha256, index.units[1])).toBe(second)
    const legacy = await indexReadingSource(path, undefined, { preserveChapterBreaks: true })
    expect(legacy.units.map(unit => unit.chapterOrdinal)).toEqual([1, 2, 3, 4])
    expect(await readReadingUnit(path, legacy.sha256, legacy.units[0])).toBe('第1章 雨水\n\n')
  })

  it.each([
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文正文\r\n中文', 'utf16le')]),
    Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('中文正文\r\n中文', 'utf16le').swap16()]),
    Buffer.from('d6d0cec4d5fdcec40d0ad6d0cec4', 'hex'),
  ])('indexes non-UTF-8 text with the same decoding as the reader', async data => {
    const path = await fixture(data)
    const { sha256, units } = await indexReadingSource(path)
    expect(units).toHaveLength(1)
    expect(await readReadingUnit(path, sha256, units[0])).toBe('中文正文\n中文')
  })

  it('rejects changes outside the selected span and invalid unit bounds', async () => {
    const path = await fixture('第一章\n火车站\n第二章\n白桃')
    const { sha256, units: [first] } = await indexReadingSource(path)
    await expect(readReadingUnit(path, sha256, { ...first, end: first.end + 1 }))
      .rejects.toThrow('AUTHOR_READING_SOURCE_CHANGED')
    await writeFile(path, '第一章\n火车站\n第二章\n南瓜')
    await expect(readReadingUnit(path, sha256, first)).rejects.toThrow('AUTHOR_READING_SOURCE_CHANGED')
  })

  it('does not wrap an intentional cancellation as a file error', async () => {
    const path = await fixture('正文')
    const signal = AbortSignal.abort(new Error('stop'))
    await expect(indexReadingSource(path, signal)).rejects.toThrow(/^stop$/)
  })
})
