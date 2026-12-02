import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { constants } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createAuthorBackup, prepareAuthorRestore } from './author-backup-service'

const pendingDirectory = (root: string) => join(root, 'author-restore-pending')
const resultFile = (root: string) => join(root, 'author-restore-result.json')

export function restoreStatus(root: string) {
  let restoreMessage: string | null = null
  try {
    const saved = JSON.parse(readFileSync(resultFile(root), 'utf8'))
    if (typeof saved === 'string') restoreMessage = saved
  } catch { /* No previous restore result. */ }
  return { restorePending: existsSync(join(pendingDirectory(root), 'request.json')), restoreMessage }
}

export async function previewRestore(db: Database.Database, sourcePath: string) {
  const { stagePath: _stage, stagingDirectory, ...preview } = await prepareAuthorRestore(db, { sourcePath, stagingDirectory: tmpdir() })
  await rm(stagingDirectory, { recursive: true, force: true })
  return preview
}

export async function scheduleAuthorRestore(root: string, db: Database.Database, source: string, expectedSha256: string) {
  const temp = await mkdtemp(join(root, '.prepare-author-restore-'))
  try {
    const sourcePath = join(temp, 'source.sqlite')
    await copyFile(source, sourcePath, constants.COPYFILE_EXCL)
    const preview = await prepareAuthorRestore(db, { sourcePath, expectedSha256, stagingDirectory: temp })
    await rm(preview.stagingDirectory, { recursive: true, force: true })
    await writeFile(join(temp, 'request.json'), JSON.stringify({ sha256: preview.sourceSha256 }), { mode: 0o600 })
    await rename(temp, pendingDirectory(root))
  } finally { await rm(temp, { recursive: true, force: true }) }
}

export async function cancelAuthorRestore(root: string) {
  await rm(pendingDirectory(root), { recursive: true, force: true })
}

/** Runs under the single-instance lock, before author repositories or renderer IPC are opened. */
export async function applyScheduledAuthorRestore(root: string) {
  const pending = pendingDirectory(root)
  if (!existsSync(join(pending, 'request.json'))) return
  const marker = join(pending, 'committing.json')
  const replacement = join(pending, 'replacement.sqlite')
  const livePath = join(root, 'author-core.sqlite')
  let message: string
  try {
    if (existsSync(marker)) {
      // Atomic replacement consumes the candidate. A crash on either side can be resolved without applying twice.
      const { previous } = JSON.parse(await readFile(marker, 'utf8'))
      message = existsSync(replacement) ? '上次恢复在切换前中断，原作者库仍在使用。' : '已恢复作者库。切换前的副本：' + basename(previous)
    } else {
      const { sha256 } = JSON.parse(await readFile(join(pending, 'request.json'), 'utf8'))
      if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error('恢复请求损坏。')
      const previous = 'before-restore-' + randomUUID() + '.sqlite'
      const backups = join(root, 'backups', 'author')
      const live = new Database(livePath, { fileMustExist: true })
      try {
        live.pragma('busy_timeout = 1000')
        if (live.pragma('journal_mode = DELETE', { simple: true }) !== 'delete') throw new Error('作者库正在使用。')
        await mkdir(backups, { recursive: true })
        await createAuthorBackup(live, join(backups, previous))
        const prepared = await prepareAuthorRestore(live, {
          sourcePath: join(pending, 'source.sqlite'), expectedSha256: sha256, stagingDirectory: pending,
        })
        await rename(prepared.stagePath, replacement)
      } finally { live.close() }
      await writeFile(marker, JSON.stringify({ previous }), { flag: 'wx', mode: 0o600 })
      await rename(replacement, livePath)
      message = '已恢复作者库。切换前的副本：' + join(backups, previous)
    }
  } catch (error) {
    message = '作者库恢复未完成：' + (error instanceof Error ? error.message : '恢复文件不可用。')
  }
  await writeFile(resultFile(root), JSON.stringify(message), { mode: 0o600 })
  await cancelAuthorRestore(root)
}
