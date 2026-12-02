import { safeStorage } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type Database from 'better-sqlite3'
import { isPublicAddress, validatePublicHttpsUrl } from '../../author-core/reading.mjs'
import type { ModelProfile } from '../../src/shared/ipc-channels'
import type {
  AuthorBilibiliPublishInput, AuthorConnectorConfig, AuthorConnectorDeliverInput, AuthorConnectorDelivery, AuthorConnectorDraft,
  AuthorConnectorIncoming, AuthorConnectorReceiveInput, AuthorMediaConnectorState, AuthorMediaProbe, AuthorMediaSettings,
  ResearchMediaReceipt, VideoDiscoveryInput, VideoDiscoveryResult,
} from '../../src/shared/author-media-connector'
import { authorBilibiliAccount, type BilibiliPublicSendResult } from './author-bilibili-account'
import { discoverBilibiliVideos } from './author-bilibili-discovery'
import { ffmpegAvailable, readBilibiliMedia, usableMediaModel, type BilibiliMediaInput } from './author-bilibili-media'
import { selectBilibiliVideos } from './author-bilibili-study'
import { publicText } from './author-online-activity'

const safeId = /^[a-zA-Z0-9_.:-]{1,160}$/
const replyId = /^[1-9]\d{0,19}$/
const token = /^[a-zA-Z0-9._~+-]{16,160}$/
const initial: AuthorMediaSettings = { revision: 0, discoverBilibili: false, readVideoFrames: false, audioModel: '', allowBilibiliPublish: false }

type PublicRoomMessage = { id: string; text?: string; content?: string }
type BridgeRooms = {
  groupBridgeTarget(roomId: string): unknown
  groupBridgeMessage(roomId: string, messageId: string): PublicRoomMessage
  groupBridgeMessages(roomId: string): PublicRoomMessage[]
  postGroupFromBridge(roomId: string, input: { connectorId: string; senderId: string; senderName: string; text: string; eventId: string }): void
}
type ConnectorRow = Omit<AuthorConnectorConfig, 'hasSecret' | 'enabled' | 'roomId'> & {
  enabled: number
  secret: Buffer | null
  roomId: string | null
  receiveCursor: string | null
}
type DeliveryRow = Omit<AuthorConnectorDelivery, 'finishedAt' | 'externalId' | 'code'> & {
  signature: string; finishedAt: number | null; externalId: string | null; code: string | null
}
type BridgePacket =
  | { protocol: 1; action: 'probe'; audience: string }
  | { protocol: 1; action: 'receive'; audience: string; after?: string }
  | { protocol: 1; action: 'deliver'; audience: string; id: string; text: string }
type Dependencies = {
  account?: typeof authorBilibiliAccount
  model?: () => ModelProfile | null
  resolveModel?: (id: string) => ModelProfile | null
  listModels?: () => ModelProfile[]
  rooms?: () => BridgeRooms
  transport?: typeof sendPacket
  publish?: typeof authorBilibiliAccount.publish
  cipher?: { encrypt: (value: string) => Buffer; decrypt: (value: Buffer) => string }
}

function bridgeEndpoint(raw: unknown) {
  if (typeof raw !== 'string' || raw.length > 300) throw new Error('AUTHOR_CONNECTOR_INVALID_ENDPOINT')
  const url = new URL(raw)
  if (url.username || url.password || url.search || url.hash) throw new Error('AUTHOR_CONNECTOR_INVALID_ENDPOINT')
  if (url.origin.startsWith('http:') && url.hostname === '127.0.0.1' && url.port) return url
  return validatePublicHttpsUrl(url.href)
}

