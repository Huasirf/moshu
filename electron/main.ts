import { app, BrowserWindow, shell } from 'electron'
import { registerIPCHandlers } from './ipc-handlers'
import { powerMonitor } from 'electron'
import { registerMCPHandlers } from './mcp/mcp-ipc-bridge'
import { mcpManager } from './mcp/mcp-manager'
import { closeProjectDatabase } from './database'
import { installCloseGuard, deferQuitForFlush } from './window-close-guard'
import { installIpcSenderGuard, isTrustedSenderUrl } from './ipc-sender-guard'
import { authorStudio } from './services/author-studio-service'
import { activeCycle, applyScheduledCycle } from './services/author-cycle'
import { applyScheduledAuthorRestore } from './services/author-restore-startup'
import { MOSHU_HOME } from './utils/config-utils'

import { fileURLToPath } from 'node:url'
import path from 'node:path'


const __dirname = path.dirname(fileURLToPath(import.meta.url))

// 构建产物目录结构
process.env.APP_ROOT = path.join(__dirname, '..')

export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL']
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST

let win: BrowserWindow | null
let isQuitting = false
let authorMaintenanceFinished = false

// 把 Electron 自身的用户数据（缓存、本地存储等）也收进 MoShu 根目录下的 config/electron，
// 不再散落在系统 AppData\Roaming\moshu；必须在 ready 之前设置。
app.setPath('userData', path.join(MOSHU_HOME, 'electron'))

// 仅测试用途：设置 MOSHU_DEBUG_PORT 时开放 CDP 调试端口，供外部脚本驱动渲染进程。
// 未设置该环境变量时对正常运行零影响。
if (process.env.MOSHU_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.MOSHU_DEBUG_PORT)
}

// 同一时间只允许一个实例：两个实例会同时打开同一个项目库、同时改写 config 下的配置，互相覆盖
const isPrimaryInstance = app.requestSingleInstanceLock()
if (!isPrimaryInstance) {
  app.quit()
}

// 再次启动时不开新实例，而是把已有窗口调到前台
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})

/** 只把 http(s) 链接交给系统浏览器；file:、javascript: 等其他协议一律忽略 */
function openExternalSafely(url: string): void {
  try {
    const { protocol } = new URL(url)
    if (protocol === 'http:' || protocol === 'https:') void shell.openExternal(url)
  } catch { /* 非法 URL，忽略 */ }
}

// 所有页面：不在应用内打开新窗口、不允许导航离开应用页面（包括把文件拖进窗口时的默认跳转）、不允许 <webview>
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (isTrustedSenderUrl(url)) return
    event.preventDefault()
    openExternalSafely(url)
  })
  contents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
})

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: '墨枢 MoShu — AI 小说创作 IDE',
    icon: path.join(process.env.APP_ROOT!, 'build', 'icon.png'),
    // macOS 使用自定义标题栏
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 10 },
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      // 安全性设置（sandbox 在当前 Electron 版本里本就是默认值，这里显式写出，防止日后被无意关闭；
      // 预加载脚本是 CJS 写法的单文件，只 require('electron')，可在沙箱内运行）
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  })

  if (process.platform === 'darwin') {
    app.dock?.setIcon(path.join(process.env.APP_ROOT!, 'build', 'icon.png'))
  }

  // 隐藏默认菜单栏（Windows/Linux）
  win.setMenuBarVisibility(false)
  const refreshAuthorOnline = () => {
    if (isQuitting) return
    const online = BrowserWindow.getAllWindows().some(window => !window.isDestroyed())
    authorStudio.lifecycle({ online })
  }
  win.once('ready-to-show', refreshAuthorOnline)
  win.on('closed', () => {
    if (!isQuitting) setImmediate(refreshAuthorOnline)
  })

  // 关窗前先让渲染进程保存未保存的编辑
  installCloseGuard(win)

  if (VITE_DEV_SERVER_URL) {
    win.loadURL(VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(path.join(RENDERER_DIST, 'index.html'))
  }
}

// macOS: 关闭所有窗口不退出
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
    win = null
  }
})

// 退出前统一释放资源：断开全部 MCP 子进程（否则 node/python 子进程残留成孤儿）、
// 关闭 SQLite 与 LanceDB 连接（释放句柄，WAL 正常收尾）
app.on('before-quit', (e) => {
  // 渲染进程还有未保存的编辑：推迟退出，保存完成后会再次发起退出，那时再做下面的清理
  if (deferQuitForFlush(e)) return
  isQuitting = true
  mcpManager.disconnectAll().catch(() => { /* 退出路径，尽力而为 */ })
  try { authorStudio.close() } catch { /* 退出时不阻塞其他清理 */ }
  try { closeProjectDatabase() } catch { /* 忽略 */ }
})

// macOS: 点击 dock 图标重新创建窗口
app.on('activate', () => {
  if (isPrimaryInstance && authorMaintenanceFinished && BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

app.whenReady().then(async () => {
  // 已有实例在运行：本进程正在退出，不注册处理器也不建窗口
  if (!isPrimaryInstance) return
  try { await applyScheduledCycle(MOSHU_HOME) }
  catch (error) { console.error('[AuthorStudio] Could not switch cultivation cycle', error) }
  try { await applyScheduledAuthorRestore(activeCycle(MOSHU_HOME).home) }
  catch (error) { console.error('[AuthorStudio] Could not finish startup restore bookkeeping', error) }
  authorMaintenanceFinished = true
  // 必须先于任何处理器注册：之后注册的 ipcMain.handle 都会校验调用方是否为本应用页面
  installIpcSenderGuard({ devServerUrl: VITE_DEV_SERVER_URL, rendererDist: RENDERER_DIST })
  registerIPCHandlers()
  registerMCPHandlers()
  try { authorStudio.research() } catch { console.warn('[AuthorStudio] Scheduler unavailable') }
  try { authorStudio.life() } catch { console.warn('[AuthorStudio] Diary scheduler unavailable') }
  try { authorStudio.transfers() } catch { console.warn('[AuthorStudio] Backup scheduler unavailable') }
  createWindow()
  authorStudio.lifecycle({ online: BrowserWindow.getAllWindows().length > 0, suspended: false })
  powerMonitor.on('suspend', () => authorStudio.lifecycle({ suspended: true }))
  powerMonitor.on('resume', () => authorStudio.lifecycle({ suspended: false,
    online: BrowserWindow.getAllWindows().some(window => !window.isDestroyed()) }))
})
