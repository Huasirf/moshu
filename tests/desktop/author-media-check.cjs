const { _electron: electron } = require('playwright')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '../..')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-author-media-qa-'))
const installed = path.join(process.env.MOSHU_ROOT || path.join(os.homedir(), 'MoShu'), 'config', 'tools', 'ffmpeg.exe')
const ffmpeg = process.env.MOSHU_AUTHOR_FFMPEG || (fs.existsSync(installed) ? installed : 'ffmpeg')
const env = {
  ...process.env, MOSHU_ROOT: profile, USERPROFILE: profile, APPDATA: path.join(profile, 'roaming'), LOCALAPPDATA: path.join(profile, 'local'),
  MOSHU_AUTHOR_FFMPEG: ffmpeg, BOCHA_SEARCH_API_KEY: 'synthetic-search-key',
}
delete env.ELECTRON_RUN_AS_NODE
delete env.VITE_DEV_SERVER_URL
delete env.BRAVE_SEARCH_API_KEY

const bvid = 'BV1xx411c7mD'
const videoUrl = 'https://www.bilibili.com/video/' + bvid + '/?p=2'
const fixture = path.join(profile, 'synthetic.mp4')
const description = '画面里是测试色条和图形。'
const transcript = '这是模拟服务提供的合成转写。'
const roomReply = '我想再听你讲讲这只纸船。'
const externalMessage = '这只纸船预定在傍晚出发。'
const bridgeSecret = 'synthetic-bridge-secret-24'
const net = { model: [], web: [], bridge: [] }
let app
let page

const server = http.createServer(async (request, response) => {
  try {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const json = data => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    if (request.url === '/bridge') {
      assert.equal(request.headers.authorization, 'Bearer ' + bridgeSecret)
      const packet = JSON.parse(body.toString('utf8'))
      net.bridge.push(packet)
      const common = { protocol: 1, audience: packet.audience }
      if (packet.action === 'probe') return json({ ...common, status: 'ok' })
      if (packet.action === 'receive') return json({ ...common, status: 'ok', cursor: 'fixture-event',
        entries: packet.after ? [] : [{ id: 'fixture-event', senderId: 'guest42', senderName: '顾读者', at: Date.now(), text: externalMessage }] })
      return json({ ...common, status: 'delivered', id: 'remote-delivery' })
    }
    if (request.url.startsWith('/web')) {
      net.web.push(request.url)
      const body = request.url === '/web'
        ? '<title>合成网页</title><main>我们先观察纸船在哪里靠岸。<a href="/web-follow?token=example">下一页</a></main>'
        : '<title>第二个合成网页</title><main>河口两座桥相隔十步。</main>'
      return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(body)
    }
    if (request.url === '/v1/audio/transcriptions') {
      assert.match(request.headers['content-type'], /^multipart\/form-data/)
      net.model.push({ kind: 'audio', riff: body.includes(Buffer.from('RIFF')), asr: body.includes(Buffer.from('fixture-asr')) })
      return json({ text: transcript })
    }
    const input = JSON.parse(body.toString('utf8'))
    const prompt = input.messages[0]?.content
    const parts = input.messages.at(-1).content
    let content
    if (Array.isArray(parts)) {
      net.model.push({ kind: 'frame', model: input.model, jpeg: parts[0].image_url.url.startsWith('data:image/jpeg;base64,/9j/') })
      content = description
    } else if (prompt.includes('当前房间里被选中的那一句')) {
      net.model.push({ kind: 'room', model: input.model, body: JSON.parse(parts) })
      content = roomReply
    } else {
      const sources = JSON.parse(parts).sources
      net.model.push({ kind: 'summary', model: input.model, sources })
      content = JSON.stringify({ findings: [] })
    }
    if (!input.stream) return json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
    response.end('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  } catch {
    response.writeHead(500, { 'Content-Type': 'application/json' }).end('{}')
  }
})

const api = (channel, ...args) => page.evaluate(([name, values]) => window.moshuAPI.invoke(name, ...values), [channel, args])

async function waitFor(read, predicate) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const value = await read()
    if (predicate(value)) return value
    await new Promise(resolve => setTimeout(resolve, 80))
  }
  throw new Error('Expected activity receipt was not available')
}

