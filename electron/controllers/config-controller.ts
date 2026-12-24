import { ipcMain } from 'electron'
import { readJsonFile, writeJsonFile, GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG, MOSHU_HOME } from '../utils/config-utils'
import { GlobalConfig } from '../../src/shared/ipc-channels'
import type { PlatformPolicyDraft, PlatformPolicyEntry } from '../../src/shared/platform-policy'
import { join } from 'node:path'
import { getCurrentProjectPath, getProjectDb } from '../database'
import { createPlatformPolicyService } from '../services/platform-policy-service'

const policyFile = join(MOSHU_HOME, 'writing-policy.json')
const policy = createPlatformPolicyService({
  list: () => {
    const entries = readJsonFile<PlatformPolicyEntry[]>(policyFile, [])
    return Array.isArray(entries) ? entries.filter(entry => entry && typeof entry.id === 'string' &&
      (entry.kind === 'prose' || entry.kind === 'review') && typeof entry.text === 'string') : []
  },
  save: entries => writeJsonFile(policyFile, entries),
  projectPath: getCurrentProjectPath,
  projectIdentity: getProjectDb,
})

export function registerConfigController() {
  ipcMain.handle('policy:list', () => policy.list())
  ipcMain.handle('policy:prepare', (_event, input: PlatformPolicyDraft) => policy.prepare(input))
  ipcMain.handle('policy:publish', (_event, id: string) => policy.publish(id))
  ipcMain.handle('policy:cancel', (_event, id: string) => policy.cancel(id))
  ipcMain.handle('policy:remove', (_event, id: string) => policy.remove(id))

  /** 读取全局配置 */
  ipcMain.handle('config:get', async () => {
    return readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
  })

  /** 保存全局配置 */
  ipcMain.handle('config:set', async (_event, config: Partial<GlobalConfig>) => {
    try {
      const existing = readJsonFile<GlobalConfig>(GLOBAL_CONFIG_PATH, DEFAULT_GLOBAL_CONFIG)
      const updated = { ...existing, ...config }
      writeJsonFile(GLOBAL_CONFIG_PATH, updated)
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  /** 获取 F:\MoShu\config 路径 */
  ipcMain.handle('config:get-moshu-home', async () => {
    return MOSHU_HOME
  })
}
