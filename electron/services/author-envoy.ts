import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isPublicAddress, validatePublicHttpsUrl } from '../../author-core/reading.mjs'
import { buildMcpEnv } from '../mcp/mcp-launch'

const runtimeVersion = '0.1.63'
const mcpVersion = '2025-11-25'
const readVersion = 'envoy.read/1'
const readTool = 'envoy_read'
const replyLimit = 256 * 1024
const evidenceLimit = 12_000
const statuses = ['ready', 'partial', 'needs_host', 'blocked', 'empty'] as const
const extractionStates = ['complete', 'partial', 'failed', 'unknown'] as const

export interface AuthorEnvoyReadResult {
  status: typeof statuses[number]
  sourceRevision: string | null
  evidence: Array<{
    id: string; kind: string; text: string; language: string | null; startSeconds: number | null; endSeconds: number | null
  }>
  coverage: Array<{ modality: string; extraction: typeof extractionStates[number]; returned: number | null }>
  unresolved: string[]
  code: string | null
}

type JsonObject = Record<string, unknown>
const object = (value: unknown): JsonObject | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const shortText = (value: unknown, max: number) => typeof value === 'string' ? value.replaceAll('\u0000', '').trim().slice(0, max) || null : null
const token = (value: unknown) => typeof value === 'string' && /^[\w.-]{1,128}$/u.test(value) ? value : null
const seconds = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

export function projectAuthorEnvoyResponse(raw: unknown, requestId: string): AuthorEnvoyReadResult {
  const receipt = object(object(raw)?.structuredContent)
  const status = statuses.find(value => value === receipt?.result)
  if (!receipt || receipt.protocol_version !== readVersion || receipt.request_id !== requestId || !status ||
    (status === 'ready' && receipt.execution_state !== 'completed') ||
    (status === 'needs_host' && receipt.execution_state !== 'waiting_for_host')) throw new Error('envoy_invalid_receipt')

  const evidence: AuthorEnvoyReadResult['evidence'] = []
  let remaining = evidenceLimit
  let omitted = false
  const eligibleOrigin = new Set(['source_text', 'subtitle', 'asr', 'ocr', 'table_parse'])
  for (const item of array(receipt.blocks)) {
    const block = object(item)
    const content = object(block?.content)
    const id = token(block?.id)
    const kind = token(block?.kind)
    if (!id || !kind || !eligibleOrigin.has(String(block?.origin)) || typeof content?.text !== 'string') {
      omitted = true
      continue
    }
    if (evidence.length >= 32 || !remaining) { omitted = true; break }
    const text = shortText(content.text, Math.min(remaining, 2_500))
    if (!text) continue
    if (text.length < content.text.trim().length) omitted = true
    remaining -= text.length
    const locator = object(block?.locator)
    const timed = locator?.type === 'video_time' || locator?.type === 'audio_time'
    const start = timed ? seconds(locator.start_seconds) : null
    const end = timed ? seconds(locator.end_seconds) : null
    const usableTime = start !== null && end !== null && end > start
    evidence.push({ id, kind, text, language: token(content.language), startSeconds: usableTime ? start : null, endSeconds: usableTime ? end : null })
  }

  const coverage = object(receipt.coverage)
  const unresolved = array(coverage?.unresolved).slice(0, 12).flatMap(value => {
    const text = shortText(value, 250)
    return text ? [text] : []
  })
  if (omitted) unresolved.push('envoy_evidence_omitted')
  const code = token(object(array(receipt.errors)[0])?.code)
  const capabilityMissing = status === 'ready' && code === 'missing_capability'
  if (capabilityMissing && !unresolved.includes('missing_capability')) unresolved.push('missing_capability')
  if (status === 'blocked' && !code) throw new Error('envoy_invalid_receipt')
  return {
    status: status === 'ready' && (omitted || !evidence.length || capabilityMissing) ? 'partial' : status,
    sourceRevision: token(receipt.source_revision), evidence,
    coverage: Object.entries(object(coverage?.modalities) ?? {}).slice(0, 12).flatMap(([modality, value]) => {
      if (!token(modality)) return []
      const item = object(value)
      const extraction = extractionStates.find(state => state === item?.extraction) ?? 'unknown'
      return [{ modality, extraction, returned: count(item?.returned) }]
    }),
    unresolved,
    code: code ?? (omitted ? 'envoy_evidence_omitted' : status === 'needs_host' ? 'needs_host' : null),
  }
}

function waitForAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

async function validateEnvoyUrl(value: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const url = validatePublicHttpsUrl(value)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!isIP(host)) {
    const records = await waitForAbort(lookup(host, { all: true }).catch(() => { throw new Error('dns_failed') }), signal)
    if (!records.length) throw new Error('dns_failed')
    if (records.some(({ address, family }) => !isPublicAddress(address, family))) throw new Error('unsafe_dns')
  }
  return url
}

function validateExecutablePath(executable: string) {
  const expected = process.platform === 'win32' ? 'envoy.exe' : 'envoy'
  if (typeof executable !== 'string' || !isAbsolute(executable) || basename(executable).toLowerCase() !== expected) {
    throw new Error('envoy_invalid_executable')
  }
}