async function mockPublicSources(base) {
  await app.evaluate(({ dialog }, input) => {
    const fetch = globalThis.fetch
    const https = process.getBuiltinModule('node:https')
    const http = process.getBuiltinModule('node:http')
    const fs = process.getBuiltinModule('node:fs')
    const httpsRequest = https.request
    const fixture = fs.readFileSync(input.fixture)
    https.request = function (options, callback) {
      if (options.hostname === '93.184.216.34') return http.request(input.base + options.path, callback)
      return httpsRequest.call(https, options, callback)
    }
    globalThis.fetch = async (value, options) => {
      const url = new URL(String(value))
      if (url.hostname === 'api.bochaai.com') return Response.json({ code: 200, data: { webPages: { value: [{ url: 'https://93.184.216.34/web' }] } } })
      if (url.hostname === 'fixture.bilivideo.com') return new Response(fixture)
      if (url.hostname === 'api.bilibili.com') {
        if (url.pathname === '/x/player/pagelist') return Response.json({ code: 0, data: [{ page: 2, cid: 202, part: '合成视频 P2' }] })
        if (url.pathname === '/x/player/v2') return Response.json({ code: 0, data: { subtitle: { subtitles: [] } } })
        if (url.pathname === '/x/player/playurl' && url.searchParams.get('cid') === '202') {
          return Response.json({ code: 0, data: { durl: [{ url: 'https://fixture.bilivideo.com/synthetic.mp4?token=secret' }] } })
        }
        throw new Error('unexpected Bilibili route')
      }
      if (url.origin !== input.base) throw new Error('unexpected test network destination')
      return fetch(value, options)
    }
    dialog.showMessageBox = async (_, dialogOptions) => {
      if (!dialogOptions.detail.includes(input.base + '/bridge') || !dialogOptions.detail.includes(input.roomReply) ||
        !dialogOptions.message.includes('fixture-audience')) throw new Error('incorrect external approval target')
      globalThis.mediaApprovalCount = (globalThis.mediaApprovalCount ?? 0) + 1
      return { response: globalThis.mediaApprovalCount === 1 ? 0 : 1, checkboxChecked: false }
    }
  }, { base, fixture, roomReply })
}

async function configureModels(base) {
  for (const name of ['daily-fixture', 'vision-fixture', 'audio-fixture']) {
    await api('llm:save-model', { id: name, name, provider: 'openai', protocol: 'openai', modelName: name,
      baseUrl: base + '/v1', apiKey: 'synthetic-key', purposes: ['generation', 'summary'], temperature: 0, maxTokens: 2048 })
  }
  await api('author-core:set-model', 'daily-fixture', 'daily')
}

async function checkWeb() {
  const { settings } = await api('author-core:runtime-get')
  await api('author-core:runtime-update', { expectedRevision: settings.revision,
    settings: { ...settings, searchProvider: 'bocha', webAccess: 'scheduled', windowStart: '00:00', windowEnd: '23:59' } })
  await api('author-core:research-schedule-save', { topic: '纸船研究', kind: 'autonomous', interests: ['纸船研究'],
    medium: 'web', enabled: true, dailyTime: '01:15' })
  const schedule = (await api('author-core:research-list')).schedules[0]
  const activityId = await api('author-core:research-start', { scheduleId: schedule.id })
  const detail = await waitFor(() => api('author-core:activity-detail', activityId), value => value && value.status !== 'running')
  assert.ok(['completed', 'partial'].includes(detail.status), JSON.stringify(detail))
  assert.deepEqual(net.web, ['/web', '/web-follow'])
  assert.ok(detail.events.some(event => event.type === 'discovered' && event.origin === 'page' &&
    event.url === 'https://93.184.216.34/web-follow' && event.fromUrl === 'https://93.184.216.34/web'))
}

async function checkMedia() {
  const initial = await api('author-media:state')
  assert.deepEqual(new Set(initial.models.map(model => model.id)), new Set(['daily-fixture', 'vision-fixture', 'audio-fixture']))
  assert.ok(!JSON.stringify(initial.models).includes('synthetic-key'))
  await api('author-media:settings', { ...initial.settings, readVideoFrames: true, visionModelId: 'vision-fixture',
    audioProfileId: 'audio-fixture', audioModel: 'fixture-asr' })
  assert.deepEqual(await api('author-media:probe'), { ffmpeg: 'available', vision: 'ready_to_test', audio: 'ready_to_test', biliPublish: 'disabled' })
  await page.getByRole('button', { name: '写作核心', exact: true }).click()
  await page.getByRole('button', { name: '人格作者', exact: true }).click()
  await page.getByRole('button', { name: '权限与控制', exact: true }).click()
  await page.getByRole('button', { name: '连接与账号', exact: true }).click()
  await page.getByRole('button', { name: '连接器', exact: true }).click()
  const panel = page.locator('.author-media-connector')
  await panel.getByRole('heading', { name: '媒体与外部连接器' }).waitFor()
  assert.equal(await panel.locator('label').filter({ has: page.getByText('画面模型', { exact: true }) }).locator('select').inputValue(), 'vision-fixture')
  assert.equal(await panel.locator('label').filter({ has: page.getByText('音频服务', { exact: true }) }).locator('select').inputValue(), 'audio-fixture')
  await panel.getByLabel('要读取的 B 站视频链接').fill(videoUrl)
  await panel.getByRole('button', { name: '读取这个分 P' }).click()
  await waitFor(() => api('author-core:visit-page', { kind: 'bilibili' }), result =>
    result.items.some(visit => visit.url === videoUrl && visit.model?.returnedAt &&
      visit.media?.every(sample => sample.status === 'returned')))
  await panel.getByRole('button', { name: '查看访问记录' }).click()
  await page.getByText(/CID 202 · 1000 ms · 已返回/).first().waitFor()
  const { items } = await api('author-core:visit-page', { kind: 'bilibili' })
  const visit = items.find(item => item.url === videoUrl)
  assert.equal(visit.media.find(sample => sample.kind === 'frame').model, 'vision-fixture')
  assert.equal(visit.media.find(sample => sample.kind === 'audio').model, 'fixture-asr')
  assert.equal(visit.model.inputs.find(input => input.kind === 'bilibili_frame').fragmentCount, 1)
  assert.equal(visit.model.inputs.find(input => input.kind === 'bilibili_audio').fragmentCount, 1)
  assert.ok(!JSON.stringify(visit).includes('token=secret'))
  assert.deepEqual(net.model.find(call => call.kind === 'frame'), { kind: 'frame', model: 'vision-fixture', jpeg: true })
  assert.deepEqual(net.model.find(call => call.kind === 'audio'), { kind: 'audio', riff: true, asr: true })
  const summary = net.model.find(call => call.kind === 'summary' && call.sources.some(source => source.kind === 'bilibili_frame'))
  assert.equal(summary.model, 'daily-fixture')
  assert.deepEqual(summary.sources.map(source => source.text), [description, transcript])
}

