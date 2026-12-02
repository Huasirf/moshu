import { BrowserWindow, dialog, ipcMain } from 'electron'
import type { LegacyArchiveQuery, LegacyImportCommit } from '../../src/shared/author-legacy-import'
import type { AuthorLegacyImportService } from '../services/author-legacy-import'

export function registerLegacyImportHandlers(getService: () => AuthorLegacyImportService) {
  ipcMain.handle('author-legacy:choose', async ({ sender }) => {
    const window = BrowserWindow.fromWebContents(sender)
    if (!window) return null
    const chosen = await dialog.showOpenDialog(window, { properties: ['openDirectory'] })
    if (chosen.canceled || !chosen.filePaths[0] || sender.isDestroyed()) return null
    const service = getService()
    const preview = await service.preview(chosen.filePaths[0], sender.id)
    if (!sender.isDestroyed()) return preview
    service.clearSender(sender.id)
    return null
  })
  ipcMain.handle('author-legacy:commit', ({ sender }, input: LegacyImportCommit) => getService().confirm(input, sender.id))
  ipcMain.handle('author-legacy:list', (_event, query?: LegacyArchiveQuery) => getService().list(query))
  ipcMain.handle('author-legacy:detail', (_event, id: string) => getService().detail(id))
}
