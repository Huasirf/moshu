import { BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import type {
  AuthorBilibiliPublishInput, AuthorConnectorDeliverInput, AuthorConnectorDraft, AuthorConnectorReceiveInput,
  AuthorManualVideoStudy, AuthorMediaSettings,
} from '../../src/shared/author-media-connector'
import { authorBilibiliAccountFor } from '../services/author-bilibili-account'
import { authorStudio } from '../services/author-studio-service'

async function withSender<T>(sender: WebContents, operation: (signal: AbortSignal) => Promise<T>) {
  if (sender.isDestroyed()) throw new Error('AUTHOR_CONNECTOR_WINDOW_CLOSED')
  const controller = new AbortController()
  const stop = () => controller.abort()
  sender.once('destroyed', stop)
  try { return await operation(controller.signal) }
  finally { sender.removeListener('destroyed', stop) }
}

async function approveSend(sender: WebContents, message: string, detail: string) {
  const window = BrowserWindow.fromWebContents(sender)
  if (!window || window.isDestroyed()) return false
  const result = await dialog.showMessageBox(window, {
    type: 'question', title: '确认外部发送', message, detail, buttons: ['取消', '发送'],
    cancelId: 0, defaultId: 0, noLink: true,
  })
  return result.response === 1 && !sender.isDestroyed()
}

export function registerAuthorMediaConnectorHandlers() {
  const service = () => authorStudio.mediaConnectors()
  const checkBilibiliNetwork = () => {
    const settings = authorStudio.runtime().settings()
    if (settings.webAccess === 'off' || !settings.sources.includes('bilibili')) throw new Error('bili_access_disabled')
  }
  ipcMain.handle('author-media:state', () => service().state())
  ipcMain.handle('author-media:settings', (_event, input: AuthorMediaSettings) => service().saveSettings(input))
  ipcMain.handle('author-media:probe', event => withSender(event.sender, signal => service().probe(signal)))
  ipcMain.handle('author-media:study', (_event, input: AuthorManualVideoStudy) => authorStudio.research().studyVideo(input))
  ipcMain.handle('author-connector:save', (_event, input: AuthorConnectorDraft) => service().saveConnector(input))
  ipcMain.handle('author-connector:remove', (_event, input: { id: string; revision: number }) => service().removeConnector(input))
  ipcMain.handle('author-connector:probe', (event, input: AuthorConnectorReceiveInput) =>
    withSender(event.sender, signal => service().probeConnector(input, signal)))
  ipcMain.handle('author-connector:receive', (event, input: AuthorConnectorReceiveInput) =>
    withSender(event.sender, signal => service().receive(input, signal)))
  ipcMain.handle('author-connector:group-replies', (_event, input: AuthorConnectorReceiveInput) => service().groupReplies(input))
  ipcMain.handle('author-connector:deliver', (event, input: AuthorConnectorDeliverInput) => withSender(event.sender, async signal => {
    const { target, endpoint, text } = service().bridgePreview(input)
    if (!await approveSend(event.sender, '发送到外部受众「' + target + '」？', endpoint + '\n\n' + text)) return null
    if (text !== service().bridgePreview(input).text) throw new Error('AUTHOR_CONNECTOR_PREVIEW_CHANGED')
    return service().deliver(input, signal)
  }))
  ipcMain.handle('author-connector:bilibili-authorize', () => {
    checkBilibiliNetwork()
    if (!service().state().settings.allowBilibiliPublish) throw new Error('AUTHOR_BILIBILI_PUBLISH_DISABLED')
    return authorBilibiliAccountFor(authorStudio.authorHome).begin(true)
  })
  ipcMain.handle('author-connector:bilibili-publish', (event, input: AuthorBilibiliPublishInput) => withSender(event.sender, async signal => {
    checkBilibiliNetwork()
    const { target, text, rootId, parentId, mention } = service().biliPreview(input)
    const accountRevision = authorBilibiliAccountFor(authorStudio.authorHome).publishRevision()
    const account = await authorBilibiliAccountFor(authorStudio.authorHome).status()
    if (!account.publishAuthorized) throw new Error('bili_publish_authorization_required')
    const commentTarget = rootId ? '\n回复楼层 ' + rootId + (parentId ? ' · 回复 ' + parentId : '') : '\n一级公开评论'
    if (!await approveSend(event.sender, '用 B 站账号 ' + account.account?.maskedName + ' 公开发表？',
      target + commentTarget + (mention ? '\n提及 UID ' + mention.userId : '') + '\n\n' + text)) return null
    checkBilibiliNetwork()
    if (authorBilibiliAccountFor(authorStudio.authorHome).publishRevision() !== accountRevision) throw new Error('bili_account_changed')
    return service().publish(input, signal)
  }))
}
