import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import Database from 'better-sqlite3'
import { resolve } from 'node:path'
import { MOSHU_HOME } from '../utils/config-utils'
import { activeCycle, cancelCycle, cycleState, previousCycleInventory, scheduleCycle } from '../services/author-cycle'
import { AuthorCycleLearningMigration } from '../services/author-cycle-learning-migration'
import { AuthorExperienceRepository } from '../repositories/author-experience-repository'
import { AuthorMemoryRepository } from '../repositories/author-memory-repository'
import { AuthorLearningPolicy } from '../services/author-learning-policy'
import { authorStudio } from '../services/author-studio-service'

let migrationTarget: { cycleId: string; path: string; db: Database.Database; service: AuthorCycleLearningMigration } | undefined

function getLearningMigration() {
  const state = cycleState(MOSHU_HOME)
  if (state.pending) throw new Error('AUTHOR_CYCLE_SWITCH_PENDING')
  if (state.id === 'legacy') throw new Error('AUTHOR_CYCLE_MIGRATION_NEW_CYCLE_REQUIRED')
  const cycle = activeCycle(MOSHU_HOME)
  const path = resolve(cycle.home, 'author-core.sqlite')
  if (!migrationTarget || migrationTarget.path !== path || migrationTarget.cycleId !== cycle.id) {
    migrationTarget?.db.close()
    migrationTarget = undefined
    const db = new Database(path, { fileMustExist: true })
    try {
      db.pragma('foreign_keys = ON')
      db.pragma('busy_timeout = 5000')
      new AuthorExperienceRepository(db)
      new AuthorLearningPolicy(db, 'local-author')
      new AuthorMemoryRepository(db)
      migrationTarget = { cycleId: cycle.id, path, db, service: new AuthorCycleLearningMigration(db) }
    }
    catch (error) { db.close(); throw error }
  }
  return migrationTarget
}

function readSourceCycle(path: string) {
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try {
    const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='author_cycle_identity'").get()
    if (!exists) throw new Error('AUTHOR_CYCLE_SOURCE_IDENTITY_REQUIRED')
    const cycle = db.prepare('SELECT id FROM author_cycle_identity WHERE singleton=1').pluck().get()
    if (typeof cycle !== 'string' || !cycle) throw new Error('AUTHOR_CYCLE_SOURCE_IDENTITY_REQUIRED')
    return cycle
  } finally { db.close() }
}

export function registerAuthorCycleController() {
  const previewTokens = new WeakMap<Electron.WebContents, string>()
  ipcMain.handle('author-core:cycle-status', () => cycleState(MOSHU_HOME))
  ipcMain.handle('author-core:cycle-schedule', (_event, expected: string) => scheduleCycle(MOSHU_HOME, expected))
  ipcMain.handle('author-core:cycle-cancel', () => cancelCycle(MOSHU_HOME))
  ipcMain.handle('author-core:cycle-previous-inventory', () => previousCycleInventory(MOSHU_HOME))
  ipcMain.handle('author-core:cycle-open-inventory', async () => {
    const file = activeCycle(MOSHU_HOME).previousInventory
    if (file) shell.showItemInFolder(file)
  })
  ipcMain.handle('author-core:learning-migration-preview', async event => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return null
    const current = cycleState(MOSHU_HOME)
    if (current.pending) throw new Error('AUTHOR_CYCLE_SWITCH_PENDING')
    if (current.id === 'legacy') throw new Error('AUTHOR_CYCLE_MIGRATION_NEW_CYCLE_REQUIRED')
    previewTokens.delete(event.sender)
    const selection = await dialog.showOpenDialog(window, {
      properties: ['openFile'],
      filters: [{ name: 'Author cycle SQLite', extensions: ['sqlite'] }],
    })
    if (selection.canceled || !selection.filePaths[0] || event.sender.isDestroyed()) return null
    const target = getLearningMigration()
    const sourcePath = resolve(selection.filePaths[0])
    if (sourcePath === target.path) throw new Error('AUTHOR_CYCLE_SOURCE_IS_ACTIVE')
    const sourceCycle = readSourceCycle(sourcePath)
    const preview = target.service.preview(sourcePath, { expectedSourceCycle: sourceCycle, targetCycle: target.cycleId })
    previewTokens.set(event.sender, preview.token)
    return preview
  })
  ipcMain.handle('author-core:learning-migration-commit', (event, token: string) => {
    if (typeof token !== 'string' || token !== previewTokens.get(event.sender)) throw new Error('AUTHOR_CYCLE_MIGRATION_INVALID_TOKEN')
    return getLearningMigration().service.commit(token)
  })
  ipcMain.handle('author-core:learning-migration-batches', () => getLearningMigration().service.batches())
  ipcMain.handle('author-core:learning-migration-rollback', (_event, batchId: string) => {
    if (typeof batchId !== 'string' || batchId.length > 128) throw new Error('AUTHOR_CYCLE_MIGRATION_INVALID_BATCH')
    return getLearningMigration().service.rollback(batchId)
  })
  ipcMain.handle('author-core:reading-note-history', (_event, id: string) => {
    const repo = authorStudio.reading().repository
    const note = repo.note(id)
    return note ? repo.history(note.sourceId, id) : []
  })
}