function sendPacket(url: URL, secret: string, packet: BridgePacket, signal: AbortSignal): Promise<Record<string, unknown>> {
  const body = Buffer.from(JSON.stringify(packet))
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    const request = send(url, { method: 'POST', agent: false, signal,
      headers: { 'content-type': 'application/json', 'content-length': body.length, authorization: 'Bearer ' + secret },
      lookup: (hostname, options, callback) => lookup(hostname, { all: true, family: options.family }, (error, addresses) => {
        if (error || !addresses.length || addresses.some(address => !isPublicAddress(address.address, address.family))) {
          return callback(new Error('AUTHOR_CONNECTOR_UNSAFE_HOST'), '', 0)
        }
        if (options.all) return callback(null, addresses)
        return callback(null, addresses[0].address, addresses[0].family)
      }),
    }, response => {
      if (response.statusCode !== 200) {
        response.destroy()
        reject(new Error('AUTHOR_CONNECTOR_HTTP'))
        return
      }
      const chunks: Buffer[] = []
      let total = 0
      response.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > 48_000) response.destroy(new Error('AUTHOR_CONNECTOR_RESPONSE_LIMIT'))
        else chunks.push(chunk)
      })
      response.on('error', reject)
      response.on('end', () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error()
          resolve(data)
        } catch { reject(new Error('AUTHOR_CONNECTOR_INVALID_RESPONSE')) }
      })
    })
    request.on('error', reject)
    request.end(body)
  })
}

