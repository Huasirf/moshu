import Database from 'better-sqlite3'
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AuthorJobRepository } from '../repositories/author-job-repository'
import { createAuthorBackup } from '../services/author-backup-service'
import { AuthorLegacyImportService } from '../services/author-legacy-import'
import { AuthorRoomService } from '../services/author-room-service'

const teardown: Array<() => Promise<void>> = []

async function fixture() {
  const scratch = await realpath(tmpdir())
  const root = await mkdtemp(join(scratch, 'moshu-legacy-qa-'))
  const db = new Database(':memory:')
  let visible = true
  let now = Date.now()
  const service = new AuthorLegacyImportService(db, 'qa-author', { diaryVisible: () => visible, now: () => now })
  const write = async (key: string, text: string) => {
    const file = join(root, ...key.split('/'))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, text, 'utf8')
    return file
  }
  teardown.push(async () => {
    service.close()
    db.close()
    if (dirname(root) === scratch && basename(root).startsWith('moshu-legacy-qa-')) await rm(root, { recursive: true, force: true })
  })
  return { db, root, service, write, hide: () => { visible = false }, advance: () => { now += 301_000 } }
}

afterEach(async () => { for (const close of teardown.splice(0)) await close() })

describe('dsh-fish private archive', () => {
  it('uses isolated archive records, respects official filenames, and preserves distinct work revisions', async () => {
    const { root, service, write, db } = await fixture()
    await write('config.json', '{ "diary": { "visible": true }, "sensitive": "never copy this" }')
    await write('diary/2026-11-23.md', '日记正文')
    await write('out/2026-11-23.md', '# 观察日报\n今日访问两次。\n\n## 她的日记\n旧日报里的私密正文')
    await write('works/w_1/v1-纸船 试作.md', '# 纸船\n第一版')
    await write('works/w_1/v2-纸船 试作.md', '# 纸船\n第二版')
    await write('private/session.md', '私人聊天内容')
    await write('diary/2026-02-31.md', '无效日期')
    const preview = await service.preview(root, 44)
    expect(preview.diaryVisible).toBe(true)
    expect(preview.files).toHaveLength(4)
    expect(JSON.stringify(preview)).not.toContain(root)
    expect(JSON.stringify(preview)).not.toContain('日记正文')
    const keys = preview.files.map(item => item.key)
    await expect(service.confirm({ token: preview.token, keys }, 45)).rejects.toThrow('AUTHOR_LEGACY_PREVIEW_EXPIRED')
    await expect(service.confirm({ token: preview.token, keys: ['../config.json'] }, 44)).rejects.toThrow('AUTHOR_LEGACY_INVALID_SELECTION')
    expect(await service.confirm({ token: preview.token, keys }, 44)).toEqual({ imported: 4, alreadyImported: 0 })
    expect(await service.confirm({ token: preview.token, keys }, 44)).toEqual({ imported: 4, alreadyImported: 0 })
    const second = await service.preview(root, 44)
    expect(second.files.every(item => item.alreadyImported)).toBe(true)
    expect(await service.confirm({ token: second.token, keys }, 44)).toEqual({ imported: 0, alreadyImported: 4 })
    const works = service.list({ kind: 'work' }).entries
    expect(works.map(entry => entry.title)).toEqual(['纸船 试作 · v2', '纸船 试作 · v1'])
    expect(service.detail(works[1].id)?.body).toContain('第一版')
    const report = service.detail(service.list({ kind: 'report' }).entries[0].id)
    expect(report?.body).toContain('今日访问两次。')
    expect(report?.body).not.toContain('旧日报里的私密正文')
    expect(new AuthorLegacyImportService(db, 'different-author').detail(works[0].id)).toBeNull()
  })

  it('enforces current source and local diary permissions through preview and commit', async () => {
    const { root, service, write, hide } = await fixture()
    await write('diary/2026-11-23.md', '日记正文')
    await write('out/2026-11-23.md', '日报正文')
    expect((await service.preview(root, 1)).files.map(item => item.kind)).toEqual(['report'])
    await write('config.json', '{"diary":{"visible":true}}')
    const preview = await service.preview(root, 1)
    await write('config.json', '{"diary":{"visible":false}}')
    await expect(service.confirm({ token: preview.token, keys: preview.files.map(item => item.key) }, 1)).rejects.toThrow('AUTHOR_LEGACY_DIARY_HIDDEN')
    expect(service.list().entries).toEqual([])
    expect(await service.confirm({ token: preview.token, keys: ['out/2026-11-23.md'] }, 1)).toEqual({ imported: 1, alreadyImported: 0 })
    await write('config.json', '{"diary":{"visible":true}}')
    const newer = await service.preview(root, 1)
    await service.confirm({ token: newer.token, keys: ['diary/2026-11-23.md'] }, 1)
    const id = service.list({ kind: 'diary' }).entries[0].id
    expect(service.detail(id)?.body).toBe('日记正文')
    hide()
    expect(service.list({ kind: 'diary' }).entries).toEqual([])
    expect(service.detail(id)).toBeNull()
  })

  it('rejects stale captures and skips symlinks, hard links, and oversized work files', async () => {
    const { root, service, write, advance } = await fixture()
    await write('out/2026-11-23.md', '原报告')
    await write('works/w_1/v1-超限.md', 'x'.repeat(300_000))
    const outside = await write('separate/private.md', '不应被读取')
    await link(outside, join(root, 'out', '2026-11-24.md'))
    await symlink(join(root, 'separate'), join(root, 'works', 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    const preview = await service.preview(root, 1)
    expect(preview.files.map(item => item.title)).toEqual(['2026-11-23'])
    expect(preview.skipped).toBe(2)
    await write('out/2026-11-23.md', '改报告')
    await expect(service.confirm({ token: preview.token, keys: [preview.files[0].key] }, 1)).rejects.toThrow('AUTHOR_LEGACY_SOURCE_CHANGED')
    const refreshed = await service.preview(root, 1)
    advance()
    await expect(service.confirm({ token: refreshed.token, keys: [refreshed.files[0].key] }, 1)).rejects.toThrow('AUTHOR_LEGACY_PREVIEW_EXPIRED')
    expect(service.list().entries).toEqual([])
  })

  it('includes the authorized archive and residence tables in ordinary author backups', async () => {
    const { root, db, service, write } = await fixture()
    new AuthorJobRepository(db)
    const rooms = new AuthorRoomService(db, 'qa-author', {
      homeThread: () => 'qa-home', timeZone: () => 'UTC', visits: () => ({ items: [], nextBefore: null }),
      generate: async () => ({ text: '合成的梦。', model: 'fixture' }),
    })
    await rooms.change({ action: 'dream', requestId: 'archive-dream' })
    await write('works/w_1/v2-纸船.md', '正文')
    const preview = await service.preview(root, 1)
    await service.confirm({ token: preview.token, keys: [preview.files[0].key] }, 1)
    const destination = join(root, 'backup.sqlite')
    const backup = await createAuthorBackup(db, destination)
    expect(backup.tables).toEqual(expect.arrayContaining(['author_room_dreams', 'author_room_keepsakes', 'author_legacy_archive']))
    const restored = new Database(destination, { readonly: true })
    try {
      expect(restored.prepare('SELECT text FROM author_room_dreams').pluck().get()).toBe('合成的梦。')
      expect(restored.prepare('SELECT title FROM author_legacy_archive').pluck().get()).toBe('纸船 · v2')
    } finally {
      restored.close()
      rooms.close()
    }
  })
})
