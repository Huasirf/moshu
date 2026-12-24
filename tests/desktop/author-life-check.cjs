const { _electron: electron } = require('playwright')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-life-qa-'))
const env = {
  ...process.env, MOSHU_ROOT: profile, USERPROFILE: profile, APPDATA: path.join(profile, 'roaming'), LOCALAPPDATA: path.join(profile, 'local'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.VITE_DEV_SERVER_URL
delete env.BRAVE_SEARCH_API_KEY
delete env.BOCHA_SEARCH_API_KEY

const today = new Date().toISOString().slice(0, 10)
const quote = '她把漏签的一页推到桌角，等同伴自己看见。'
const followupQuote = '同伴没有马上拿笔，而是先把漏签的日期念给她听。'
const readingNote = '我喜欢她给同伴留出发现漏签的时间。'
const readingResolution = '我原先以为她只想省一句提醒，后来发现她希望同伴一起核对。'
const ownerReply = '这一处从补签写到互相核对，很适合保留。'
const diaryText = '我今天总想着一句话说晚一点，会不会给别人留出开口的机会。'
const reflectionText = '给人物一点迟疑，可能比替他说出选择更能解释他为何终于开口。'
const proactiveText = '我在想，你今天有没有碰到一个适合写进故事的小细节？'
const calls = []
const errors = []
let app
let page

const server = http.createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const input = JSON.parse(Buffer.concat(chunks).toString())
  const gemini = /^\/v1beta\/models\/([^:]+):(generateContent|streamGenerateContent)$/
    .exec(new URL(request.url, 'http://127.0.0.1').pathname)
  if (gemini) {
    const model = gemini[1]
    calls.push({ model, kind: 'prose' })
    const result = JSON.stringify({
      candidates: [{ content: { parts: [{ text: `这是由 ${model} 写出的测试正文。` }] } }],
      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20, totalTokenCount: 70 },
    })
    if (gemini[2] === 'streamGenerateContent') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + result + '\n\n')
    } else response.writeHead(200, { 'Content-Type': 'application/json' }).end(result)
    return
  }
  const system = input.messages?.[0]?.content ?? ''
  const reading = system.startsWith('你在顺读一本小说')
  const diary = system.includes('第一人称日记')
  const reflection = system.includes('围绕给定话题写下')
  const planning = system.startsWith('你是小说作者。仅根据本场目标')
  const choosing = system.startsWith('你在决定这个空闲回合做什么')
  if (!reading && !diary && !planning && !reflection && !choosing) {
    response.writeHead(400, { 'Content-Type': 'application/json' }).end('{}')
    return
  }
  calls.push({ model: input.model, kind: reading ? 'reading' : diary ? 'diary' : reflection ? 'reflection' : choosing ? 'choice' : 'materials' })
  const readingInput = reading ? JSON.parse(input.messages.at(-1).content) : null
  const choices = choosing ? JSON.parse(input.messages.at(-1).content).choices : []
  const content = reading
    ? JSON.stringify(readingInput.text.includes(followupQuote)
      ? { notes: [], updates: [{ id: readingInput.earlier[0]?.id, resolution: readingResolution, quote: followupQuote }] }
      : { notes: [{ notice: readingNote, quote, question: '她只是想少说一句话吗？' }], updates: [] })
    : diary ? diaryText : reflection ? reflectionText
      : choosing ? JSON.stringify(choices.includes('reading') ? { action: 'reading' }
        : choices.includes('mail') ? { action: 'mail', text: proactiveText } : { action: 'rest' })
        : JSON.stringify({ choices: [] })
  if (!input.stream) {
    response.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }))
    return
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  response.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n')
  response.end('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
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

async function until(read, predicate) {
  const end = Date.now() + 12_000
  while (Date.now() < end) {
    const value = await read()
    if (predicate(value)) return value
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('Timed out waiting for the author activity to finish')
}

async function saveModel(role, modelId, protocol) {
  const origin = 'http://127.0.0.1:' + server.address().port
  assert.equal((await api('llm:save-model', {
    id: modelId, name: modelId, modelName: modelId, purposes: ['generation'],
    provider: 'custom', protocol, baseUrl: protocol === 'gemini' ? origin : origin + '/v1',
    apiKey: 'qa-only-fake-key', maxTokens: 2048, temperature: 0.5,
  })).success, true)
  await api('author-core:set-model', modelId, role)
}

async function checkWriting() {
  const snapshot = await api('author-core:snapshot-publish')
  assert.ok(snapshot.capabilities.includes('write.model-roles'))
  const project = await api('project:create', { name: '交接验收书', path: profile, genre: '现实', targetAudience: '' })
  assert.ok(project.success, project.error)
  const projectPath = project.projectPath
  await api('db:project-core-update', { authorCore: { mode: 'persona', runtime: 'internal', snapshot } })
  await api('db:blueprint-upsert', {
    chapterNumber: 1, title: '交接', role: '铺垫', purpose: '交接', keyEvents: '同伴主动补签。',
    characters: [], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
  }, projectPath)
  const open = () => api('author-core:execution-open', projectPath, snapshot.snapshotId)
  const task = await open()
  assert.equal(task.dailyModel, 'qa-life-daily')
  assert.equal(task.proseModel, 'gemini-4-qa')
  await api('author-core:experience-plan', projectPath, 'life-materials', {
    snapshotId: snapshot.snapshotId, executionId: task.id, chapterNumber: 1, recall: true,
    scenes: [{ id: 'scene', goal: '让同伴自己看见漏签', endingBoundary: '不知道同伴为什么忘记签字。' }],
  })
  const write = (execution, stage, id) => api('author-core:write-internal', projectPath, id, {
    protocolVersion: 1, snapshotId: snapshot.snapshotId, executionId: execution.id, chapterNumber: 1,
    stage, prompt: '请写交接场景。', system: '写小说正文。', maxTokens: 400,
  })
  const first = await write(task, 'prose', 'life-initial')
  assert.match(first.text, /gemini-4-qa/)
  assert.equal(first.executionId, task.id)
  await saveModel('prose', 'gemini-4-qa-next', 'gemini')
  const continuation = await write(task, 'continuation', 'life-continuation')
  assert.equal(continuation.model, 'gemini-4-qa')
  assert.match(continuation.text, /gemini-4-qa\b/)
  const newTask = await open()
  assert.notEqual(newTask.id, task.id)
  assert.equal(newTask.proseModel, 'gemini-4-qa-next')
  const revision = await write(newTask, 'revision', 'life-revision')
  assert.equal(revision.model, 'gemini-4-qa-next')
  assert.deepEqual(calls.filter(call => call.kind === 'materials' || call.kind === 'prose'), [
    { model: 'qa-life-daily', kind: 'materials' },
    { model: 'gemini-4-qa', kind: 'prose' },
    { model: 'gemini-4-qa', kind: 'prose' },
    { model: 'gemini-4-qa-next', kind: 'prose' },
  ])
  const receipts = await api('author-core:writing-receipts', projectPath)
  assert.deepEqual(Object.fromEntries(receipts.map(item => [item.stage, [item.model, item.status]])), {
    materials: ['qa-life-daily', 'returned'], prose: ['gemini-4-qa', 'returned'],
    continuation: ['gemini-4-qa', 'returned'], revision: ['gemini-4-qa-next', 'returned'],
  })
  await page.reload()
  await page.getByRole('button', { name: '交接验收书', exact: true }).first().click()
  await page.getByRole('button', { name: '人格作者', exact: true }).click()
  await page.getByRole('button', { name: '写作任务', exact: true }).click()
  const panel = page.getByRole('region', { name: '写作任务', exact: true })
  for (const summary of ['阅历构思 · qa-life-daily', '执笔 · gemini-4-qa', '续写 · gemini-4-qa', '改稿 · gemini-4-qa-next']) {
    await panel.locator('summary').filter({ hasText: summary }).waitFor()
  }
  const revisionDetails = panel.locator('details').filter({ has: page.locator('summary').filter({ hasText: '改稿 · gemini-4-qa-next' }) })
  await revisionDetails.locator('summary').click()
  await revisionDetails.getByText(/写作参考 0 · 记忆条目 0 · Token 70/).waitFor()
}

async function run() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  await boot()
  const { revision, ...runtime } = (await api('author-core:runtime-get')).settings
  await api('author-core:runtime-update', { expectedRevision: revision, settings: {
    ...runtime, webAccess: 'off', timeZone: 'UTC', windowStart: '00:00', windowEnd: '23:59',
  } })
  const diary = await api('author-core:diary-page')
  assert.equal(diary.today, today)
  await api('author-core:diary-settings', { ...diary.settings, time: '23:30', visible: true })
  const { profile: growth } = await api('author-core:growth-state')
  await api('author-core:growth-settings', { ...growth, diaryEnabled: true, mailEnabled: true, proactiveQuietHours: 0 })

  await saveModel('daily', 'qa-life-daily', 'openai')
  await saveModel('prose', 'gemini-4-qa', 'gemini')
  await page.getByRole('button', { name: '写作核心', exact: true }).click()
  await page.getByRole('button', { name: '人格作者', exact: true }).click()
  const home = page.locator('.author-life-home')
  await home.getByRole('heading', { name: '人格主页', exact: true }).waitFor()
  assert.equal(await home.locator('img[src*="author-home"], a[href*="dsh-fish"]').count(), 0)

  await home.getByRole('button', { name: '她的日记', exact: true }).click()
  await page.getByRole('button', { name: '现在写一篇', exact: true }).click()
  await page.getByText(diaryText, { exact: true }).waitFor()
  const dailies = () => calls.filter(call => call.kind === 'diary')
  assert.deepEqual(dailies(), [{ model: 'qa-life-daily', kind: 'diary' }])
  assert.equal((await api('author-core:diary-write', { day: today })).text, diaryText)
  assert.equal(dailies().length, 1)
  assert.equal((await api('author-core:diary-page')).entries.length, 1)

  const fixture = path.join(profile, '新人的交接.txt')
  fs.writeFileSync(fixture, '第一章 漏签\n' + quote + '\n\n第二章 核对\n' + followupQuote + '\n')
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, fixture)
  const preview = await api('author-core:reading-pick')
  const sourceId = await api('author-core:reading-enroll', {
    token: preview.token, startOrdinal: preview.chapters[0].startOrdinal, endOrdinal: preview.chapters.at(-1).endOrdinal, usage: 'private',
  })
  const readingBook = (await api('author-core:reading-list')).find(book => book.id === sourceId)
  await api('author-core:reading-schedule', { sourceId, expectedRevision: readingBook.revision, scheduled: true })
  const autonomy = await api('author-core:autonomy-get')
  const { revision: policyRevision, ...policy } = autonomy.policy
  await api('author-core:autonomy-update', { expectedRevision: policyRevision,
    policy: { ...policy, readBooks: true, dailyTasks: 2, dailyReadingUnits: 2, dailyModelCalls: 6 } })
  const wake = await api('author-core:wake', { requestId: 'life-desktop-smoke' })
  assert.equal(wake.status, 'started')
  assert.deepEqual(await api('author-core:wake', { requestId: 'life-desktop-smoke' }), wake)
  const visits = await until(
    () => api('author-core:visit-page', { kind: 'reading', activityId: wake.activityId }),
    value => value.items.some(item => item.sourceId === sourceId),
  ).catch(async error => {
    console.error({ calls, activity: await api('author-core:activity-detail', wake.activityId) })
    throw error
  })
  assert.ok(visits.items.some(item => item.notes.some(note => note.text.includes(readingNote))))
  assert.deepEqual(calls.filter(call => call.kind === 'reading'), [{ model: 'qa-life-daily', kind: 'reading' }])
  await page.locator('.author-hub-nav').getByRole('button', { name: '学习', exact: true }).click()
  await page.locator('.author-learning-hub').getByRole('tab', { name: '学习活动', exact: true }).click()
  await page.getByText(readingNote, { exact: false }).first().waitFor()

  const followup = await api('author-core:wake', { requestId: 'life-desktop-followup' })
  assert.equal(followup.status, 'started')
  const thread = await until(
    () => api('author-core:main-thread-page', { limit: 20 }),
    result => result.events.some(event => event.activityId === followup.activityId && event.text.includes(readingResolution)),
  )
  const letter = thread.events.find(event => event.activityId === followup.activityId)
  assert.equal(letter.evidence[0].sourceId, sourceId)
  await page.locator('.author-hub-nav').getByRole('button', { name: '人格主页', exact: true }).click()
  await page.locator('.author-studio-subnav').getByRole('button', { name: '信箱', exact: true }).click()
  const inbox = page.getByRole('region', { name: '信箱', exact: true })
  await inbox.getByRole('button', { name: '全部', exact: true }).click()
  await inbox.getByText(new RegExp(readingResolution)).waitFor()
  await inbox.getByRole('button', { name: '回复', exact: true }).click()
  await inbox.getByLabel('填写回复').fill(ownerReply)
  await inbox.getByRole('button', { name: '发送回复', exact: true }).click()
  await inbox.getByText(ownerReply, { exact: true }).waitFor()
  const linked = (await api('author-core:main-thread-page', { limit: 20 })).events.find(event => event.sender === 'owner')
  assert.equal(linked.replyToEventId, letter.id)
  assert.equal(linked.text, ownerReply)

  const currentAutonomy = await api('author-core:autonomy-get')
  const { revision: activityRevision, ...activityPolicy } = currentAutonomy.policy
  await api('author-core:autonomy-update', { expectedRevision: activityRevision, policy: { ...activityPolicy, dailyTasks: 3 } })
  await page.locator('.author-hub-nav').getByRole('button', { name: '权限与控制', exact: true }).click()
  assert.equal(await page.locator('.author-studio-chat-shell').count(), 0)
  const wakeForm = page.locator('.author-wake-settings')
  await wakeForm.getByLabel(/^叫醒后做什么/).selectOption('reflection')
  await wakeForm.getByRole('button', { name: '保存设置', exact: true }).click()
  await until(() => api('author-core:wake-prefs-get'), value => value.settings.manualMode === 'reflection')
  await page.locator('.author-hub-nav').getByRole('button', { name: '人格主页', exact: true }).click()
  await home.getByRole('button', { name: '现在叫醒', exact: true }).click()
  await until(() => api('author-core:wake-prefs-get'), value => value.recent.some(item =>
    !item.requestId.startsWith('life-desktop-') && item.status === 'completed'))
  await home.getByRole('button', { name: '查看活动回执', exact: true }).click()
  await page.getByText(reflectionText, { exact: false }).waitFor()
  assert.deepEqual(calls.filter(call => call.kind === 'reflection'), [{ model: 'qa-life-daily', kind: 'reflection' }])
  const recentWake = (await api('author-core:wake-prefs-get')).recent.find(item => item.requestId !== 'life-desktop-smoke' &&
    item.requestId !== 'life-desktop-followup')
  assert.equal(recentWake.status, 'completed')
  assert.equal((await api('author-core:main-thread-page', { limit: 20 })).events.some(event => event.activityId === recentWake.activityId), false)
  const lastPolicy = (await api('author-core:autonomy-get')).policy
  await api('author-core:autonomy-update', { expectedRevision: lastPolicy.revision, policy: { ...activityPolicy, dailyTasks: 4, dailyModelCalls: 6 } })
  const wakeSettings = (await api('author-core:wake-prefs-get')).settings
  await api('author-core:wake-prefs-update', { ...wakeSettings, manualMode: 'available' })
  const proactive = await api('author-core:wake', { requestId: 'life-desktop-proactive' })
  assert.equal(proactive.status, 'started')
  const received = await until(() => api('author-core:main-thread-page', { limit: 20 }), value =>
    value.events.some(event => event.activityId === proactive.activityId && event.text === proactiveText))
  assert.equal(received.events.filter(event => event.activityId === proactive.activityId).length, 1)
  await checkWriting()

  await app.close()
  app = undefined
  await boot()
  const entries = (await api('author-core:diary-page')).entries
  assert.equal(entries.length, 1)
  assert.equal(entries[0].text, diaryText)
  assert.equal(entries[0].day, today)
  assert.equal((await api('author-core:diary-write', { day: today })).text, diaryText)
  assert.equal(dailies().length, 1)
  assert.ok((await api('author-core:main-thread-page', { limit: 20 })).events.some(event => event.id === linked.id))
  assert.deepEqual(errors, [])
  console.log('Verified author home, daily diary idempotence/restart, wake and TXT note audit, Gemini execution binding, and per-step writing receipts.')
}

run().catch(error => { console.error(error); process.exitCode = 1 }).finally(async () => {
  await app?.close().catch(() => {})
  server.closeAllConnections()
  server.close()
})