async function checkBridge(base) {
  const rooms = await api('author-rooms:state')
  await api('author-rooms:change', { action: 'create', revision: rooms.revision, requestId: 'group-fixture', kind: 'group', title: '桥接群验收' })
  const roomId = (await api('author-rooms:state')).activeRoomId
  const { connectors: [bridge] } = await api('author-connector:save', { name: '合成桥接', endpoint: base + '/bridge', audience: 'fixture-audience',
    enabled: true, revision: 0, roomId, secret: bridgeSecret })
  const target = { connectorId: bridge.id, expectedRevision: bridge.revision }
  assert.deepEqual(await api('author-connector:probe', target), { status: 'connected' })
  assert.equal((await api('author-connector:receive', target))[0].text, externalMessage)
  assert.deepEqual(await api('author-connector:receive', target), [])
  const { messages } = await api('author-rooms:page', roomId)
  assert.equal(messages.filter(message => message.text === externalMessage).length, 1)
  await api('author-rooms:change', { action: 'reply', roomId, requestId: 'reply-fixture', messageId: messages[0].id })
  const [reply] = await api('author-connector:group-replies', target)
  assert.equal(reply.text, roomReply)
  const request = { ...target, requestId: 'delivery-fixture', messageId: reply.id, text: '不属于这间群房的草稿。' }
  assert.equal(await api('author-connector:deliver', request), null)
  assert.equal(net.bridge.filter(packet => packet.action === 'deliver').length, 0)
  const delivery = await api('author-connector:deliver', request)
  assert.equal(delivery.status, 'delivered')
  assert.equal(delivery.externalId, 'remote-delivery')
  assert.equal((await api('author-connector:deliver', { ...request, requestId: 'delivery-again' })).externalId, delivery.externalId)
  assert.deepEqual(net.bridge.filter(packet => packet.action === 'deliver').map(packet => packet.text), [roomReply])
  await assert.rejects(() => api('author-connector:bilibili-publish', { sourceUrl: videoUrl, text: '合成评论', requestId: 'disabled' }),
    /PUBLISH_DISABLED/)
}

async function main() {
  const creation = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=10:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=2', '-c:v', 'libx264', '-threads', '1',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '-y', fixture], { windowsHide: true })
  assert.equal(creation.status, 0, 'Generate synthetic media with FFmpeg: ' + (creation.stderr?.toString() || creation.error))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  const executablePath = process.env.MOSHU_QA_PACKAGED || undefined
  app = await electron.launch({ executablePath, args: ['--user-data-dir=' + path.join(profile, 'browser'), ...(executablePath ? [] : [root])], env })
  page = await app.firstWindow()
  page.setDefaultTimeout(17_000)
  await page.waitForFunction(() => window.moshuAPI)
  assert.equal(path.resolve(await api('config:get-moshu-home')), path.join(profile, 'config'))
  await page.evaluate(() => {
    localStorage.setItem('moshu-feature-tour-v1', 'seen')
    localStorage.setItem('moshu-locale', 'zh-CN')
  })
  await page.reload()
  await mockPublicSources(base)
  await configureModels(base)
  await checkWeb()
  await checkMedia()
  await checkBridge(base)
  console.log('Author media desktop QA passed: webpage discovery, P2 frame/audio, distinct models and scoped bridge delivery.')
}

main().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => {
  if (app) await app.close().catch(() => {})
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(profile, { recursive: true, force: true })
})