function cipher() {
  if (!safeStorage.isEncryptionAvailable() ||
    process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') throw new Error('AUTHOR_CONNECTOR_STORAGE_UNAVAILABLE')
  return { encrypt: safeStorage.encryptString, decrypt: safeStorage.decryptString }
}

function id(value: unknown) {
  if (typeof value !== 'string' || !safeId.test(value)) throw new Error('AUTHOR_CONNECTOR_INVALID_ID')
  return value
}

function connectorLabel(value: unknown, limit: number) {
  const text = publicText(value, limit)
  if (typeof value !== 'string' || !text || value.trim() !== text) throw new Error('AUTHOR_CONNECTOR_INVALID_TEXT')
  return text
}

function outwardText(value: unknown) {
  const disallowedControl = (character: string) => {
    const code = character.charCodeAt(0)
    return (code < 32 && code !== 9 && code !== 10) || code === 127
  }
  if (typeof value !== 'string' || !value.trim() || value.length > 500 || !publicText(value, 500) ||
    /\p{Cf}/u.test(value) || Array.from(value).some(disallowedControl)) throw new Error('AUTHOR_CONNECTOR_INVALID_TEXT')
  return value.trim()
}

function view(row: ConnectorRow): AuthorConnectorConfig {
  const { secret, roomId, enabled, receiveCursor: _receiveCursor, ...rest } = row
  return { ...rest, hasSecret: Boolean(secret), enabled: Boolean(enabled), ...(roomId ? { roomId } : {}) }
}

function delivered(row: DeliveryRow): AuthorConnectorDelivery {
  const { signature: _signature, finishedAt, externalId, code, ...result } = row
  return { ...result, ...(finishedAt !== null ? { finishedAt } : {}),
    ...(externalId ? { externalId } : {}), ...(code ? { code } : {}) }
}

export class AuthorMediaConnectorService {
  private readonly mediaOperations = new Set<AbortController>()
  private readonly connectorOperations = new Map<string, Set<AbortController>>()

  private account() { return this.deps.account ?? authorBilibiliAccount }

  constructor(private readonly db: Database.Database, private readonly deps: Dependencies = {}) {
    db.exec(`CREATE TABLE IF NOT EXISTS author_media_settings (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1), revision INTEGER NOT NULL,
      discoverBilibili INTEGER NOT NULL, readVideoFrames INTEGER NOT NULL, audioModel TEXT NOT NULL, allowBilibiliPublish INTEGER NOT NULL,
      visionModelId TEXT NOT NULL DEFAULT '', audioProfileId TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS author_connector_config (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, endpoint TEXT NOT NULL, audience TEXT NOT NULL, roomId TEXT,
      enabled INTEGER NOT NULL, revision INTEGER NOT NULL, secret BLOB, receiveCursor TEXT
    );
    CREATE TABLE IF NOT EXISTS author_connector_deliveries (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL, status TEXT NOT NULL,
      at INTEGER NOT NULL, finishedAt INTEGER, externalId TEXT, code TEXT, signature TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS author_connector_delivery_at ON author_connector_deliveries(at);
    UPDATE author_connector_deliveries SET status = 'unknown', code = 'AUTHOR_CONNECTOR_INTERRUPTED'
      WHERE status = 'sending';`)
    const mediaColumns = new Set((db.pragma('table_info(author_media_settings)') as Array<{ name: string }>).map(column => column.name))
    if (!mediaColumns.has('visionModelId')) db.exec("ALTER TABLE author_media_settings ADD COLUMN visionModelId TEXT NOT NULL DEFAULT ''")
    if (!mediaColumns.has('audioProfileId')) db.exec("ALTER TABLE author_media_settings ADD COLUMN audioProfileId TEXT NOT NULL DEFAULT ''")
    const connectorColumns = new Set((db.pragma('table_info(author_connector_config)') as Array<{ name: string }>).map(column => column.name))
    if (!connectorColumns.has('receiveCursor')) db.exec('ALTER TABLE author_connector_config ADD COLUMN receiveCursor TEXT')
  }

  private settings(): AuthorMediaSettings {
    const row = this.db.prepare(`SELECT revision, discoverBilibili, readVideoFrames, audioModel, allowBilibiliPublish, visionModelId, audioProfileId
      FROM author_media_settings WHERE singleton = 1`).get() as AuthorMediaSettings | undefined
    return row ? { ...row, discoverBilibili: Boolean(row.discoverBilibili), readVideoFrames: Boolean(row.readVideoFrames),
      allowBilibiliPublish: Boolean(row.allowBilibiliPublish) } : { ...initial }
  }

  state(): AuthorMediaConnectorState {
    const configs = this.db.prepare('SELECT * FROM author_connector_config ORDER BY name, id').all() as ConnectorRow[]
    const rows = this.db.prepare('SELECT * FROM author_connector_deliveries ORDER BY at DESC LIMIT 50').all() as DeliveryRow[]
    const models = (this.deps.listModels?.() ?? []).flatMap(model => {
      if (model.protocol !== 'openai' && model.protocol !== 'gemini' || !usableMediaModel(model)) return []
      return [{ id: model.id, label: model.name || model.modelName, modelName: model.modelName, protocol: model.protocol }]
    })
    return { settings: this.settings(), connectors: configs.map(view), deliveries: rows.map(delivered), models }
  }

  saveSettings(input: AuthorMediaSettings) {
    const current = this.settings()
    if (!input || input.revision !== current.revision) throw new Error('AUTHOR_MEDIA_REVISION_CONFLICT')
    if (typeof input.discoverBilibili !== 'boolean' || typeof input.readVideoFrames !== 'boolean' ||
      typeof input.allowBilibiliPublish !== 'boolean' || typeof input.audioModel !== 'string' ||
      !/^[a-zA-Z0-9_.:/-]{0,120}$/.test(input.audioModel)) throw new Error('AUTHOR_MEDIA_INVALID_SETTINGS')
    const visionModelId = input.visionModelId === undefined ? current.visionModelId ?? '' : input.visionModelId
    const audioProfileId = input.audioProfileId === undefined ? current.audioProfileId ?? '' : input.audioProfileId
    for (const [value, previous] of [[visionModelId, current.visionModelId], [audioProfileId, current.audioProfileId]]) {
      if (value !== '' && (typeof value !== 'string' || !safeId.test(value) ||
        value !== previous && !usableMediaModel(this.deps.resolveModel?.(value)))) throw new Error('AUTHOR_MEDIA_MODEL_UNAVAILABLE')
    }
    this.db.prepare(`INSERT INTO author_media_settings (singleton, revision, discoverBilibili, readVideoFrames, audioModel, allowBilibiliPublish, visionModelId, audioProfileId)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET revision = excluded.revision, discoverBilibili = excluded.discoverBilibili,
      readVideoFrames = excluded.readVideoFrames, audioModel = excluded.audioModel, allowBilibiliPublish = excluded.allowBilibiliPublish,
      visionModelId = excluded.visionModelId, audioProfileId = excluded.audioProfileId`)
      .run(current.revision + 1, +input.discoverBilibili, +input.readVideoFrames, input.audioModel, +input.allowBilibiliPublish, visionModelId, audioProfileId)
    for (const active of this.mediaOperations) active.abort(new Error('AUTHOR_MEDIA_PERMISSION_CHANGED'))
    if (current.allowBilibiliPublish && !input.allowBilibiliPublish) {
      this.abortConnector('bilibili-public')
      this.account().revokePublishing()
    }
    return this.state()
  }

  async probe(signal: AbortSignal): Promise<AuthorMediaProbe> {
    const settings = this.settings()
    const models = this.mediaModels(settings, this.deps.model?.() ?? null)
    const [ffmpeg, bili] = await Promise.all([ffmpegAvailable(signal), this.account().status()])
    return { ffmpeg: ffmpeg ? 'available' : 'unavailable',
      vision: settings.readVideoFrames ? usableMediaModel(models.frame) ? 'ready_to_test' : 'model_unavailable' : 'disabled',
      audio: settings.audioModel ? usableMediaModel(models.audio) ? 'ready_to_test' : 'model_unavailable' : 'disabled',
      biliPublish: settings.allowBilibiliPublish ? bili.publishAuthorized ? 'ready_to_test' : 'account_authorization_required' : 'disabled' }
  }

  async discoverVideos(input: VideoDiscoveryInput, signal: AbortSignal): Promise<VideoDiscoveryResult> {
    if (!this.settings().discoverBilibili) return { origin: input.origin, urls: [], code: 'bili_discovery_disabled' }
    return this.mediaOperation(signal, active => discoverBilibiliVideos(input, active))
  }

  canDiscoverVideos() { return this.settings().discoverBilibili }

  enabledVideoMedia(): ResearchMediaReceipt['kind'][] {
    const settings = this.settings()
    return [...(settings.readVideoFrames ? ['frame' as const] : []), ...(settings.audioModel ? ['audio' as const] : [])]
  }

  private mediaModels(settings: AuthorMediaSettings, fallback: ModelProfile | null) {
    const pick = (id?: string) => id ? this.deps.resolveModel?.(id) ?? null : fallback
    return { frame: pick(settings.visionModelId), audio: pick(settings.audioProfileId) }
  }

  readVideoMedia(input: BilibiliMediaInput, fallback: ModelProfile | null, signal: AbortSignal,
    reserve: (kind: ResearchMediaReceipt['kind']) => boolean, report: (receipt: ResearchMediaReceipt) => void) {
    const settings = this.settings()
    const models = this.mediaModels(settings, fallback)
    return this.mediaOperation(signal, active => readBilibiliMedia(input, settings, models, active,
      kind => {
        const model = models[kind]
        const current = this.mediaModels(settings, this.deps.model ? this.deps.model() : fallback)[kind]
        if (!current || !model || current.id !== model.id || current.modelName !== model.modelName ||
          current.baseUrl !== model.baseUrl || current.apiKey !== model.apiKey || current.protocol !== model.protocol) {
          throw new Error('AUTHOR_MODEL_CHANGED')
        }
        return reserve(kind)
      }, {}, report))
  }

  private async mediaOperation<T>(signal: AbortSignal, operation: (active: AbortSignal) => Promise<T>) {
    const controller = new AbortController()
    this.mediaOperations.add(controller)
    try { return await operation(AbortSignal.any([signal, controller.signal])) }
    finally { this.mediaOperations.delete(controller) }
  }

  private connector(idValue: unknown, revision: number, requireEnabled: boolean) {
    const row = this.db.prepare('SELECT * FROM author_connector_config WHERE id = ?').get(id(idValue)) as ConnectorRow | undefined
    if (!row || row.revision !== revision) throw new Error('AUTHOR_CONNECTOR_REVISION_CONFLICT')
    if (requireEnabled && (!row.enabled || !row.secret)) throw new Error('AUTHOR_CONNECTOR_DISABLED')
    return row
  }

  saveConnector(input: AuthorConnectorDraft) {
    if (!input || typeof input.enabled !== 'boolean') throw new Error('AUTHOR_CONNECTOR_INVALID_CONFIG')
    const previous = input.id ? this.connector(input.id, input.revision, false) : null
    if (!previous && (input.revision !== 0 || this.state().connectors.length >= 20)) throw new Error('AUTHOR_CONNECTOR_CREATE_LIMIT')
    const endpoint = bridgeEndpoint(input.endpoint).href
    const name = connectorLabel(input.name, 80)
    const audience = connectorLabel(input.audience, 80)
    const roomId = input.roomId ? id(input.roomId) : null
    if (roomId) this.roomService().groupBridgeTarget(roomId)
    const identityChanged = previous && (previous.endpoint !== endpoint || previous.audience !== audience || previous.roomId !== roomId)
    if (input.secret !== undefined && (typeof input.secret !== 'string' || !token.test(input.secret))) throw new Error('AUTHOR_CONNECTOR_INVALID_SECRET')
    const secret = input.secret ? (this.deps.cipher ?? cipher()).encrypt(input.secret) : identityChanged ? null : previous?.secret ?? null
    if (input.enabled && !secret) throw new Error('AUTHOR_CONNECTOR_SECRET_REQUIRED')
    const connectorId = previous?.id ?? randomUUID()
    this.db.prepare(`INSERT INTO author_connector_config VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, endpoint = excluded.endpoint, audience = excluded.audience,
      roomId = excluded.roomId, enabled = excluded.enabled, revision = excluded.revision, secret = excluded.secret,
      receiveCursor = excluded.receiveCursor`)
      .run(connectorId, name, endpoint, audience, roomId, +input.enabled, (previous?.revision ?? 0) + 1, secret,
        identityChanged ? null : previous?.receiveCursor ?? null)
    this.abortConnector(connectorId)
    return this.state()
  }

  removeConnector(input: { id: string; revision: number }) {
    const row = this.connector(input?.id, input?.revision, false)
    this.db.prepare('DELETE FROM author_connector_config WHERE id = ?').run(row.id)
    this.abortConnector(row.id)
    return this.state()
  }

  private abortConnector(id: string) {
    for (const controller of this.connectorOperations.get(id) ?? []) controller.abort()
  }

  private async connection<T>(id: string, outerSignal: AbortSignal, work: (signal: AbortSignal) => Promise<T>) {
    const controller = new AbortController()
    const operations = this.connectorOperations.get(id) ?? new Set<AbortController>()
    this.connectorOperations.set(id, operations)
    operations.add(controller)
    try { return await work(AbortSignal.any([outerSignal, controller.signal, AbortSignal.timeout(15_000)])) }
    finally {
      operations.delete(controller)
      if (!operations.size) this.connectorOperations.delete(id)
    }
  }

  private async bridge(row: ConnectorRow, packet: BridgePacket, signal: AbortSignal) {
    const secret = (this.deps.cipher ?? cipher()).decrypt(row.secret!)
    if (!token.test(secret)) throw new Error('AUTHOR_CONNECTOR_INVALID_SECRET')
    const result = await (this.deps.transport ?? sendPacket)(bridgeEndpoint(row.endpoint), secret, packet, signal)
    if (result.protocol !== 1 || result.audience !== row.audience) throw new Error('AUTHOR_CONNECTOR_WRONG_AUDIENCE')
    return result
  }

  async probeConnector(input: AuthorConnectorReceiveInput, signal: AbortSignal) {
    const row = this.connector(input?.connectorId, input?.expectedRevision, true)
    const response = await this.connection(row.id, signal, active =>
      this.bridge(row, { protocol: 1, action: 'probe', audience: row.audience }, active))
    if (response.status !== 'ok') throw new Error('AUTHOR_CONNECTOR_INVALID_RESPONSE')
    return { status: 'connected' as const }
  }

  private roomService() {
    if (!this.deps.rooms) throw new Error('AUTHOR_CONNECTOR_ROOM_UNAVAILABLE')
    return this.deps.rooms()
  }

  async receive(input: AuthorConnectorReceiveInput, signal: AbortSignal): Promise<AuthorConnectorIncoming[]> {
    const row = this.connector(input?.connectorId, input?.expectedRevision, true)
    if (row.roomId) this.roomService().groupBridgeTarget(row.roomId)
    const response = await this.connection(row.id, signal, active =>
      this.bridge(row, { protocol: 1, action: 'receive', audience: row.audience, after: row.receiveCursor ?? undefined }, active))
    signal.throwIfAborted()
    this.connector(row.id, row.revision, true)
    if (response.status !== 'ok' || !Array.isArray(response.entries) || response.entries.length > 30) {
      throw new Error('AUTHOR_CONNECTOR_INVALID_RESPONSE')
    }
    const entries = response.entries.map(entry => {
      const eventId = id(entry?.id)
      const senderId = id(entry?.senderId)
      const senderName = connectorLabel(entry?.senderName, 80)
      const text = outwardText(entry?.text)
      if (!Number.isSafeInteger(entry.at) || entry.at <= 0 || entry.at > Date.now() + 60_000) throw new Error('AUTHOR_CONNECTOR_INVALID_RESPONSE')
      return { id: eventId, senderId, senderName, text, at: entry.at, audience: row.audience }
    })
    const cursor = response.cursor === undefined ? undefined : id(response.cursor)
    this.db.transaction(() => {
      if (row.roomId) {
        const rooms = this.roomService()
        const roomId = row.roomId
        for (const entry of entries) rooms.postGroupFromBridge(roomId, { connectorId: row.id, senderId: entry.senderId,
          senderName: entry.senderName, text: entry.text, eventId: entry.id })
      }
      if (cursor) this.db.prepare('UPDATE author_connector_config SET receiveCursor = ? WHERE id = ? AND receiveCursor IS ?')
        .run(cursor, row.id, row.receiveCursor)
    }).immediate()
    return entries
  }

  bridgePreview(input: AuthorConnectorDeliverInput) {
    const row = this.connector(input?.connectorId, input?.expectedRevision, true)
    const requestId = id(input.requestId)
    const roomMessage = row.roomId ? this.roomService().groupBridgeMessage(row.roomId, id(input.messageId)) : null
    const text = outwardText(roomMessage ? roomMessage.text ?? roomMessage.content : input.text)
    return { target: row.audience, endpoint: row.endpoint, text, requestId }
  }

  groupReplies(input: AuthorConnectorReceiveInput) {
    const row = this.connector(input?.connectorId, input?.expectedRevision, true)
    if (!row.roomId) return []
    return this.roomService().groupBridgeMessages(row.roomId).flatMap(message => {
      try { return [{ id: message.id, text: outwardText(message.text ?? message.content) }] }
      catch { return [] }
    })
  }

  async deliver(input: AuthorConnectorDeliverInput, signal: AbortSignal) {
    const { target, text, requestId } = this.bridgePreview(input)
    const row = this.connector(input.connectorId, input.expectedRevision, true)
    const operationId = row.roomId && input.messageId ? 'group:' + input.messageId : 'message:' + requestId
    return this.deliverOnce('bridge', row.id + ':' + operationId, target, [row.id, row.revision, input.messageId, text],
      signal, active => this.connection(row.id, active, async local => {
        const response = await this.bridge(row, { protocol: 1, action: 'deliver', audience: target, id: operationId, text }, local)
        if (response.status === 'rejected') return { status: 'rejected', code: 'AUTHOR_CONNECTOR_REJECTED' }
        return response.status === 'delivered' && typeof response.id === 'string' && safeId.test(response.id)
          ? { status: 'delivered', externalId: response.id } : { status: 'unknown', code: 'AUTHOR_CONNECTOR_INVALID_RECEIPT' }
      }))
  }

  biliPreview(input: AuthorBilibiliPublishInput) {
    if (!this.settings().allowBilibiliPublish) throw new Error('AUTHOR_BILIBILI_PUBLISH_DISABLED')
    if (typeof input?.sourceUrl !== 'string') throw new Error('AUTHOR_BILIBILI_INVALID_VIDEO')
    const video = selectBilibiliVideos([input.sourceUrl])[0]
    if (!video) throw new Error('AUTHOR_BILIBILI_INVALID_VIDEO')
    if (input.rootId !== undefined && (typeof input.rootId !== 'string' || !replyId.test(input.rootId)) ||
      input.parentId !== undefined && (!input.rootId || typeof input.parentId !== 'string' || !replyId.test(input.parentId))) {
      throw new Error('AUTHOR_BILIBILI_INVALID_REPLY_TARGET')
    }
    let text = outwardText(input.text)
    const mention = input.mention
    if (mention !== undefined) {
      if (!mention || typeof mention.userId !== 'string' || !replyId.test(mention.userId) || BigInt(mention.userId) > 9223372036854775807n ||
        typeof mention.name !== 'string' || !mention.name || mention.name.length > 30 || /[@\p{Cc}\p{Cf}\s]/u.test(mention.name)) {
        throw new Error('AUTHOR_BILIBILI_INVALID_MENTION')
      }
      text = outwardText('@' + mention.name + ' ' + text)
    }
    return { target: video.url, bvid: video.input.bvid, text, requestId: id(input.requestId),
      rootId: input.rootId, parentId: input.parentId, mention }
  }

  publish(input: AuthorBilibiliPublishInput, signal: AbortSignal) {
    const preview = this.biliPreview(input)
    const { target, bvid, text, requestId, rootId, parentId, mention } = preview
    return this.deliverOnce('bilibili', 'bilibili:' + requestId, target, [bvid, rootId, parentId, mention?.userId, text], signal,
      active => this.connection('bilibili-public', active, local =>
        (this.deps.publish ?? this.account().publish)({ bvid, rootId, parentId, text, ...(mention ? { mention } : {}) }, local)))
  }

  private async deliverOnce(kind: AuthorConnectorDelivery['kind'], id: string, target: string, fields: unknown[], signal: AbortSignal,
    send: (active: AbortSignal) => Promise<BilibiliPublicSendResult>) {
    const signature = createHash('sha256').update(JSON.stringify(fields)).digest('hex')
    const existing = this.db.prepare('SELECT * FROM author_connector_deliveries WHERE id = ?').get(id) as DeliveryRow | undefined
    if (existing) {
      if (existing.signature !== signature) throw new Error('AUTHOR_CONNECTOR_REQUEST_CONFLICT')
      return delivered(existing)
    }
    signal.throwIfAborted()
    const at = Date.now()
    this.db.prepare(`INSERT INTO author_connector_deliveries (id, kind, target, at, status, signature)
      VALUES (?, ?, ?, ?, 'sending', ?)`).run(id, kind, target, at, signature)
    let result: BilibiliPublicSendResult
    try { result = await send(signal) }
    catch { result = { status: 'unknown', code: 'AUTHOR_CONNECTOR_DELIVERY_UNKNOWN' } }
    const finishedAt = Date.now()
    const externalId = result.status === 'delivered' ? result.externalId : undefined
    const code = result.status !== 'delivered' ? result.code : undefined
    if (this.db.open) this.db.prepare('UPDATE author_connector_deliveries SET status = ?, finishedAt = ?, externalId = ?, code = ? WHERE id = ?')
      .run(result.status, finishedAt, externalId ?? null, code ?? null, id)
    return { id, kind, target, at, status: result.status, finishedAt, externalId, code }
  }

  close() {
    for (const active of this.mediaOperations) active.abort()
    for (const connector of this.connectorOperations.keys()) this.abortConnector(connector)
  }
}
