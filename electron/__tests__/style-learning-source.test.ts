import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rmdir, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareBookStyleSource, prepareStyleTextSource } from '../services/style-learning-source'

describe('style learning source preview', () => {
  let temp: string

  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), 'moshu-style-learning-'))
  })

  afterEach(async () => {
    for (const fixture of await readdir(temp)) await unlink(join(temp, fixture))
    await rmdir(temp)
  })

  async function writeFixture(name: string, data: Buffer | string) {
    const filePath = join(temp, name)
    await writeFile(filePath, data)
    return filePath
  }

  it('bounds evenly spaced samples, hashes the source bytes and reports exact normalized positions', async () => {
    const lines = Array.from({ length: 14_000 }, (_, index) => `第 ${index + 1} 行：船铃响了。🛶`)
    const source = lines.join('\r\n')
    const raw = Buffer.from(source)
    const text = lines.join('\n')
    const path = await writeFixture('选定样本.TXT', raw)
    const preview = await prepareStyleTextSource(path)
    expect(preview).toEqual(await prepareStyleTextSource(path))
    expect(preview).toMatchObject({
      kind: 'txt', title: '选定样本.TXT', sizeBytes: raw.length, encoding: 'utf-8',
      sha256: createHash('sha256').update(raw).digest('hex'),
    })
    expect(preview.excerpts).toHaveLength(4)
    preview.excerpts.forEach((excerpt, index) => {
      expect(excerpt.start).toBeGreaterThanOrEqual(Math.floor((text.length * index) / 4))
      expect(excerpt.end).toBeLessThanOrEqual(Math.floor((text.length * (index + 1)) / 4))
      expect(excerpt.startLine).toBe(text.slice(0, excerpt.start).split('\n').length)
      expect(excerpt.endLine).toBe(text.slice(0, excerpt.end - 1).split('\n').length)
      expect(excerpt.text.length).toBeLessThanOrEqual(480)
      expect(excerpt.text).toBe(text.slice(excerpt.start, excerpt.end))
      expect(Buffer.from(excerpt.text).toString()).toBe(excerpt.text)
    })
    expect(JSON.stringify(preview)).not.toContain(temp)
  })

  it.each([
    ['utf-8-bom', Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('中文正文\r\n中文')],
    ['utf-16le', Buffer.from([0xff, 0xfe]), Buffer.from('中文正文\r\n中文', 'utf16le')],
    ['utf-16be', Buffer.from([0xfe, 0xff]), Buffer.from('中文正文\r\n中文', 'utf16le').swap16()],
    ['gb18030', Buffer.alloc(0), Buffer.from('d6d0cec4d5fdcec40d0ad6d0cec4', 'hex')],
  ] as const)('reads %s without treating the BOM as a character', async (encoding, bom, body) => {
    const raw = Buffer.concat([bom, body])
    const path = await writeFixture('book.txt', raw)
    const preview = await prepareStyleTextSource(path)
    const text = '中文正文\n中文'
    expect(preview).toMatchObject({ encoding, sizeBytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex') })
    expect(preview.excerpts).toHaveLength(1)
    expect(preview.excerpts[0].text).toBe(text.slice(preview.excerpts[0].start, preview.excerpts[0].end))
  })

  it('normalizes CRLF which straddles a storage read', async () => {
    const line = 'x'.repeat((64 * 1024) - 1)
    const rest = 'Y'.repeat(39_322)
    const text = line + '\n' + rest
    const path = await writeFixture('book.txt', line + '\r\n' + rest)
    const preview = await prepareStyleTextSource(path)
    expect(preview.excerpts.some(sample => sample.start < line.length && sample.end > line.length)).toBe(true)
    for (const sample of preview.excerpts) {
      expect(sample.text).toBe(text.slice(sample.start, sample.end))
      expect(sample.endLine).toBe(text.slice(0, sample.end - 1).split('\n').length)
    }
  })

  it('rejects empty, binary, malformed marked, non-TXT and oversized files without leaking their paths', async () => {
    await expect(prepareStyleTextSource(await writeFixture('empty.txt', ' \t\r\n'))).rejects.toThrow(/^STYLE_SOURCE_EMPTY$/)
    await expect(prepareStyleTextSource(await writeFixture('binary.txt', Buffer.from([65, 0, 66]))))
      .rejects.toThrow(/^STYLE_SOURCE_BINARY$/)
    await expect(prepareStyleTextSource(await writeFixture('broken.txt', Buffer.from([0xef, 0xbb, 0xbf, 0xc0]))))
      .rejects.toThrow(/^STYLE_SOURCE_ENCODING$/)
    await expect(prepareStyleTextSource(await writeFixture('not-text.dat', '普通文本'))).rejects.toThrow(/^STYLE_SOURCE_FILE_TYPE$/)
    await expect(prepareStyleTextSource(join(temp, 'missing.txt'))).rejects.toThrow(/^STYLE_SOURCE_READ_FAILED$/)

    const oversized = await writeFixture('oversized.txt', '')
    await truncate(oversized, 32 * 1024 * 1024 + 1)
    await expect(prepareStyleTextSource(oversized)).rejects.toThrow(/^STYLE_SOURCE_TOO_LARGE$/)
  })

  it('limits the book preview to its specific style fields and filters marked long examples', () => {
    const input = {
      bookId: 'book-a', title: '试写书', prose: '只有正文才有的文字',
      writingStyle: '用人物平时会说的词。\n> 这里是直接引用的长例句。\n示例：不要进入抽取。',
      activeProfile: { promptHint: '```txt\n从外书复制的段落\n```\n动作之后交代结果。', rules: ['对话要看身份', ...Array(5).fill('长'.repeat(500))] },
    }
    const preview = prepareBookStyleSource(input)
    expect(preview).toMatchObject({
      kind: 'book', bookId: 'book-a', title: '试写书',
      fields: [
        { key: 'writingStyle', text: '用人物平时会说的词。', truncated: true },
        { key: 'promptHint', text: '动作之后交代结果。', truncated: true },
        { key: 'rules', truncated: true },
      ],
    })
    expect(preview.fields[2].text.length).toBeLessThanOrEqual(1200)
    expect(JSON.stringify(preview)).not.toMatch(/只有正文|长例句|外书复制|进入抽取/)
    expect(prepareBookStyleSource(input).sha256).toBe(preview.sha256)
    expect(prepareBookStyleSource({ ...input, writingStyle: '改变配置' }).sha256).not.toBe(preview.sha256)
    expect(() => prepareBookStyleSource({ bookId: 'book-a', title: '试写书' })).toThrow('STYLE_SOURCE_EMPTY')
  })
})
