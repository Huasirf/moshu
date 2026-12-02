import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { transferLimits, type TransferSettings } from '../../src/shared/author-transfer'
import type { AuthorTransferService } from '../services/author-transfer-service'

const encryptedBackup = { name: 'MoShu encrypted author backup', extensions: ['moshu-author'] }
const authorDatabase = { name: 'MoShu author database', extensions: ['sqlite'] }

export function registerTransferHandlers(getService: () => AuthorTransferService) {
  let selecting = false
  async function withWindow(event: IpcMainInvokeEvent, run: (window: BrowserWindow) => Promise<boolean>) {
    if (selecting) throw new Error('AUTHOR_TRANSFER_BUSY')
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return false
    selecting = true
    try { return await run(window) }
    finally { selecting = false }
  }

  function validatePassphrase(value: unknown) {
    const [minimum, maximum] = transferLimits.passphrase
    if (typeof value !== 'string' || value.length < minimum || value.length > maximum) {
      throw new Error('AUTHOR_TRANSFER_INVALID_PASSPHRASE')
    }
    return value
  }

  ipcMain.handle('author-core:transfer-state', () => getService().state())
  ipcMain.handle('author-core:transfer-configure', (_event, input: TransferSettings) => getService().configure(input))
  ipcMain.handle('author-core:transfer-backup-now', () => getService().backupNow())
  ipcMain.handle('author-core:transfer-encrypt', (event, passphrase: unknown) => withWindow(event, async window => {
    const secret = validatePassphrase(passphrase)
    const destination = await dialog.showSaveDialog(window, { defaultPath: '墨枢作者库.moshu-author', filters: [encryptedBackup] })
    if (destination.canceled || !destination.filePath || event.sender.isDestroyed()) return false
    await getService().exportEncrypted(destination.filePath, secret)
    return true
  }))
  ipcMain.handle('author-core:transfer-decrypt', (event, passphrase: unknown) => withWindow(event, async window => {
    const secret = validatePassphrase(passphrase)
    const source = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [encryptedBackup] })
    if (source.canceled || !source.filePaths[0] || event.sender.isDestroyed()) return false
    const destination = await dialog.showSaveDialog(window, { defaultPath: '墨枢作者库-恢复副本.sqlite', filters: [authorDatabase] })
    if (destination.canceled || !destination.filePath || event.sender.isDestroyed()) return false
    await getService().importEncrypted(source.filePaths[0], secret, destination.filePath)
    return true
  }))
  ipcMain.handle('author-core:restore-schedule', event => withWindow(event, async window => {
    const selected = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [authorDatabase] })
    const source = selected.filePaths[0]
    if (selected.canceled || !source || event.sender.isDestroyed()) return false
    const service = getService()
    const preview = await service.previewRestore(source)
    if (event.sender.isDestroyed()) return false
    const confirmation = await dialog.showMessageBox(window, {
      type: 'warning',
      title: '安排作者库恢复',
      message: '下次启动墨枢时将替换当前作者库，切换前的库保存在本机。',
      detail: `已校验 ${Object.keys(preview.tableCounts).length} 张表，重放删除 ${preview.replayedDeletions} 条，暂停计划 ${preview.pausedSchedules} 项。`,
      buttons: ['取消', '安排下次启动恢复'],
      cancelId: 0,
      defaultId: 0,
      noLink: true,
    })
    if (confirmation.response !== 1 || event.sender.isDestroyed()) return false
    await service.scheduleRestore(source, preview.sourceSha256)
    return true
  }))
  ipcMain.handle('author-core:restore-cancel', () => getService().cancelRestore())
}
