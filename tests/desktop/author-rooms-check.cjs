const { _electron: electron } = require('playwright')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-rooms-qa-'))
const env = {
  ...process.env, MOSHU_ROOT: profile, USERPROFILE: profile, APPDATA: path.join(profile, 'roaming'), LOCALAPPDATA: path.join(profile, 'local'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.VITE_DEV_SERVER_URL
delete env.BRAVE_SEARCH_API_KEY
delete env.BOCHA_SEARCH_API_KEY

const privateSummary = '只带到私聊里的第三封信。'
const privateMessage = '请看我刚才补写的私人物件。'
const privateReply = '大肥鱼在私聊里继续上一次的话题。'
const memberQuote = '群友阿宁说，纸船要等风停后才能出发。'
const groupReply = '大肥鱼请群友讲讲什么时候会停风。'
const stanceText = '我欣赏阿宁愿意等天气转好。至于缘由，我还拿不准。'
const dreamText = '我梦见纸船漂过屋顶，影子铺在一杯水上。'
const calls = []
const errors = []
let app
let page

const server = http.createServer(async (request, response) => {
  try {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const input = JSON.parse(Buffer.concat(chunks).toString())
    const instruction = input.messages?.[0]?.content ?? ''
    const kind = instruction.includes('梦境小品') ? 'dream'
      : instruction.includes('记录你对指定原话') ? 'stance' : instruction.includes('当前房间里被选中的那一句') ? 'reply' : null
    if (!kind) {
      response.writeHead(400, { 'Content-Type': 'application/json' }).end('{}')
      return
    }
    const payload = JSON.parse(input.messages.at(-1).content)
    calls.push({ model: input.model, kind, payload })
    const content = kind === 'dream' ? dreamText : kind === 'stance' ? stanceText
      : payload.audience === '本群成员' ? groupReply : privateReply
    if (!input.stream) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
    response.end('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  } catch {
    response.writeHead(400, { 'Content-Type': 'application/json' }).end('{}')
  }
})

function api(channel, ...args) {
  return page.evaluate(([name, values]) => window.moshuAPI.invoke(name, ...values), [channel, args])
}

async function boot() {
  const executablePath = process.env.MOSHU_QA_PACKAGED || undefined
  app = await electron.launch({
    executablePath, args: ['--user-data-dir=' + path.join(profile, 'browser'), ...(executablePath ? [] : [root])], env,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForFunction(() => window.moshuAPI)
  assert.equal(path.resolve(await api('config:get-moshu-home')), path.join(profile, 'config'))
  await page.evaluate(() => {
    localStorage.setItem('moshu-feature-tour-v1', 'seen')
    localStorage.setItem('moshu-locale', 'zh-CN')
  })
  await page.reload()
}

async function openPanel() {
  await page.getByRole('button', { name: '写作核心', exact: true }).click()
  await page.getByRole('button', { name: '人格作者', exact: true }).click()
  const panel = page.locator('.author-rooms')
  const roomEntry = page.locator('.author-studio-subnav').getByRole('button', { name: '房间与交接', exact: true })
  await roomEntry.click()
  await panel.getByRole('heading', { name: '住所与生活' }).waitFor()
  return panel
}

function saveForm(panel, field) {
  return panel.getByLabel(field).locator('xpath=ancestor::form[1]').getByRole('button', { name: '保存', exact: true }).click()
}

async function checkPrivateRoom(panel) {
  await panel.getByRole('button', { name: '换到新私聊房间' }).click()
  await panel.getByLabel('房间名称').fill('纸船私聊')
  await panel.locator('summary').filter({ hasText: '粘贴交接单' }).click()
  await panel.getByLabel('粘贴交接单', { exact: true }).fill([
    '# 交接单', '## 给写这份交接单的 AI', '说明应忽略。', '### 怎么用', '子说明也应忽略。',
    '## 你是谁', privateSummary, '## 工具', '测试工具不应进入房间。', '## 称呼', '测试称呼不应进入房间。',
  ].join('\n'))
  await panel.getByRole('button', { name: '预览交接内容', exact: true }).click()
  assert.equal(await panel.getByLabel('接着聊什么（可选）').inputValue(), privateSummary)
  await saveForm(panel, '房间名称')
  await panel.getByRole('heading', { name: '纸船私聊', exact: true }).waitFor()
  const id = (await api('author-rooms:state')).activeRoomId
  const post = async text => {
    await panel.getByLabel('记录消息').fill(text)
    await saveForm(panel, '记录消息')
    await panel.getByText(text, { exact: true }).waitFor()
    await panel.getByRole('button', { name: '请她回答', exact: true }).first().click()
  }
  await post(privateMessage)
  await panel.getByText(privateReply, { exact: true }).waitFor()
  await panel.getByText('交接内容已使用', { exact: true }).click()
  await panel.locator('summary').filter({ hasText: '复制交接单' }).click()
  const exported = await panel.getByLabel('复制交接单', { exact: true }).inputValue()
  assert.match(exported, /^# 交接单\n\n## 待续事项\n\n/)
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async value => { window.copiedHandoff = value } },
  }))
  await panel.getByRole('button', { name: '复制交接单', exact: true }).click()
  await panel.getByText('交接单已复制。', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => window.copiedHandoff), exported)
  await post('下一句是验收用的普通文字。')
  await panel.getByText(privateReply, { exact: true }).nth(1).waitFor()
  const privateCalls = calls.filter(call => call.kind === 'reply')
  assert.equal(privateCalls.length, 2)
  assert.equal(privateCalls[0].payload.handoff, privateSummary)
  assert.ok(!Object.hasOwn(privateCalls[1].payload, 'handoff'))
  return id
}

async function checkGroup(panel) {
  await panel.getByRole('button', { name: '创建群房' }).click()
  await panel.getByLabel('房间名称').fill('纸船群房')
  await saveForm(panel, '房间名称')
  await panel.getByRole('heading', { name: '纸船群房', exact: true }).waitFor()
  const roomId = (await api('author-rooms:state')).activeRoomId
  await panel.getByLabel('成员显示名').fill('阿宁')
  await panel.getByRole('button', { name: '添加成员' }).click()
  await panel.getByRole('option', { name: '阿宁', exact: true }).waitFor({ state: 'attached' })
  await panel.getByLabel('说话人').selectOption({ label: '阿宁' })
  await panel.getByLabel('记录消息').fill(memberQuote)
  await saveForm(panel, '记录消息')
  await panel.getByText(memberQuote, { exact: true }).waitFor()
  await panel.getByRole('button', { name: '请她回答', exact: true }).click()
  await panel.getByText(groupReply, { exact: true }).waitFor()
  const call = calls.filter(item => item.kind === 'reply').at(-1)
  assert.equal(call.payload.current.text, memberQuote)
  assert.equal(call.payload.current.name, '阿宁')
  assert.ok(!JSON.stringify(call.payload).includes(privateSummary))
  assert.ok(!JSON.stringify(call.payload).includes(privateMessage))
  await panel.getByRole('button', { name: '请她记录立场', exact: true }).click()
  await panel.getByRole('status').last().waitFor({ state: 'hidden' })
  await panel.getByRole('button', { name: '她认识的人', exact: true }).click()
  await panel.getByLabel('档案对象').selectOption({ label: '阿宁' })
  await panel.getByText(memberQuote, { exact: true }).first().waitFor()
  await panel.getByText(stanceText, { exact: true }).waitFor()
  const view = await api('author-rooms:page', roomId)
  assert.equal(view.stances[0].evidenceId, view.messages.find(message => message.text === memberQuote).id)
  await panel.getByRole('button', { name: '房间与交接', exact: true }).click()
  await panel.getByLabel('说话人').selectOption({ label: '阿宁' })
  const correction = '群友阿宁补充，是岸上没开灯。'
  await panel.getByLabel('记录消息').fill(correction)
  await saveForm(panel, '记录消息')
  await panel.getByText(correction, { exact: true }).waitFor()
  await panel.getByRole('button', { name: '她认识的人', exact: true }).click()
  await panel.getByLabel('档案对象').selectOption({ label: '阿宁' })
  await panel.getByRole('button', { name: '用另一句原话复核', exact: true }).click()
  await panel.getByLabel('作为新证据的原话').selectOption({ label: correction })
  await panel.getByRole('button', { name: '用另一句原话复核', exact: true }).click()
  await panel.getByText(/先前的立场/).waitFor()
  const revised = await api('author-rooms:page', roomId)
  assert.equal(revised.stances[0].supersedes, view.stances[0].id)
  assert.equal(revised.stances[0].evidence.text, correction)
  return roomId
}

async function checkOutingAndDream(panel, groupId) {
  await panel.getByRole('button', { name: '房间与交接', exact: true }).click()
  await panel.getByRole('button', { name: '开始出门' }).click()
  await panel.getByLabel('目的地或这次想做的事').fill('走到港口')
  await saveForm(panel, '目的地或这次想做的事')
  await panel.getByRole('heading', { name: '走到港口', exact: true }).waitFor()
  await panel.getByLabel('记录消息').fill('在岸边碰见一盏亮灯。')
  await saveForm(panel, '记录消息')
  await panel.getByRole('button', { name: '请她回答', exact: true }).click()
  await panel.getByRole('button', { name: '提议带回这句', exact: true }).click()
  await panel.getByRole('button', { name: '带回住所', exact: true }).click()
  await panel.getByText('已带回', { exact: true }).waitFor()
  await panel.getByRole('button', { name: '结束出门并返回' }).click()
  await panel.getByRole('heading', { name: '纸船群房', exact: true }).waitFor()
  assert.equal((await api('author-rooms:state')).activeRoomId, groupId)
  await panel.getByRole('button', { name: '她的梦', exact: true }).click()
  await panel.getByLabel('给她一个梦的意象（可选）').fill('纸船和雨夜')
  await panel.getByRole('button', { name: '请她写梦' }).click()
  await panel.getByText(dreamText, { exact: true }).waitFor()
  await panel.getByRole('button', { name: '看过与说过', exact: true }).click()
  await panel.getByText(groupReply, { exact: true }).waitFor()
  await panel.getByText(privateReply, { exact: true }).first().waitFor()
  assert.equal(await panel.getByText(dreamText, { exact: true }).count(), 0)
}

async function checkLegacyArchive() {
  const source = path.join(profile, 'legacy-fixture')
  const write = (key, body) => {
    const file = path.join(source, key)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
  }
  write('config.json', '{"diary":{"visible":true}}')
  write('diary/2026-11-20.md', '合成的旧日记。')
  write('out/2026-11-20.md', '# 日报\n合成的旧日报。\n\n## 她的日记\n这句来自日报中嵌入的旧日记。')
  write('works/w-1/v2-纸船初稿.md', '# 合成作品\n第二版纸船。')
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, source)
  await page.getByRole('button', { name: '权限与控制', exact: true }).click()
  await page.getByRole('button', { name: '数据与插件', exact: true }).click()
  const panel = page.locator('.author-legacy-import')
  await panel.getByRole('button', { name: '选择旧数据目录' }).click()
  await panel.getByText('纸船初稿 · v2', { exact: true }).waitFor()
  await panel.getByRole('button', { name: '选中可导入条目', exact: true }).click()
  await panel.getByRole('button', { name: '导入所选 (3)', exact: true }).click()
  await panel.getByText('已导入条目 3 · 已导入 0', { exact: true }).waitFor()
  await panel.getByRole('button', { name: /^纸船初稿 · v2/ }).click()
  await panel.getByText('第二版纸船。', { exact: false }).waitFor()
  const [report] = (await api('author-legacy:list', { kind: 'report' })).entries
  assert.equal((await api('author-legacy:detail', report.id)).body, '# 日报\n合成的旧日报。')
}