async function withEnvoy<T>(executable: string, signal: AbortSignal, action: (send: (method: string, params?: JsonObject) => Promise<JsonObject>, version: string) => Promise<T>) {
  validateExecutablePath(executable)
  signal.throwIfAborted()
  const command = await realpath(executable).catch(() => { throw new Error('envoy_missing_executable') })
  validateExecutablePath(command)
  if (!(await stat(command).catch(() => null))?.isFile()) throw new Error('envoy_invalid_executable')
  signal.throwIfAborted()
  const folder = await mkdtemp(join(tmpdir(), 'moshu-envoy-'))
  const env = buildMcpEnv({
    APPDATA: folder, LOCALAPPDATA: folder, USERPROFILE: folder, HOME: folder,
    ENVOY_LOCAL_DATA_DIR: join(folder, 'materials'), ENVOY_BROWSER_PROFILE_DIR: join(folder, 'browser'),
    ENVOY_BROWSER_PROXY: 'direct', ENVOY_DISABLE_AUTO_BROWSER_SETUP: '1', ENVOY_CREDENTIAL_HANDOFF: '0',
    ENVOY_MCP_TOOLSET: 'core', PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
  }) as NodeJS.ProcessEnv
  try {
    const processHandle = spawn(command, ['mcp'], { cwd: folder, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let launchFailed = false
    processHandle.on('error', () => { launchFailed = true; processHandle.stdout.destroy() })
    processHandle.stdin.on('error', () => processHandle.stdout.destroy())
    const closed = new Promise<void>(resolve => { processHandle.once('close', () => resolve()) })
    processHandle.stdout.setEncoding('utf8')
    const chunks = processHandle.stdout[Symbol.asyncIterator]()
    let pending = ''
    let bytes = 0
    let sequence = 0

    const notify = (message: JsonObject) => {
      processHandle.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
    }

    const send = async (method: string, params: JsonObject = {}) => {
      const id = ++sequence
      notify({ id, method, params })
      for (;;) {
        const newline = pending.indexOf('\n')
        if (newline < 0) {
          const chunk = await waitForAbort(chunks.next(), signal)
          if (chunk.done) throw new Error(launchFailed ? 'envoy_launch_failed' : 'envoy_transport_closed')
          bytes += Buffer.byteLength(chunk.value)
          if (bytes > replyLimit) throw new Error('envoy_response_limit')
          pending += chunk.value
          continue
        }
        const line = pending.slice(0, newline).trim()
        pending = pending.slice(newline + 1)
        if (!line) continue
        let message: JsonObject | undefined
        try { message = object(JSON.parse(line)) } catch { throw new Error('envoy_invalid_message') }
        if (!message || message.jsonrpc !== '2.0') throw new Error('envoy_invalid_message')
        if (message.id !== id) continue
        const result = object(message.result)
        if (message.error || !result) throw new Error('envoy_rpc_error')
        return result
      }
    }

    try {
      const init = await send('initialize', { protocolVersion: mcpVersion, clientInfo: { name: 'MoShu', version: '1' }, capabilities: {} })
      const server = object(init.serverInfo)
      if (init.protocolVersion !== mcpVersion || server?.name !== 'envoy' || server.version !== runtimeVersion) throw new Error('envoy_unsupported_version')
      notify({ method: 'notifications/initialized' })
      const available = await send('tools/list')
      if (!array(available.tools).some(tool => object(tool)?.name === readTool)) throw new Error('envoy_read_unavailable')
      return await action(send, runtimeVersion)
    } finally {
      processHandle.stdin.end()
      if (await Promise.race([closed.then(() => false), delay(400, true, { ref: false })])) {
        if (process.platform === 'win32' && processHandle.pid) {
          const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
          const kill = spawn(taskkill, ['/pid', String(processHandle.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
          kill.once('error', () => processHandle.kill())
        } else processHandle.kill()
        await Promise.race([closed, delay(1_000, undefined, { ref: false })])
        processHandle.stdout.destroy()
      }
    }
  } finally { await rm(folder, { force: true, recursive: true, maxRetries: 2 }).catch(() => {}) }
}

async function withDeadline<T>(signal: AbortSignal, maxMs: number, run: (bounded: AbortSignal) => Promise<T>) {
  const timeout = AbortSignal.timeout(maxMs)
  try { return await run(AbortSignal.any([signal, timeout])) }
  catch (error) {
    if (timeout.aborted && !signal.aborted) throw new Error('envoy_timeout')
    throw error
  }
}

export function checkAuthorEnvoy(executable: string, signal: AbortSignal) {
  return withDeadline(signal, 15_000, bounded =>
    withEnvoy(executable, bounded, async (_send, version) => ({ version, capabilities: [readTool] })))
}

export function readAuthorEnvoy(executable: string, rawUrl: string, signal: AbortSignal): Promise<AuthorEnvoyReadResult> {
  return withDeadline(signal, 35_000, async bounded => {
    const url = await validateEnvoyUrl(rawUrl, bounded)
    const requestId = randomUUID()
    return withEnvoy(executable, bounded, async send => projectAuthorEnvoyResponse(await send('tools/call', {
      name: readTool,
      arguments: {
        protocol_version: readVersion, request_id: requestId, source: { url: url.href },
        goal: 'Read available public text and timed captions. Report missing coverage.',
        scope: { include_visual: false, follow_links: false, max_items: 1, max_depth: 0 },
        host_capabilities: { image_input: 'none', video_input: 'none' },
        budget: { max_response_chars: evidenceLimit, max_visual_inputs: 0, max_download_bytes: 8 * 1024 * 1024, max_work_seconds: 24 },
        retention: { raw_media: 'ephemeral', derived_ttl_seconds: 0 },
      },
    }), requestId))
  })
}
