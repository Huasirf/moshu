import type Database from 'better-sqlite3'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto'
import { constants, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, open, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { transferLimits, type TransferSettings, type TransferState } from '../../src/shared/author-transfer'
import { createAuthorBackup, prepareAuthorRestore } from './author-backup-service'
import { cancelAuthorRestore, previewRestore, restoreStatus, scheduleAuthorRestore } from './author-restore-startup'

// Fixed crypto suite for format 1. Header, salt and IV are authenticated along with the ciphertext.
const magic = Buffer.from('MOSHU-AUTHOR\x01', 'ascii')
const headerSize = magic.length + 16 + 12
const tagSize = 16
const ownedSnapshot = /^author-\d{13}-[0-9a-f-]{36}\.sqlite$/
const defaults: TransferSettings = { enabled: false, intervalHours: 24, keep: 7 }

function validate(input: TransferSettings) {
  if (!input || typeof input.enabled !== 'boolean' || !Number.isInteger(input.intervalHours) ||
    input.intervalHours < transferLimits.intervalHours[0] || input.intervalHours > transferLimits.intervalHours[1] ||
    !Number.isInteger(input.keep) || input.keep < transferLimits.keep[0] || input.keep > transferLimits.keep[1]) {
    throw new Error('备份间隔须为 1–720 小时，保留数量须为 1–30 份。')
  }
  return { enabled: input.enabled, intervalHours: input.intervalHours, keep: input.keep }
}

function deriveKey(password: string, salt: Buffer) {
  if (typeof password !== 'string' || password.length < transferLimits.passphrase[0] || password.length > transferLimits.passphrase[1]) {
    throw new Error('请输入 10–512 个字符的备份密码。')
  }
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, key) => err ? reject(err) : resolve(key))
  })
}

async function encrypt(source: string, output: string, password: string) {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const header = Buffer.concat([magic, salt, iv])
  const key = await deriveKey(password, salt)
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(header)
    const file = await open(output, 'wx', 0o600)
    try {
      await file.writeFile(header)
      await pipeline(createReadStream(source), cipher, createWriteStream(output, { flags: 'r+', start: header.length }))
      const { size } = await file.stat()
      await file.write(cipher.getAuthTag(), 0, tagSize, size)
      await file.sync()
    } finally { await file.close() }
  } finally { key.fill(0) }
}

async function decrypt(source: string, output: string, password: string) {
  const file = await open(source, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size <= headerSize + tagSize) throw new Error('备份格式无效。')
    const header = Buffer.alloc(headerSize)
    const tag = Buffer.alloc(tagSize)
    if ((await file.read(header, 0, headerSize, 0)).bytesRead !== headerSize ||
      !header.subarray(0, magic.length).equals(magic) ||
      (await file.read(tag, 0, tagSize, info.size - tagSize)).bytesRead !== tagSize) throw new Error('备份格式无效。')
    const key = await deriveKey(password, header.subarray(magic.length, magic.length + 16))
    try {
      const cipher = createDecipheriv('aes-256-gcm', key, header.subarray(-12))
      cipher.setAAD(header)
      cipher.setAuthTag(tag)
      await pipeline(file.createReadStream({ start: headerSize, end: info.size - tagSize - 1, autoClose: false }),
        cipher, createWriteStream(output, { flags: 'wx', mode: 0o600 }))
    } catch {
      throw new Error('无法解密，请检查密码与备份文件是否完整。')
    } finally { key.fill(0) }
  } finally { await file.close() }
}

export class AuthorTransferService {
  private readonly configFile: string
  private readonly directory: string
  private config: TransferSettings & { lastAt: number | null; lastError: string | null } = { ...defaults, lastAt: null, lastError: null }
  private readonly timer: ReturnType<typeof setInterval>
  private pending?: Promise<TransferState>
  private retryAfter = 0
  private closed = false

