import { spawn } from 'node:child_process'
import type { LookupAddress } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkAuthorEnvoy, projectAuthorEnvoyResponse, readAuthorEnvoy } from '../services/author-envoy'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))

let directory: string
let executable: string
let signal: AbortSignal
const spawnMock = vi.mocked(spawn)
const lookupMock = vi.mocked(lookup as (host: string, options: { all: true }) => Promise<LookupAddress[]>)
const requestId = 'fixture-request'

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'moshu-envoy-test-'))
  executable = join(directory, process.platform === 'win32' ? 'envoy.exe' : 'envoy')
  await writeFile(executable, '')
  signal = new AbortController().signal
  spawnMock.mockReset()
  lookupMock.mockReset()
  lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
})

afterEach(async () => { await rm(directory, { force: true, recursive: true }) })

const receipt = (override: Record<string, unknown> = {}) => ({ structuredContent: {
  protocol_version: 'envoy.read/1', request_id: requestId, result: 'ready', execution_state: 'completed',
  source_revision: 'source-abc', blocks: [{ id: 'p-1', kind: 'paragraph', origin: 'source_text', content: { type: 'text', text: '公开页面正文' } }],
  coverage: { modalities: { text: { extraction: 'complete', returned: 1 } } }, ...override,
} })

function fakeProcess(replyToRead: (id: string) => unknown, version = '0.1.63', tools = [{ name: 'envoy_read' }]) {
  const requests: Array<{ jsonrpc: string; method: string; id?: number; params?: { arguments?: Record<string, unknown> } }> = []
  const processHandle = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new Writable({
    write(chunk, _encoding, continueWrite) {
      const request = JSON.parse(chunk.toString()) as typeof requests[number]
      requests.push(request)
      if (request.id !== undefined) {
        const result = request.method === 'initialize' ? { protocolVersion: '2025-11-25', serverInfo: { name: 'envoy', version } }
          : request.method === 'tools/list' ? { tools } : replyToRead(String(request.params?.arguments?.request_id))
        processHandle.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n')
      }
      continueWrite()
    },
    final(continueWrite) {
      processHandle.stdout.end()
      processHandle.emit('close')
      continueWrite()
    },
  }) })
  spawnMock.mockReturnValueOnce(processHandle as unknown as ReturnType<typeof spawn>)
  return requests
}