async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  await boot()
  const model = 'qa-residence-daily'
  const runtime = (await api('author-core:runtime-get')).settings
  const { revision, ...settings } = runtime
  await api('author-core:runtime-update', { expectedRevision: revision, settings: { ...settings, timeZone: 'UTC' } })
  const { profile: growth } = await api('author-core:growth-state')
  await api('author-core:growth-settings', { ...growth, diaryEnabled: false })
  assert.equal((await api('llm:save-model', {
    id: model, name: model, modelName: model, purposes: ['generation'], provider: 'custom', protocol: 'openai',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: 'qa-only-key', maxTokens: 2048, temperature: 0.5,
  })).success, true)
  await api('author-core:set-model', model, 'daily')
  const panel = await openPanel()
  const privateRoom = await checkPrivateRoom(panel)
  const groupId = await checkGroup(panel)
  await checkOutingAndDream(panel, groupId)
  await checkLegacyArchive()
  await app.close()
  app = undefined
  await boot()
  const reopened = await api('author-rooms:state')
  assert.equal(reopened.activeRoomId, groupId)
  assert.equal(reopened.dreams[0].text, dreamText)
  assert.equal(reopened.keepsakes[0].status, 'accepted')
  assert.equal((await api('author-rooms:page', privateRoom)).messages.length, 4)
  assert.ok((await api('author-rooms:page', privateRoom)).handoff.consumedAt)
  assert.equal((await api('author-legacy:list')).entries.length, 3)
  assert.deepEqual(calls.map(call => call.model), Array(7).fill(model))
  assert.deepEqual(errors, [])
  console.log('Verified desktop rooms, handoff document preview and one-use reply, group attribution, stances, outing, dream, daily speech, legacy archive and restart.')
}

run().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => {
  await app?.close().catch(() => {})
  server.closeAllConnections()
  server.close()
})