  constructor(private readonly db: Database.Database, private readonly root: string) {
    this.configFile = join(root, 'author-backup-policy.json')
    this.directory = join(root, 'backups', 'author')
    if (existsSync(this.configFile)) {
      try {
        const stored = JSON.parse(readFileSync(this.configFile, 'utf8'))
        this.config = { ...validate(stored), lastAt: Number.isSafeInteger(stored.lastAt) ? stored.lastAt : null,
          lastError: typeof stored.lastError === 'string' ? stored.lastError : null }
      } catch { this.config.lastError = '无法读取自动备份设置，请重新保存。' }
    }
    this.timer = setInterval(() => this.tick(), 60_000)
    this.timer.unref()
  }

  close() {
    this.closed = true
    clearInterval(this.timer)
  }

  state(): TransferState { return { ...this.config, directory: this.directory, ...restoreStatus(this.root) } }

  previewRestore(source: string) { return previewRestore(this.db, source) }
  scheduleRestore(source: string, sha256: string) { return scheduleAuthorRestore(this.root, this.db, source, sha256) }
  cancelRestore() { return cancelAuthorRestore(this.root) }

  configure(input: TransferSettings) {
    this.persist({ ...this.config, ...validate(input) })
    this.tick()
    return this.state()
  }

  private persist(next: typeof this.config) {
    mkdirSync(dirname(this.configFile), { recursive: true })
    const temporary = this.configFile + '.tmp'
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 })
    renameSync(temporary, this.configFile)
    this.config = next
  }

  private tick() {
    const now = Date.now()
    if (!this.closed && this.config.enabled && now >= this.retryAfter &&
        now - (this.config.lastAt ?? 0) >= this.config.intervalHours * 3_600_000) {
      void this.backupNow().catch(() => { this.retryAfter = Date.now() + 15 * 60_000 })
    }
  }

  backupNow(): Promise<TransferState> {
    if (this.closed) return Promise.reject(new Error('作者库已关闭。'))
    return this.pending ??= this.snapshot().finally(() => { this.pending = undefined })
  }

  private async snapshot() {
    try {
      await mkdir(this.directory, { recursive: true })
      const name = 'author-' + Date.now() + '-' + randomUUID() + '.sqlite'
      await createAuthorBackup(this.db, join(this.directory, name))
      const owned = (await readdir(this.directory, { withFileTypes: true })).filter(item => item.isFile() && ownedSnapshot.test(item.name))
        .map(item => item.name).sort().reverse()
      for (const stale of owned.slice(this.config.keep)) await rm(join(this.directory, stale), { force: true })
      this.persist({ ...this.config, lastAt: Date.now(), lastError: null })
      return this.state()
    } catch (error) {
      this.persist({ ...this.config, lastError: error instanceof Error ? error.message : '写入备份失败。' })
      throw error
    }
  }

  async exportEncrypted(destination: string, password: string) {
    const scratch = await mkdtemp(join(tmpdir(), 'moshu-author-export-'))
    const partial = join(dirname(destination), '.' + basename(destination) + '-' + randomUUID() + '.part')
    try {
      const snapshot = join(scratch, 'snapshot.sqlite')
      await createAuthorBackup(this.db, snapshot)
      await encrypt(snapshot, partial, password)
      // Publish a completed envelope without replacing a file chosen in another window.
      try { await link(partial, destination) }
      catch (error) {
        if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
        await copyFile(partial, destination, constants.COPYFILE_EXCL)
      }
    } finally {
      await rm(partial, { force: true })
      await rm(scratch, { recursive: true, force: true })
    }
  }

  async importEncrypted(source: string, password: string, destination: string) {
    const scratch = await mkdtemp(join(tmpdir(), 'moshu-author-decrypt-'))
    try {
      const snapshot = join(scratch, 'decrypted.sqlite')
      await decrypt(source, snapshot, password)
      const restored = await prepareAuthorRestore(this.db, { sourcePath: snapshot, stagingDirectory: scratch })
      await copyFile(restored.stagePath, destination, constants.COPYFILE_EXCL)
    } finally { await rm(scratch, { recursive: true, force: true }) }
  }
}