describe('Envoy public evidence adapter', () => {
  it('negotiates the pinned runtime and submits only one bounded, anonymous read', async () => {
    const requests = fakeProcess(id => receipt({ request_id: id }))
    expect(await readAuthorEnvoy(executable, 'https://example.org/article#section', signal)).toEqual({
      status: 'ready', sourceRevision: 'source-abc', code: null, unresolved: [],
      coverage: [{ modality: 'text', extraction: 'complete', returned: 1 }],
      evidence: [{ id: 'p-1', kind: 'paragraph', text: '公开页面正文', language: null, startSeconds: null, endSeconds: null }],
    })
    expect(requests.map(request => request.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
    expect(requests.at(-1)?.params).toMatchObject({ name: 'envoy_read', arguments: {
      source: { url: 'https://example.org/article' }, retention: { raw_media: 'ephemeral' },
      host_capabilities: { image_input: 'none', video_input: 'none' },
      scope: { include_visual: false, follow_links: false }, budget: { max_visual_inputs: 0 },
    } })
    const [command, args, options] = spawnMock.mock.calls[0]
    expect(command).toMatch(/envoy(?:\.exe)?$/i)
    expect(args).toEqual(['mcp'])
    expect(options).toMatchObject({ shell: false, windowsHide: true, env: {
      ENVOY_DISABLE_AUTO_BROWSER_SETUP: '1', ENVOY_BROWSER_PROXY: 'direct', ENVOY_CREDENTIAL_HANDOFF: '0',
    } })
    expect(JSON.stringify(options)).not.toContain('BRAVE_SEARCH_API_KEY')
  })

  it('reports connector availability only after verifying version and read tool', async () => {
    fakeProcess(() => null)
    expect(await checkAuthorEnvoy(executable, signal)).toEqual({ version: '0.1.63', capabilities: ['envoy_read'] })
    fakeProcess(() => null, '0.1.62')
    await expect(checkAuthorEnvoy(executable, signal)).rejects.toThrow('envoy_unsupported_version')
    fakeProcess(() => null, '0.1.63', [])
    await expect(checkAuthorEnvoy(executable, signal)).rejects.toThrow('envoy_read_unavailable')
  })

  it('refuses local inputs, mixed public and private DNS, and unapproved executable formats', async () => {
    await expect(readAuthorEnvoy(executable, 'file:///C:/test.txt', signal)).rejects.toThrow()
    await expect(readAuthorEnvoy(executable, 'https://127.0.0.1/', signal)).rejects.toThrow()
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }])
    await expect(readAuthorEnvoy(executable, 'https://example.org/', signal)).rejects.toThrow('unsafe_dns')
    await expect(checkAuthorEnvoy(join(directory, 'envoy.cmd'), signal)).rejects.toThrow('envoy_invalid_executable')
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('bounds the transport and reports evidence truncation separately', async () => {
    fakeProcess(id => receipt({ request_id: id, oversized: 'x'.repeat(300_000) }))
    await expect(readAuthorEnvoy(executable, 'https://example.org/', signal)).rejects.toThrow('envoy_response_limit')
    const block = { id: 'page-text', kind: 'paragraph', origin: 'source_text', content: { text: 'x'.repeat(3_000) } }
    const result = projectAuthorEnvoyResponse(receipt({ blocks: [block] }), requestId)
    expect(result.status).toBe('partial')
    expect(result.evidence[0].text).toHaveLength(2_500)
    expect(result.unresolved).toContain('envoy_evidence_omitted')
  })

  it('downgrades a ready receipt with missing media capability to partial and preserves its evidence', () => {
    const result = projectAuthorEnvoyResponse(receipt({
      errors: [{ code: 'missing_capability', message: 'video ASR unavailable' }],
      blocks: [
        { id: 'page-title', kind: 'title', origin: 'source_text', content: { type: 'text', text: '公开视频标题' } },
        { id: 'page-description', kind: 'paragraph', origin: 'source_text', content: { type: 'text', text: '公开页面简介。' } },
      ],
      coverage: {
        modalities: {
          text: { extraction: 'complete', returned: 2 },
          subtitles: { extraction: 'failed', returned: 0 },
          asr: { extraction: 'failed', returned: 0 },
        },
      },
    }), requestId)

    expect(result).toMatchObject({
      status: 'partial',
      code: 'missing_capability',
      evidence: [
        { id: 'page-title', text: '公开视频标题' },
        { id: 'page-description', text: '公开页面简介。' },
      ],
      coverage: [
        { modality: 'text', extraction: 'complete', returned: 2 },
        { modality: 'subtitles', extraction: 'failed', returned: 0 },
        { modality: 'asr', extraction: 'failed', returned: 0 },
      ],
      unresolved: ['missing_capability'],
    })
  })

  it('refuses an already cancelled check before spawning', async () => {
    await expect(checkAuthorEnvoy(executable, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('preserves timed caption evidence and exposes missing visual coverage', () => {
    const result = projectAuthorEnvoyResponse(receipt({ result: 'needs_host', execution_state: 'waiting_for_host', blocks: [
      { id: 'cue-1', kind: 'transcript', origin: 'subtitle', content: { type: 'text', language: 'zh-Hans', text: '台词。' },
        locator: { type: 'video_time', start_seconds: 1.25, end_seconds: 3.5 } },
      { id: 'media-1', kind: 'video_frame', origin: 'source_video', content: { type: 'video', resource_id: 'private-path' } },
    ], resources: [{ delivery: { path: 'private-path' } }], coverage: {
      modalities: { transcript: { extraction: 'partial', returned: 1 } }, unresolved: ['visual_input_not_available'],
    } }), requestId)
    expect(result.status).toBe('needs_host')
    expect(result.evidence).toEqual([{ id: 'cue-1', kind: 'transcript', text: '台词。', language: 'zh-Hans', startSeconds: 1.25, endSeconds: 3.5 }])
    expect(result.unresolved).toContain('visual_input_not_available')
    expect(JSON.stringify(result)).not.toContain('private-path')
  })

  it('distinguishes partial/empty results from refusals and invalid protocol receipts', () => {
    expect(projectAuthorEnvoyResponse(receipt({ result: 'partial' }), requestId).status).toBe('partial')
    expect(projectAuthorEnvoyResponse(receipt({ result: 'empty', blocks: [] }), requestId).status).toBe('empty')
    const blocked = projectAuthorEnvoyResponse(receipt({ result: 'blocked', blocks: [], errors: [{ code: 'auth_required', message: 'private body' }] }), requestId)
    expect(blocked.code).toBe('auth_required')
    expect(JSON.stringify(blocked)).not.toContain('private body')
    expect(() => projectAuthorEnvoyResponse(receipt(), 'other-id')).toThrow('envoy_invalid_receipt')
    expect(() => projectAuthorEnvoyResponse(receipt({ status: 'ready', result: null }), requestId)).toThrow('envoy_invalid_receipt')
    expect(() => projectAuthorEnvoyResponse(receipt({ result: 'blocked' }), requestId)).toThrow('envoy_invalid_receipt')
  })
})
