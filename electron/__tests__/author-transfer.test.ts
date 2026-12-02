import Database from 'better-sqlite3'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AuthorTransferService } from '../services/author-transfer-service'
import { AuthorJobRepository } from '../repositories/author-job-repository'
import { AuthorMemoryRepository } from '../repositories/author-memory-repository'
import { applyScheduledAuthorRestore } from '../services/author-restore-startup'
import { createAuthorBackup } from '../services/author-backup-service'

describe('作者备份与加密同步目录', () => {
  let dir: string
  let db: Database.Database
  let transfer: AuthorTransferService
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'moshu-transfer-test-'))
    db = new Database(join(dir, 'author-core.sqlite'))
    new AuthorJobRepository(db)
    transfer = new AuthorTransferService(db, dir)
  })
  afterEach(async () => {
    transfer.close()
    if (db.open) db.close()
    await rm(dir, { recursive: true, force: true })
  })
  it('合并同时触发的快照，只轮换作者备份，重开保留策略', async () => {
    transfer.configure({ enabled: true, intervalHours: 24, keep: 1 })
    const first = transfer.backupNow()
    expect(transfer.backupNow()).toBe(first)
    const state = await first
    expect(state.lastAt).toEqual(expect.any(Number))
    await writeFile(join(state.directory, '用户文件.sqlite'), '保留')
    await transfer.backupNow()
    expect(await readdir(state.directory)).toHaveLength(2)
    expect(await readFile(join(state.directory, '用户文件.sqlite'), 'utf8')).toBe('保留')
    transfer.close()
    transfer = new AuthorTransferService(db, dir)
    expect(transfer.state()).toMatchObject({ enabled: true, keep: 1, intervalHours: 24 })
  })
  it('验证密文、密码和删除记录后才交付独立恢复副本', async () => {
    const password = 'synthetic-fish-backup'
    const privateText = 'fixture-sensitive-source-content'
    const memory = new AuthorMemoryRepository(db)
    const scope = { authorId: 'local-author', bookId: null }
    const note = memory.propose({ ...scope, text: privateText, kind: 'technique', title: '测试', sourceLabel: '隔离资料', sourceFingerprint: privateText })
    const envelope = join(dir, 'encrypted.moshu-author')
    const output = join(dir, 'restored.sqlite')
    await transfer.exportEncrypted(envelope, password)
    const encrypted = await readFile(envelope)
    expect(encrypted.includes(Buffer.from(privateText))).toBe(false)
    await expect(transfer.exportEncrypted(envelope, password)).rejects.toMatchObject({ code: 'EEXIST' })
    await expect(transfer.importEncrypted(envelope, 'wrong-password', output)).rejects.toThrow('无法解密')
    expect(await readdir(dir)).not.toContain('restored.sqlite')
    memory.mutate(scope, { id: note.id, expectedRevision: note.revision, action: 'delete' })
    await transfer.importEncrypted(envelope, password, output)
    expect((await readFile(output)).includes(Buffer.from(privateText))).toBe(false)
    const restored = new Database(output, { readonly: true })
    try {
      expect(restored.prepare('SELECT status FROM author_memories WHERE id=?').pluck().get(note.id)).toBe('deleted')
      expect(restored.pragma('integrity_check(1)', { simple: true })).toBe('ok')
    } finally { restored.close() }
    encrypted[encrypted.length - 1] ^= 1
    await writeFile(envelope, encrypted)
    await expect(transfer.importEncrypted(envelope, password, output)).rejects.toThrow('无法解密')
  })

  it('重启切换前复查删除，留下回退库，取消后不切换', async () => {
    const scope = { authorId: 'local-author', bookId: null }
    const repo = new AuthorMemoryRepository(db)
    const add = (title: string) => repo.propose({ ...scope, text: title, title, kind: 'technique', sourceLabel: '合成',
      sourceFingerprint: title })
    const removed = add('安排恢复后又删除的一条')
    const source = join(dir, 'picked.sqlite')
    const manifest = await createAuthorBackup(db, source)
    const newer = add('留在切换前副本')
    await transfer.scheduleRestore(source, manifest.sha256)
    expect(transfer.state().restorePending).toBe(true)
    await transfer.cancelRestore()
    expect(transfer.state().restorePending).toBe(false)
    await transfer.scheduleRestore(source, manifest.sha256)
    repo.mutate(scope, { id: removed.id, expectedRevision: removed.revision, action: 'delete' })
    transfer.close()
    db.close()
    await applyScheduledAuthorRestore(dir)
    await applyScheduledAuthorRestore(dir)
    db = new Database(join(dir, 'author-core.sqlite'))
    const restored = new AuthorMemoryRepository(db)
    expect(restored.get(scope, removed.id)?.status).toBe('deleted')
    expect(restored.get(scope, newer.id)).toBeUndefined()
    transfer = new AuthorTransferService(db, dir)
    expect(transfer.state()).toMatchObject({ restorePending: false, restoreMessage: expect.stringContaining('已恢复作者库') })
    const backups = await readdir(transfer.state().directory)
    expect(backups).toHaveLength(1)
    const prev = new Database(join(transfer.state().directory, backups[0]))
    try { expect(new AuthorMemoryRepository(prev).get(scope, newer.id)?.title).toBe(newer.title) }
    finally { prev.close() }
  })
})
