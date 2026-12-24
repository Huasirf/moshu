const { _electron: electron } = require('playwright')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-author-qa-'))
const env = { ...process.env, MOSHU_ROOT: profile, USERPROFILE: profile, APPDATA: path.join(profile, 'roaming'), LOCALAPPDATA: path.join(profile, 'local') }
delete env.ELECTRON_RUN_AS_NODE
delete env.VITE_DEV_SERVER_URL
delete env.BRAVE_SEARCH_API_KEY
delete env.BOCHA_SEARCH_API_KEY
const modelId = 'qa-persona'
const firstReadingQuote = '他把第一张破饼塞给帮忙的孩子。'
const laterReadingQuote = '圆饼好了，孩子用铲子在中间戳了个洞。'
const readingFixtureNote = '摊主把一张饼留给了孩子。'
const readingFixtureResolution = '孩子主动重复了摊主的动作。'
const writingFixtureChoice = '领班把登记表转过去，让新人自己指认下一项。'
const scheduledFirstQuote = '燕子叼着一根枯草停在门沿。'
const scheduledLaterQuote = '卖纸的人在窗下敲了两声。'
const scheduledNote = '门沿上停过一只衔草的燕子。'
const traceAssetTitle = '油纸交接簿'
const traceAssetExcerpt = '册页左下角留着一枚方形油印。'
const traceHiddenFact = '隐情夹具：蓝色钥匙在排水井盖下面。'
const traceVisibleClue = '窗缝里压着半条带湿痕的纸。'
const traceReferenceExcerpt = '交班时用指尖依次点过还没有签完的格子。'
const traceDraft = '领班把油纸交接簿转了半圈，方形油印正好朝着许青。许青沿着那行发黄的格子挨个点过去，指腹停在空白处。领班没有把笔递给她。他松开压住纸角的手，等她自己伸过去拿。窗缝里露着湿纸，许青看了一眼，没有去碰。她要先做完面前这件事。“这一格呢？”她把簿子推回去。领班拉开凳子坐下，让她继续指认下一项。'
const requests = []
let app
let page
const server = http.createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const payload = JSON.parse(Buffer.concat(chunks).toString())
  requests.push(payload)
  if (payload.messages.at(-1).content === '等待停止测试') return
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  let content = '完成作者工作台验收。'
  const system = payload.messages[0].content
  if (system.startsWith('你在顺读一本小说')) {
    const input = JSON.parse(payload.messages.at(-1).content)
    content = JSON.stringify(input.text.includes(scheduledFirstQuote) ? {
      notes: [{ notice: scheduledNote, quote: scheduledFirstQuote }], updates: [],
    } : input.text.includes(scheduledLaterQuote) ? { notes: [], updates: [] } : input.text.includes(firstReadingQuote) ? {
      notes: [{ notice: readingFixtureNote, quote: firstReadingQuote, question: '真是因为摊坏了吗？',
        craft: { favorite: '我喜欢摊主把第一张破饼留给孩子这一处。', why: '动作简短，却让人物关系先于解释被看见。',
          technique: '让照顾落在一个明确动作上，而不是替人物说明心意。',
          boundary: '人物主动权重要、时间允许时有效，眼前有危险时应先行动。',
          imitation: '柜台边的新人核完一栏，自己把单据转给下一个人，让她接着往下看。',
          outcome: '试写保留了行动变化，也避免了说明动机。', tags: ['行动交接', '人物关系'] },
      }], updates: [],
    } : {
      notes: [], updates: [{
        id: input.earlier[0]?.id, resolution: readingFixtureResolution, quote: laterReadingQuote,
        experience: {
          situation: '交接时，读者对前人的行为有一个暂时解释。',
          choice: '接班的人自己重做同一个动作。',
          consequence: '通过伏笔回收让读者重新理解两人的关系。',
          tags: ['交接', '伏笔回收'],
        },
      }],
    })
  } else if (system.startsWith('你是小说作者。仅根据本场目标')) {
    const input = JSON.parse(payload.messages.at(-1).content)
    content = JSON.stringify({ choices: input.map(scene => ({
      sceneId: scene.id, actions: [writingFixtureChoice], experienceIds: scene.experiences.map(note => note.id),
    })) })
  } else if (system.includes('【作者表达指导】') && payload.messages.at(-1).content.includes(traceReferenceExcerpt)) {
    content = traceDraft
  } else if (system.includes('提炼 1 至 4 条')) {
    const { kind, samples } = JSON.parse(payload.messages.at(-1).content)
    const sample = samples[0]
    const quote = kind === 'txt'
      ? sample.text.match(/^\d+ 她先摸到那把雨伞，再开门确认走廊里有没有人。$/m)[0]
      : sample.text.trim()
    content = JSON.stringify([{
      title: kind ? '清楚交代动作' : '反馈确认交接结果',
      technique: kind ? '关键动作紧接一个可见结果。' : '交班时先说票据是否已经交给下一班。',
      useWhen: '动作改变人物的选择时。',
      counterexample: '例行进门可一笔带过。', expectedEffect: '让人跟得上人物的决定。', sceneTags: ['行动交接'],
      evidence: [{ sampleId: sample.sampleId, quote, observation: '动作紧接人物想确认的事情。', relation: 'supports' }],
      examplePairs: [{ context: '把仓库门推开检查', good: '他抬起卷门，热气扑到脸上。', bad: '他把卷门抬起来，又把它抬高了一点。', why: '动作改变了可感知的状态。' }],
    }])
  }
  response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content } }] }) + '\n\n')
  response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n')
})
const api = (channel, ...args) => page.evaluate(([ch, parameters]) => window.moshuAPI.invoke(ch, ...parameters), [channel, args])
const errors = []

async function boot() {
  const executablePath = process.env.MOSHU_QA_PACKAGED || undefined
  app = await electron.launch({ executablePath, args: ['--user-data-dir=' + path.join(profile, 'browser'), ...(executablePath ? [] : [root])], env })
  page = await app.firstWindow()
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(12000)
  await page.waitForFunction(() => window.moshuAPI)
  assert.equal(path.resolve(await api('config:get-moshu-home')), path.join(profile, 'config'))
  await page.evaluate(() => {
    localStorage.setItem('moshu-feature-tour-v1', 'seen')
    localStorage.setItem('moshu-locale', 'zh-CN')
  })
  await page.reload()
}

async function poll(read, predicate, timeout = 6_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const actual = await read()
    if (predicate(actual)) return actual
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error('Expected condition did not arrive')
}

async function openBookMore(shelf, name) {
  const row = shelf.getByRole('button', { name, exact: true })
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click()
  const more = shelf.locator('.booknav-more-tools').last()
  await more.waitFor({ state: 'visible' })
  if ((await more.getAttribute('open')) === null) await more.locator('summary').click()
  return more
}

async function checkReadingAndWriting() {
  const growth = await api('author-core:growth-state')
  await api('author-core:growth-settings', { ...growth.profile, mailEnabled: true })
  const fixture = path.join(profile, 'reading-fixture.txt')
  fs.writeFileSync(fixture, `第一章 破饼\n${firstReadingQuote}\n\n第二章 接班\n${laterReadingQuote}\n`)
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, fixture)
  await page.getByRole('button', { name: '人格作者', exact: true }).click()
  await page.locator('.author-hub-nav').getByRole('button', { name: '学习', exact: true }).click()
  await page.locator('.author-learning-hub').getByRole('tab', { name: 'TXT 书架', exact: true }).click()
  const readingPanel = page.getByRole('region', { name: '书架', exact: true })
  await readingPanel.getByRole('button', { name: '添加 TXT', exact: true }).click()
  await readingPanel.getByText('从首章顺读全书', { exact: true }).waitFor()
  await readingPanel.locator('.author-reading-enrollment summary').click()
  await readingPanel.getByLabel('结束章').selectOption('2')
  const scheduledReading = readingPanel.getByRole('checkbox', { name: '允许自动续读', exact: true })
  assert.equal(await scheduledReading.isChecked(), true)
  await scheduledReading.uncheck()
  await readingPanel.getByRole('button', { name: '加入书架', exact: true }).click()
  await readingPanel.getByRole('button', { name: '读下一段', exact: true }).click()
  await readingPanel.getByText(readingFixtureNote, { exact: true }).waitFor()
  const firstRead = requests.at(-1).messages.at(-1).content
  assert(firstRead.includes(firstReadingQuote))
  assert(!firstRead.includes(laterReadingQuote))
  assert(!firstRead.includes('第二章 接班'))
  await readingPanel.getByRole('button', { name: '读下一段', exact: true }).click()
  await readingPanel.getByText(readingFixtureResolution, { exact: false }).first().waitFor()
  const [source] = await api('author-core:reading-list')
  assert.equal(source.state, 'completed')
  assert.equal(source.usage, 'private')
  const [note] = await api('author-core:reading-notes', source.id)
  assert.equal(note.ordinal, 1)
  assert.equal(note.resolvedAt.ordinal, 2)
  assert.equal(note.revision, 2)
  await page.locator('.author-hub-nav').getByRole('button', { name: '学习', exact: true }).click()
  await page.locator('.author-learning-hub').getByRole('tab', { name: 'TXT 书架', exact: true }).click()
  const letter = (await api('author-core:growth-state')).inbox.find(item => item.experienceEvidence?.[0]?.noteId === note.id)
  assert.equal(letter?.experienceEvidence[0].sourceId, source.id)
  await readingPanel.getByRole('button', { name: '补充反馈', exact: true }).click()
  await readingPanel.getByRole('textbox', { name: /说说你同意什么/ }).fill('认可用行动揭晓，适合接班场景。')
  await readingPanel.getByRole('button', { name: '保存反馈', exact: true }).click()
  await readingPanel.getByText('认可用行动揭晓，适合接班场景。', { exact: true }).waitFor()
  const [reviewed] = await api('author-core:reading-notes', source.id)
  assert.equal(reviewed.revision, 3)
  const privateSnapshot = await api('author-core:snapshot-publish')
  assert(privateSnapshot.capabilities.includes('plan.scene.experience'))
  await readingPanel.getByLabel('阅历用途').selectOption('writing')
  await readingPanel.getByRole('button', { name: '保存用途', exact: true }).click()
  await poll(() => api('author-core:reading-list'), books => books[0]?.usage === 'writing')
  await api('author-core:reading-feedback', {
    id: reviewed.id, expectedRevision: reviewed.revision, requestId: 'reading-explicit-preference',
    text: reviewed.feedback, proposePreference: true,
  })
  const proposed = (await api('author-core:memory-query', { scope: 'author', includeInactive: true }))
    .find(item => item.source === '用户阅历反馈')
  assert.equal(proposed?.status, 'candidate')
  const published = await api('author-core:snapshot-publish')
  assert.notEqual(published.snapshotId, privateSnapshot.snapshotId)

  const book = await api('project:create', { name: '阅历迁移测试书', path: profile, genre: '现实', targetAudience: '' })
  assert.equal(book.success, true)
  const projectPath = book.projectPath
  const bind = snapshot => api('db:project-core-update', { authorCore: { mode: 'persona', runtime: 'internal', snapshot } })
  const outline = {
    chapterNumber: 1, title: '第一次交接', role: '铺垫', purpose: '交接',
    keyEvents: '新人完成第一次交接。', characters: [], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
  }
  await api('db:blueprint-upsert', outline, projectPath)
  const scenes = [{ id: 'handoff', goal: '新人通过交接完成伏笔回收。', endingBoundary: '收音机的位置仍然未知。' }]
  const plan = (requestId, snapshot, recall) => api('author-core:experience-plan', projectPath, requestId, {
    chapterNumber: 1, snapshotId: snapshot.snapshotId, scenes, recall,
  })
  await bind(privateSnapshot)
  assert.deepEqual((await plan('reading-private-plan', privateSnapshot, true)).presented, [])
  await bind(published)
  const disabled = await plan('reading-no-recall', published, false)
  assert.equal(disabled.status, 'disabled')
  assert.deepEqual(disabled.presented, [])
  const prepared = await plan('reading-plan', published, true)
  assert.equal(prepared.status, 'ready')
  assert.deepEqual(prepared.presented, [{ id: reviewed.id, revision: reviewed.revision + 1 }])
  assert.deepEqual(prepared.choices[0].experienceIds, [reviewed.id])
  const prose = await api('author-core:write-internal', projectPath, 'reading-prose', {
    protocolVersion: 1, snapshotId: published.snapshotId, system: '写交接', prompt: '收音机的位置保持未知。',
    experience: { runId: prepared.runId, sceneIds: ['handoff'], stage: 'prose' },
  })
  const prosePrompt = requests.at(-1).messages.at(-1).content
  assert(prosePrompt.includes(writingFixtureChoice))
  assert(!prosePrompt.includes(firstReadingQuote))
  assert(!prosePrompt.includes(laterReadingQuote))
  const pendingDraft = {
    chapterNumber: 1, version: 1, source: 'write', content: prose.text, wordCount: prose.text.length,
    writer: { mode: 'persona', snapshotId: published.snapshotId, authorName: published.authorName, model: published.model },
    experienceRunId: prepared.runId,
  }
  const saved = await api('db:draft-create', pendingDraft, projectPath)
  assert.equal(saved.success, true, saved.error)
  const receipt = (await api('db:draft-get-full', saved.id, projectPath)).writer.experienceRun
  assert.equal(receipt.runId, prepared.runId)
  assert.deepEqual(receipt.adopted, prepared.presented)
  assert.deepEqual(receipt.prose, [{
    stage: 'prose', sceneIds: ['handoff'], viaChoice: [reviewed.id], materials: [], referenceIds: [], guidance: [],
  }])
  assert.deepEqual(await api('db:draft-create', pendingDraft, projectPath), saved)
  assert.equal((await api('db:blueprint-get', 1, projectPath)).keyEvents, outline.keyEvents)

  await checkNormalWritingTrace(published, reviewed)
}

async function checkNormalWritingTrace(snapshot, reviewed) {
  const bookName = '三类资料投送测试书'
  const book = await api('project:create', { name: bookName, path: profile, genre: '现实', targetAudience: '' })
  assert.equal(book.success, true)
  const projectPath = book.projectPath
  await api('db:project-core-update', { authorCore: { mode: 'persona', runtime: 'internal', snapshot } })
  const asset = await api('db:asset-upsert', {
    entityType: 'item', name: traceAssetTitle, summary: '', description: '以章纲给出的可见描述为准。', status: 'active', firstChapter: 1,
  })
  const secret = await api('db:asset-upsert', {
    entityType: 'secret', name: '投送测试隐情', summary: traceHiddenFact, description: traceHiddenFact, status: 'active', firstChapter: 1,
  })
  assert(asset.success && secret.success)
  const character = await api('db:character-upsert', {
    name: '许青', role: 'protagonist', gender: '', age: '', appearance: '', personality: '',
    background: '', abilities: '', motivation: '', relationships: '', arc: '', notes: '', speechStyle: '',
  })
  assert.equal(character.success, true)
  const reference = await api('author-core:reference-create', {
    kind: 'fiction', title: '投送验证外部参考', abstract: traceReferenceExcerpt, source: '合成技术笔记',
    coverage: '独立验证摘录', locator: '夹具 01', certainty: 'fictional',
  })
  const outline = {
    chapterNumber: 1, title: '交接时的空栏', role: '铺垫', purpose: '交接时完成伏笔回收',
    keyEvents: '许青独立完成交接，自己查出交接表上未签的格子。', characters: ['许青'],
    suspenseHook: '钥匙位置仍然未知。', userGuidance: '限许青已知视角。', notes: '', notesUpdatedAt: '', wordsTarget: 120,
    assetRefs: [
      { type: 'item', id: String(asset.id), expect: 'use', excerpt: traceAssetExcerpt },
      { type: 'secret', id: String(secret.id), expect: 'mention', excerpt: traceVisibleClue },
    ],
  }
  assert.equal((await api('db:blueprint-upsert', outline, projectPath)).success, true)
  await page.reload()
  const shelf = page.locator('.booknav-books')
  await openBookMore(shelf, bookName)
  await shelf.getByRole('button', { name: '章节蓝图', exact: true }).click()
  await page.getByRole('button', { name: '写作第1章', exact: true }).click()
  const writer = page.getByLabel('本次写手', { exact: true })
  await writer.selectOption('persona')
  const referencePicker = page.getByRole('dialog').locator('select')
    .filter({ has: page.getByRole('option', { name: reference.title, exact: true }) })
  await referencePicker.selectOption(reference.id)
  const firstCall = requests.length
  await page.getByRole('button', { name: '开始创作', exact: true }).click()
  const drafts = await poll(() => api('db:draft-list', 1), items => items.length === 1, 20_000)
  const draft = await api('db:draft-get-full', drafts[0].id, projectPath)
  const submitted = requests.slice(firstCall).filter(call => call.messages[0].content.includes('【作者表达指导】'))
  assert.equal(submitted.length, 1, 'Expected one normal prose request for a short chapter')
  const outbound = submitted[0].messages.at(-1).content
  const actualPlanning = requests.slice(firstCall).find(call => call.messages[0].content.startsWith('你是小说作者。仅根据本场目标'))
  assert(actualPlanning, 'Expected a planning call from the normal writing entry')
  assert(JSON.parse(actualPlanning.messages.at(-1).content).some(scene => scene.experiences.some(note => note.id === reviewed.id)))
  for (const evidence of [traceAssetTitle, traceAssetExcerpt, traceVisibleClue, traceReferenceExcerpt, writingFixtureChoice]) {
    assert(outbound.includes(evidence), 'Omitted from real provider payload: ' + evidence)
  }
  assert(!outbound.includes(traceHiddenFact))
  assert(!actualPlanning.messages.at(-1).content.includes(traceHiddenFact))
  assert(!outbound.includes(firstReadingQuote))
  assert(!outbound.includes(laterReadingQuote))
  assert(draft.content.includes('指腹停在空白处'))
  assert(draft.content.includes('让她继续指认下一项'))
  assert(!draft.content.includes(traceHiddenFact))
  const receipt = draft.writer.experienceRun
  assert.deepEqual(receipt.adopted, [{ id: reviewed.id, revision: reviewed.revision + 1 }])
  const delivery = receipt.prose.find(call => call.stage === 'prose')
  assert.deepEqual(delivery.viaChoice, [reviewed.id])
  assert.deepEqual(delivery.referenceIds, [reference.id])
  assert(delivery.materials.some(item => item.type === 'item' && item.id === String(asset.id) && item.label === traceAssetTitle))
  assert(!JSON.stringify(receipt).includes(traceHiddenFact))
  assert(!JSON.stringify(receipt).includes(traceAssetExcerpt))
}

async function checkAutonomousReading() {
  const fixture = path.join(profile, 'autonomous-reading-fixture.txt')
  fs.writeFileSync(fixture, `第一章 门檐\n${scheduledFirstQuote}\n\n第二章 敲窗\n${scheduledLaterQuote}\n`)
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, fixture)
  const { revision, ...runtime } = (await api('author-core:runtime-get')).settings
  await api('author-core:runtime-update', { expectedRevision: revision,
    settings: { ...runtime, webAccess: 'off', timeZone: 'UTC', windowStart: '00:00', windowEnd: '23:59' },
  })
  const preview = await api('author-core:reading-pick')
  const sourceId = await api('author-core:reading-enroll', {
    token: preview.token, startOrdinal: preview.chapters[0].startOrdinal, endOrdinal: preview.chapters[1].endOrdinal, usage: 'private',
  })
  const book = async () => (await api('author-core:reading-list')).find(entry => entry.id === sourceId)
  const initial = await book()
  assert.equal(initial.nextOrdinal, 1)
  assert.equal(Boolean(initial.scheduled), false)
  await api('author-core:reading-schedule', { sourceId, expectedRevision: initial.revision, scheduled: true })
  assert.equal((await book()).scheduled, true)
  const readRequests = () => requests.filter(call => call.messages[0].content.startsWith('你在顺读一本小说') &&
    [scheduledFirstQuote, scheduledLaterQuote].some(quote => JSON.parse(call.messages.at(-1).content).text.includes(quote)))
  assert.deepEqual(readRequests(), [])

  // Move only the isolated main-process clock. The regular scheduler timer and
  // model transport still run, and a minute boundary is guaranteed on each boot.
  const scheduledAt = Date.UTC(new Date().getUTCFullYear() + 1, 4, 17, 12, 0)
  const clock = timestamp => app.evaluate((_electron, now) => { Date.now = () => now }, timestamp)
  await clock(scheduledAt)
  const awakened = await poll(book, value => value.nextOrdinal === 2 && value.lastScheduledRun?.status === 'completed', 24_000)
  assert.equal(awakened.lastScheduledRun.day, new Date(scheduledAt).toISOString().slice(0, 10))
  assert.equal(awakened.lastScheduledRun.ordinal, 1)
  assert.equal((await api('author-core:reading-notes', sourceId))[0].notice, scheduledNote)
  assert.equal(readRequests().length, 1)
  assert(!readRequests()[0].messages.at(-1).content.includes(scheduledLaterQuote))
  await app.close()
  app = undefined
  await boot()
  assert.equal((await api('author-core:runtime-get')).settings.webAccess, 'off')
  await clock(scheduledAt + 60_000)
  // Observe more than one real scheduler interval with the fresh main process.
  await new Promise(resolve => setTimeout(resolve, 17_000))
  assert.equal((await book()).nextOrdinal, 2)
  assert.deepEqual((await book()).lastScheduledRun, awakened.lastScheduledRun)
  assert.equal(readRequests().length, 1)
}

async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  await boot()
  const writing = page.getByRole('button', { name: '写作核心', exact: true })
  const persona = page.getByRole('button', { name: '人格作者', exact: true })
  await writing.click()
  await page.getByRole('heading', { name: '标准模式', exact: true }).waitFor()
  await persona.click()
  await page.locator('.writing-core-workspace > .workbench-toolbar h1').filter({ hasText: '人格作者' }).waitFor()
  assert.equal((await api('author-core:status')).modelId, null)
  await page.locator('.author-hub-nav').getByRole('button', { name: '权限与控制', exact: true }).click()
  assert.equal(await page.locator('.author-studio-chat-shell').count(), 0)
  await page.getByRole('button', { name: '连接与账号', exact: true }).click()
  const runtimePanel = page.locator('.author-runtime')
  await runtimePanel.locator('label').filter({ has: page.getByText('联网权限', { exact: true }) })
    .locator('option[value="link_only"]').waitFor({ state: 'attached' })
  await runtimePanel.getByRole('button', { name: '连接器', exact: true }).click()
  await runtimePanel.getByText('B 站账号', { exact: true }).waitFor()
  await page.locator('.author-hub-nav').getByRole('button', { name: '学习', exact: true }).click()
  await page.locator('.author-learning-hub').getByRole('tab', { name: '上网学习', exact: true }).click()
  await page.getByRole('region', { name: '上网学习', exact: true }).getByRole('heading', { name: '研究任务', exact: true }).waitFor()
  assert.equal((await api('llm:save-model', {
    id: modelId, name: '测试 DeepSeek', modelName: 'fixture-deepseek', purposes: ['generation'],
    provider: 'custom', protocol: 'openai', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: 'qa-only-fake-key', maxTokens: 1024, temperature: 0.5,
  })).success, true)
  await page.reload()
  await writing.click()
  await persona.click()
  await page.locator('.author-studio').getByRole('button', { name: '配置模型', exact: true }).first().click()
  await page.locator('#author-model').selectOption(modelId)
  await poll(() => api('author-core:status'), value => value.modelId === modelId)
  assert.equal(await api('llm:get-default-model'), null)
  await page.mouse.click(8, 8)

  await page.locator('.author-hub-nav').getByRole('button', { name: '人格主页', exact: true }).click()
  await page.locator('.author-studio-subnav').getByRole('button', { name: '对话', exact: true }).click()
  const composer = page.getByRole('textbox', { name: '发给人格作者' })
  await composer.fill('请帮我试写一段。')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await page.getByText('完成作者工作台验收。', { exact: true }).first().waitFor()
  const authorId = (await api('author-core:status')).authorId
  let jobs = await api('author-core:job-list', authorId)
  const first = jobs[0]
  assert.equal(first.status, 'completed')
  assert.equal(requests.length, 1)

  const next = { requestId: 'second', authorId, conversationId: first.conversationId, intent: 'chat', input: '继续回答' }
  const job = await api('author-core:job-start', next)
  assert.equal((await api('author-core:job-start', next)).id, job.id)
  await assert.rejects(() => api('author-core:job-start', { ...next, input: '内容已改动' }), /AUTHOR_JOB_REQUEST_CONFLICT/)
  await poll(() => api('author-core:job-list', authorId), value => value[0].status === 'completed')
  assert.equal(requests.length, 2)
  assert(requests[1].messages.some(message => message.content === first.input))

  const stopping = await api('author-core:job-start', { ...next, requestId: 'stop', input: '等待停止测试' })
  await poll(() => requests.length, length => length === 3)
  await api('author-core:job-stop', stopping.id)
  await poll(() => api('author-core:job-list', authorId), value => value[0].status === 'cancelled')
  assert(!(await api('author-core:job-events', stopping.id, 0)).some(event => event.type === 'assistant'))

  await api('author-core:reference-create', {
    kind: 'fiction', title: '钥匙交接', abstract: '故意延迟交接，等待一个可信的迹象。',
    source: '合成练习笔记', coverage: '一则练习', locator: '练习 01', certainty: 'fictional',
  })
  const reference = await api('author-core:job-start', { ...next, requestId: 'reference', intent: 'reference', input: '钥匙交接' })
  await poll(() => api('author-core:job-list', authorId), value => value[0].status === 'completed')
  assert((await api('author-core:job-events', reference.id, 0)).some(event => event.type === 'tool' && event.data.includes('练习 01')))
  assert(requests.at(-1).messages.at(-1).content.includes('故意延迟交接'))

  const lesson = { ...next, requestId: 'lesson', intent: 'lesson', input: '课堂练习', lessonId: 'natural-word-choice' }
  await assert.rejects(() => api('author-core:job-start', { ...lesson, lessonStage: 'transfer-1' }), /AUTHOR_LESSON_STAGE_LOCKED/)
  const lessonJob = await api('author-core:job-start', { ...lesson, lessonStage: 'learn' })
  await poll(() => api('author-core:job-list', authorId), value => value[0].status === 'completed')
  assert(requests.at(-1).messages.at(-1).content.includes('【评分项】'))
  const attempt = await api('author-core:lesson-feedback-attempt', lessonJob.id)
  assert.equal(attempt.answer, '完成作者工作台验收。')
  const feedback = await api('author-core:lesson-feedback-submit', {
    requestId: 'qa-feedback', attemptId: lessonJob.id, responseHash: attempt.responseHash,
    feedback: '交接的时候应该直接说结果。', selection: { start: 0, end: 4 },
  })
  assert(feedback.candidateId)
  const feedbackMemory = (await api('author-core:memory-query', { scope: 'author', query: '写作课程反馈' }))[0]
  assert.equal(feedbackMemory.id, feedback.candidateId)
  assert.equal(feedbackMemory.style.examplePairs.length, 1)
  const growth = await api('author-core:growth-state')
  assert.equal(growth.progress.feedbackCount, 1)
  await api('author-core:growth-settings', { ...growth.profile, interests: ['渡口对白'] })
  await assert.rejects(() => api('author-core:growth-settings', growth.profile), /AUTHOR_GROWTH_REVISION_CONFLICT/)
  await page.locator('.author-hub-nav').getByRole('button', { name: '权限与控制', exact: true }).click()
  await page.getByRole('button', { name: '日记与主动分享', exact: true }).click()
  const interests = page.getByRole('textbox', { name: /初始兴趣/ })
  await interests.fill('渡口对白\n临场决策')
  const [growthBounds, diaryBounds] = await Promise.all([
    page.locator('.author-permissions-content > .author-control-scroll').boundingBox(),
    page.locator('.author-permissions-content > .author-control-card').boundingBox(),
  ])
  assert.ok(growthBounds && diaryBounds && growthBounds.y + growthBounds.height <= diaryBounds.y)
  await page.getByRole('button', { name: '保存成长设置', exact: true }).click()
  await poll(() => api('author-core:growth-state'), state => state.profile.interests.includes('临场决策'))
  await page.locator('.author-hub-nav').getByRole('button', { name: '学习', exact: true }).click()
  await page.locator('.author-learning-hub').getByRole('tab', { name: '学习活动', exact: true }).click()
  const studyActivity = page.getByRole('region', { name: '学习活动', exact: true })
  await studyActivity.getByRole('button', { name: '研究回执', exact: true }).waitFor()
  await studyActivity.getByRole('button', { name: '联网记录', exact: true }).click()
  await studyActivity.getByRole('button', { name: '导出脱敏记录', exact: true }).waitFor()

  const memoryQuery = { scope: 'author', query: '航票措辞', includeInactive: true }
  await api('author-core:memory-propose', {
    title: '航票措辞', text: '票口对话优先用明白的日常称谓。', kind: 'technique',
    source: '合成点评', useWhen: '人物做简单交接', counterexample: '核对票据条目',
  })
  const [candidate] = await api('author-core:memory-query', memoryQuery)
  assert.equal(candidate.status, 'candidate')
  await api('author-core:memory-mutate', { scope: 'author', id: candidate.id, expectedRevision: candidate.revision, action: 'accept' })
  const [activeMemory] = await api('author-core:memory-query', memoryQuery)
  assert.equal(activeMemory.status, 'active')
  const snapshot = await api('author-core:snapshot-publish')
  assert.match(snapshot.snapshotId, /^[a-f0-9]{64}$/)
  const book = await api('project:create', { name: '渡口测试书', path: profile, genre: '现实', targetAudience: '' })
  assert.equal(book.success, true)
  const inspectorCore = await api('db:project-core-get', book.projectPath)
  await api('db:inspector-book-text-save', { projectPath: book.projectPath, field: 'worldSetting', expected: inspectorCore.worldSetting, text: '渡口每天清晨开门。' })
  assert.equal((await api('db:project-core-get', book.projectPath)).worldSetting, '渡口每天清晨开门。')
  await assert.rejects(() => api('db:inspector-book-text-save', { projectPath: book.projectPath, field: 'worldSetting', expected: inspectorCore.worldSetting, text: '旧稿覆盖' }), /BOOK_TEXT_REVISION_CONFLICT/)
  const draftRequest = { protocolVersion: 1, snapshotId: snapshot.snapshotId, system: 'QA_BOOK_RULE', prompt: '第一章只写售票。' }
  await assert.rejects(() => api('author-core:write-internal', book.projectPath, 'unbound', draftRequest), /AUTHOR_BOOK_SNAPSHOT_MISMATCH/)
  await api('db:project-core-update', { authorCore: { mode: 'persona', runtime: 'internal', snapshot } })
  const result = await api('author-core:write-internal', book.projectPath, 'pinned', draftRequest)
  assert.equal(result.snapshotId, snapshot.snapshotId)
  assert.equal(result.text, '完成作者工作台验收。')
  assert(requests.at(-1).messages[0].content.startsWith('QA_BOOK_RULE'))
  assert(requests.at(-1).messages[0].content.includes('人物做简单交接'))
  assert(!JSON.stringify(await api('author-core:job-list', authorId)).includes('QA_BOOK_RULE'))
  await api('author-core:memory-mutate', {
    scope: 'author', id: activeMemory.id, expectedRevision: activeMemory.revision, action: 'disable', reason: '验收停用',
  })
  assert.deepEqual(await api('author-core:memory-query', { scope: 'author', query: '航票措辞' }), [])
  await assert.rejects(() => api('author-core:write-internal', book.projectPath, 'disabled-memory', draftRequest), /AUTHOR_SNAPSHOT_MEMORY_CHANGED/)
  await api('author-core:memory-propose', {
    title: '新候选记忆', text: '确认新的作者级表达约定。', kind: 'technique', source: '桌面验收',
  })
  const [newCandidate] = await api('author-core:memory-query', { ...memoryQuery, query: '新的作者级表达约定' })
  assert.equal(newCandidate.status, 'candidate')
  await api('author-core:memory-mutate', {
    scope: 'author', id: newCandidate.id, expectedRevision: newCandidate.revision, action: 'accept',
  })
  const activeReplacementMemory = (await api('author-core:memory-query', { ...memoryQuery, query: '新的作者级表达约定' }))[0]
  assert.equal(activeReplacementMemory.status, 'active')
  const history = await api('author-core:memory-history', { id: newCandidate.id })
  assert.deepEqual(history.items.map(item => item.action), ['approve', 'propose'])
  const currentSnapshot = await api('author-core:snapshot-publish')
  await api('db:project-core-update', { authorCore: { mode: 'persona', runtime: 'internal', snapshot: currentSnapshot } })
  const currentRequest = { ...draftRequest, snapshotId: currentSnapshot.snapshotId }
  const currentResult = await api('author-core:write-internal', book.projectPath, 'replacement-memory', currentRequest)
  assert.equal(currentResult.snapshotId, currentSnapshot.snapshotId)
  await api('author-core:memory-mutate', {
    scope: 'author', id: activeReplacementMemory.id, expectedRevision: activeReplacementMemory.revision, action: 'delete', reason: '验收删除',
  })
  assert.deepEqual(await api('author-core:memory-query', { scope: 'author', query: '新的作者级表达约定' }), [])
  assert((await api('author-core:memory-history', { id: newCandidate.id })).items.every(item => item.snapshot === null))
  await assert.rejects(() => api('author-core:write-internal', book.projectPath, 'revoked', currentRequest), /AUTHOR_SNAPSHOT_MEMORY_CHANGED/)
  const replacement = await api('author-core:snapshot-publish')
  assert.notEqual(replacement.snapshotId, currentSnapshot.snapshotId)

  const runtime = await api('author-core:runtime-get')
  assert.equal(runtime.settings.webAccess, 'link_only')
  await assert.rejects(() => api('author-core:bilibili-subtitles-import', { referenceToken: 'missing-token', cueIndexes: [0] }),
    /AUTHOR_BILIBILI_SUBTITLE_TRIAL_EXPIRED/)
  const { revision, ...runtimeSettings } = runtime.settings
  await api('author-core:runtime-update', { expectedRevision: revision, settings: { ...runtimeSettings, webAccess: 'off' } })
  await assert.rejects(() => api('author-core:runtime-update', { expectedRevision: revision, settings: runtimeSettings }), /REVISION_CONFLICT/)
  await assert.rejects(() => api('author-core:research-start', { topic: '公开时刻表' }), /NETWORK_NOT_ALLOWED/)
  assert.equal((await api('author-core:account-begin')).errorCode, 'bili_access_disabled')
  await assert.rejects(() => api('author-core:bilibili-subtitles', { bvid: 'BV1xx411c7mD', part: 1 }, false), /NETWORK_NOT_ALLOWED/)
  await assert.rejects(() => api('author-core:envoy-read', 'https://example.com'), /NETWORK_NOT_ALLOWED/)
  const samplePath = path.join(profile, 'style-fixture.txt')
  const sampleText = Array.from({ length: 600 }, (_, index) => `${index} 她先摸到那把雨伞，再开门确认走廊里有没有人。`).join('\n')
  fs.writeFileSync(samplePath, sampleText)
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, samplePath)
  const sample = await api('author-core:style-import-preview', { kind: 'txt' })
  const [included, excluded] = sample.source.excerpts
  assert(excluded)
  await assert.rejects(() => api('author-core:style-import-commit', { previewId: sample.id, selectedExcerptStarts: [-1], trial: true }), /AUTHOR_STYLE_INVALID_SELECTION/)
  const [trialCard] = await api('author-core:style-import-commit', { previewId: sample.id, selectedExcerptStarts: [included.start], trial: true })
  assert.equal(trialCard.status, 'candidate')
  assert.deepEqual(JSON.parse(requests.at(-1).messages.at(-1).content), { kind: 'txt', samples: [{ sampleId: 's1', text: included.text }] })
  assert.equal(trialCard.style.verification, 'single')
  assert.equal(trialCard.style.evidence.length, 1)
  assert.match(trialCard.style.evidence[0].locator, /^L\d+-\d+ \[\d+,\d+\)/)
  assert.equal(trialCard.style.examplePairs[0].why, '动作改变了可感知的状态。')
  assert.deepEqual(await api('author-core:memory-query', { ...memoryQuery, query: trialCard.title }), [])
  assert(fs.existsSync(path.join(profile, 'config', 'author-style-trial.sqlite')))
  assert.deepEqual((await api('author-core:style-trial-list')).map(entry => entry.id), [trialCard.id])
  await assert.rejects(() => api('author-core:style-trial-review', {
    id: trialCard.id, expectedRevision: trialCard.revision + 1, decision: 'approve',
  }), /AUTHOR_STYLE_TRIAL_REVISION_CONFLICT/)
  const trialApproval = await api('author-core:style-trial-review', {
    id: trialCard.id, expectedRevision: trialCard.revision, decision: 'approve',
  })
  assert.equal(trialApproval.formal.status, 'active')
  assert.equal(trialApproval.formal.source, trialCard.source)
  assert.equal(trialApproval.formal.sourceRef, trialCard.sourceRef)
  assert.equal(trialApproval.formal.text, trialCard.text)
  assert.deepEqual(trialApproval.formal.style, trialCard.style)
  assert.equal((await api('author-core:style-trial-review', {
    id: trialCard.id, expectedRevision: trialCard.revision, decision: 'approve',
  })).repeated, true)
  await assert.rejects(() => api('author-core:style-trial-review', {
    id: trialCard.id, expectedRevision: trialCard.revision + 1, decision: 'approve',
  }), /AUTHOR_STYLE_TRIAL_REVISION_CONFLICT/)
  assert.deepEqual(await api('author-core:style-trial-list'), [])
  await api('db:project-core-update', { writingStyle: '关键动作之后交代结果。' })
  const style = await api('author-core:style-import-preview', { kind: 'book', projectPath: book.projectPath })
  assert.match(style.source.fields[0].text, /关键动作/)
  const [styleMemory] = await api('author-core:style-import-commit', style.id)
  assert.equal(styleMemory.status, 'candidate')
  assert.equal((await api('author-core:memory-query', { scope: 'author', projectPath: book.projectPath })).length, 1)
  assert.deepEqual(await api('author-core:memory-query', { ...memoryQuery, query: styleMemory.source }), [])
  await api('author-core:memory-mutate', {
    scope: 'author', projectPath: book.projectPath, id: styleMemory.id, expectedRevision: styleMemory.revision, action: 'accept',
  })
  const bookTrialPreview = await api('author-core:style-import-preview', { kind: 'book', projectPath: book.projectPath })
  const [bookTrialCard] = await api('author-core:style-import-commit', { previewId: bookTrialPreview.id, trial: true })
  const requestsBeforeUiApproval = requests.length
  await page.reload()
  const trialBookRow = page.locator('.booknav-project-row').filter({ hasText: '渡口测试书' })
  if ((await trialBookRow.getAttribute('aria-current')) !== 'location') await trialBookRow.click()
  await page.locator('.booknav-project-row[aria-current="location"]').filter({ hasText: '渡口测试书' }).waitFor()
  await persona.click()
  await page.locator('.author-hub-nav').getByRole('button', { name: '学习', exact: true }).click()
  await page.locator('.author-learning-hub').getByRole('tab', { name: '记忆与修订', exact: true }).click()
  const memoryNav = page.locator('.author-runtime-nav')
  await memoryNav.getByRole('button', { name: '作者记忆', exact: true }).click()
  await memoryNav.getByRole('button', { name: '写作参考', exact: true }).waitFor()
  await memoryNav.getByRole('button', { name: '成长观察', exact: true }).waitFor()
  assert.equal(await page.locator('.author-studio').getByRole('button', { name: '打开作者对话', exact: true }).count(), 0)
  await page.locator('.author-studio-memory-page > .author-page-heading select').selectOption({ label: '渡口测试书' })
  await page.locator('.author-hub-nav').getByRole('button', { name: '人格主页', exact: true }).click()
  await page.locator('.author-studio-subnav').getByRole('button', { name: '住所', exact: true }).click()
  const chatToggle = page.locator('.author-studio').getByRole('button', { name: '打开作者对话', exact: true })
  assert.equal(await chatToggle.getAttribute('aria-expanded'), 'false')
  await chatToggle.click()
  const chatSplitter = page.locator('.author-chat-splitter')
  const initialChatWidth = Number(await chatSplitter.getAttribute('aria-valuenow'))
  const splitterBox = await chatSplitter.boundingBox()
  assert(splitterBox)
  await page.mouse.move(splitterBox.x + splitterBox.width / 2, splitterBox.y + 20)
  await page.mouse.down()
  await page.mouse.move(splitterBox.x + splitterBox.width / 2 - 24, splitterBox.y + 20)
  await page.mouse.up()
  assert.equal(Number(await chatSplitter.getAttribute('aria-valuenow')), initialChatWidth + 24)
  await page.locator('.author-hub-nav').getByRole('button', { name: '学习', exact: true }).click()
  await page.locator('.author-learning-hub').getByRole('tab', { name: '写作练习', exact: true }).click()
  assert.equal(await page.locator('.author-studio').getByRole('button', { name: '打开作者对话', exact: true }).count(), 0)
  await page.locator('.author-learning-hub').getByRole('tab', { name: '记忆与修订', exact: true }).click()
  await page.locator('.author-runtime-nav').getByRole('button', { name: '作者记忆', exact: true }).click()
  const trialCandidate = page.locator('.author-memory-section[data-memory-status="candidate"] .author-memory-entry')
    .filter({ hasText: bookTrialCard.title }).last()
  await trialCandidate.waitFor()
  const trialSearch = page.getByRole('searchbox', { name: '搜索记忆' })
  await trialSearch.fill('无关的检索词')
  await trialCandidate.waitFor({ state: 'detached' })
  await trialSearch.fill('动作紧接人物想确认的事情')
  await trialCandidate.waitFor()
  await trialSearch.clear()
  await trialCandidate.locator('summary').click()
  await trialCandidate.getByText('原创对照示例', { exact: true }).waitFor()
  await trialCandidate.getByText('他抬起卷门，热气扑到脸上。', { exact: true }).waitFor()
  await trialCandidate.getByRole('button', { name: '采纳', exact: true }).click()
  await trialCandidate.waitFor({ state: 'detached' })
  assert.equal(requests.length, requestsBeforeUiApproval)
  const bookTrialApproval = (await api('author-core:memory-query', {
    scope: 'author', projectPath: book.projectPath, query: bookTrialCard.title,
  })).find(item => item.id === styleMemory.id)
  assert.equal(bookTrialApproval.status, 'active')
  assert.equal((await api('author-core:memory-query', { scope: 'author', query: bookTrialCard.title })).some(item => item.id === styleMemory.id), false)
  await api('db:project-core-update', { authorCore: { mode: 'persona', runtime: 'internal', snapshot: replacement } })
  const adopted = (await api('author-core:reference-list', { query: '钥匙' }))[0]
  assert(adopted)
  const styled = await api('author-core:write-internal', book.projectPath, 'styled-prose', {
    ...draftRequest, snapshotId: replacement.snapshotId, referenceIds: [adopted.id],
  })
  assert.deepEqual(styled.referenceIds, [adopted.id])
  assert.deepEqual(styled.bookMemoryVersions, [{ id: styleMemory.id, revision: styleMemory.revision + 1 }])
  assert.match(requests.at(-1).messages[0].content, /关键动作紧接一个可见结果/)
  assert(requests.at(-1).messages[1].content.includes(adopted.id))

  const memoryScopeSelect = page.locator('.author-studio-memory-page > .author-page-heading select')
  const memoryPanel = page.locator('.author-memory').filter({ has: page.getByRole('searchbox', { name: '搜索记忆' }) })
  const batchTitles = ['批审夹具甲', '批审夹具乙', '批审夹具另源']
  for (const [index, title] of batchTitles.entries()) {
    await api('author-core:memory-propose', { title, text: '供批量审批界面使用。', kind: 'technique', source: index === 2 ? '另一来源' : '批审夹具来源' })
  }
  await memoryScopeSelect.selectOption({ value: '' })
  await memoryPanel.getByRole('searchbox', { name: '搜索记忆' }).fill('批审夹具')
  await memoryPanel.getByRole('combobox', { name: '记忆来源' }).selectOption({ label: '批审夹具来源' })
  await memoryPanel.getByRole('button', { name: '勾选当前结果' }).click()
  await memoryPanel.getByRole('button', { name: '批量采纳' }).click()
  const approvalPreview = memoryPanel.locator('.author-memory-review-preview[aria-label]')
  assert.equal(await approvalPreview.locator('li').count(), 2)
  const beforeBatch = requests.length
  await approvalPreview.getByRole('button', { name: '确认采纳', exact: true }).click()
  const reviewReceipts = memoryPanel.locator('.author-memory-review-receipts')
  await reviewReceipts.getByText('已采纳', { exact: true }).first().waitFor()
  assert.equal(await reviewReceipts.getByText('已采纳', { exact: true }).count(), 2)
  assert.equal(requests.length, beforeBatch)
  const remainingCandidates = (await api('author-core:memory-query', { scope: 'author', query: '批审夹具' }))
    .filter(item => item.status === 'candidate')
  assert.deepEqual(remainingCandidates.map(item => item.title), ['批审夹具另源'])

  await memoryPanel.getByRole('combobox', { name: '记忆来源' }).selectOption({ label: '全部来源' })
  const edited = memoryPanel.locator('.author-memory-section[data-memory-status="candidate"] .author-memory-entry')
    .filter({ hasText: '批审夹具另源' })
  await edited.locator(':scope > summary').click()
  await edited.getByRole('button', { name: '修改后采纳', exact: true }).click()
  await edited.getByRole('textbox', { name: '标题' }).fill('批审夹具已修订')
  await edited.getByRole('button', { name: '修改后采纳', exact: true }).click()
  await approvalPreview.getByText('批审夹具已修订', { exact: false }).waitFor()
  await approvalPreview.getByRole('button', { name: '确认采纳', exact: true }).click()
  await edited.waitFor({ state: 'detached' })
  const [editedMemory] = await api('author-core:memory-query', { scope: 'author', query: '批审夹具已修订' })
  assert.equal(editedMemory.status, 'active')
  assert.equal(requests.length, beforeBatch)

  const backupPath = path.join(profile, 'author-backup.sqlite')
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file })
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
  }, backupPath)
  const backup = await api('author-core:backup-create')
  const rehearsal = await api('author-core:backup-preview')
  assert.equal(rehearsal.sourceSha256, backup.sha256)
  assert(rehearsal.replayedDeletions > 0)

  const secondBook = await api('project:create', { name: '钟楼测试书', path: profile, genre: '现实', targetAudience: '' })
  await assert.rejects(() => api('author-core:style-trial-review', {
    id: bookTrialCard.id, expectedRevision: bookTrialCard.revision, projectPath: secondBook.projectPath, decision: 'approve',
  }), /AUTHOR_STYLE_TRIAL_NOT_FOUND/)
  await assert.rejects(() => api('author-core:write-internal', book.projectPath, 'cross-book', draftRequest), /PROJECT_CHANGED/)
  assert.equal((await api('db:project-core-get')).authorCore?.mode ?? 'standard', 'standard')
  assert.deepEqual(await api('author-core:memory-query', { scope: 'author', projectPath: secondBook.projectPath }), [])
  assert.deepEqual((await api('author-core:memory-history', { projectPath: secondBook.projectPath, id: styleMemory.id })).items, [])
  await page.reload()
  const shelf = page.locator('.booknav-books')
  const tools = await openBookMore(shelf, '钟楼测试书')
  await tools.getByRole('button', { name: '本书设置', exact: true }).click()
  await page.locator('.workbench-inspector').getByText('钟楼测试书', { exact: false }).first().waitFor()
  assert.notEqual(secondBook.projectPath, book.projectPath)
  await writing.click()
  await page.locator('.writing-core-workspace > .workbench-toolbar h1').filter({ hasText: '标准模式' }).waitFor()
  await api('db:asset-upsert', {
    entityType: 'location', name: '检查器隔离地点', summary: '仅属于钟楼测试书的地点。',
    description: '用于确认切换书籍后右侧资料会重新加载。', status: 'active', firstChapter: 1,
  })
  await api('db:character-upsert', {
    name: '检查器隔离角色', role: 'supporting', gender: '', age: '', appearance: '', personality: '',
    background: '', abilities: '', motivation: '', relationships: '', arc: '', notes: '', speechStyle: '',
  })
  const more = await openBookMore(shelf, '钟楼测试书')
  const rightInspector = page.locator('.workbench-inspector')
  const libraryChecks = [
    ['资产库', '检查器隔离地点'],
    ['各章章纲', '暂无匹配资料'],
    ['角色', '检查器隔离角色'],
    ['知识库', '暂无知识库内容'],
    ['现状面板', '章前'],
    ['伏笔台账', '暂无匹配资料'],
    ['故事时间线', '暂无匹配资料'],
    ['本书设置', '钟楼测试书'],
    ['文件与工具', '钟楼测试书'],
  ]
  let composerDuringInspector
  for (const [label, expected] of libraryChecks) {
    console.log('Checking book inspector view:', label)
    const scope = ['资产库', '角色'].includes(label) ? shelf.locator('.booknav-book-links') : more
    await scope.getByRole('button', { name: label, exact: true }).click()
    await rightInspector.waitFor({ state: 'visible' })
    await rightInspector.getByText(expected, { exact: false }).first().waitFor()
    const composer = await page.locator('.workbench-composer').boundingBox()
    const writer = await page.locator('.workbench-writer').boundingBox()
    assert(composer && writer)
    assert.equal(composer.x, writer.x)
    assert.equal(composer.width, writer.width)
    if (!composerDuringInspector) composerDuringInspector = composer
    else assert.deepEqual(composer, composerDuringInspector)
  }
  const rightFileTab = rightInspector.locator('.inspector-reference-tab').filter({ hasText: '文件与工具' }).last()
  if (await rightFileTab.isVisible()) {
    await rightFileTab.locator('.inspector-reference-tab-move').click()
  } else {
    await page.locator('.workbench-main-view-tabs').getByRole('button', { name: '文件与工具', exact: true }).click()
    await page.locator('.workbench-main-reference .inspector-reference-tab').filter({ hasText: '文件与工具' }).last()
      .locator('.inspector-reference-tab-move').click()
  }
  assert.equal(await page.locator('.workbench-stage').getAttribute('data-reference-in-main'), 'true')
  assert.equal(await page.locator('.workbench-main-reference').isVisible(), true)
  assert.equal(await page.locator('.workbench-writer').isVisible(), false)
  assert.equal(await rightInspector.isVisible(), true)
  await page.locator('.workbench-main-reference').getByText('钟楼测试书', { exact: false }).first().waitFor()
  const mainReference = await page.locator('.workbench-main-reference').boundingBox()
  const mainComposer = await page.locator('.workbench-composer').boundingBox()
  assert(mainReference && mainComposer)
  assert.equal(mainComposer.x, mainReference.x)
  assert.equal(mainComposer.width, mainReference.width)
  assert((await rightInspector.locator('.inspector-reference-tab').count()) > 0)
  await page.locator('.workbench-main-view-tabs').getByRole('button', { name: '书稿', exact: true }).click()
  assert.equal(await page.locator('.workbench-writer').isVisible(), true)
  assert.equal(await rightInspector.isVisible(), true)
  await page.locator('.workbench-main-view-tabs').getByRole('button', { name: '文件与工具', exact: true }).click()
  await page.locator('.workbench-main-reference').getByText('钟楼测试书', { exact: false }).first().waitFor()
  await page.locator('.workbench-main-reference .inspector-reference-tab').filter({ hasText: '文件与工具' }).last()
    .locator('.inspector-reference-tab-move').click()
  assert.notEqual(await page.locator('.workbench-stage').getAttribute('data-reference-in-main'), 'true')
  await rightInspector.locator('.workbench-grab').click()
  const swappedInspector = await rightInspector.boundingBox()
  const swappedWriter = await page.locator('.workbench-writer').boundingBox()
  const swappedComposer = await page.locator('.workbench-composer').boundingBox()
  assert(swappedInspector && swappedWriter && swappedComposer && composerDuringInspector)
  assert.equal(swappedInspector.x, composerDuringInspector.x)
  assert.equal(swappedInspector.width, composerDuringInspector.width)
  assert.equal(swappedWriter.x, swappedInspector.x + swappedInspector.width + 1)
  assert.deepEqual(swappedComposer, composerDuringInspector)
  await rightInspector.locator('.workbench-grab').click()
  const chapters = shelf.locator('.booknav-book-contents')
  assert.equal(await chapters.locator('button').first().innerText(), '章节蓝图')
  await api('db:blueprint-upsert', {
    chapterNumber: 1, title: '第一声钟响', role: '铺垫', purpose: '听到钟声',
    keyEvents: '角色听到钟声后开门。', characters: [], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
  }, secondBook.projectPath)
  await chapters.getByRole('button', { name: '章节蓝图', exact: true }).click()
  const blueprintTab = rightInspector.locator('.inspector-reference-tab').filter({ hasText: '编排章纲' }).last()
  await blueprintTab.waitFor()
  const blueprintTitle = rightInspector.locator('#blueprint-title')
  await blueprintTitle.fill('跨栏保存回归')
  await blueprintTab.locator('.inspector-reference-tab-move').click()
  assert.equal(await page.locator('.workbench-stage').getAttribute('data-reference-in-main'), 'true')
  const mainBlueprintTab = page.locator('.workbench-main-reference .inspector-reference-tab').filter({ hasText: '编排章纲' }).last()
  await mainBlueprintTab.waitFor()
  await poll(() => api('db:blueprint-get-all', secondBook.projectPath), items => items[0]?.title === '跨栏保存回归')
  await mainBlueprintTab.locator('.inspector-reference-tab-move').click()
  assert.notEqual(await page.locator('.workbench-stage').getAttribute('data-reference-in-main'), 'true')
  assert.equal(await rightInspector.locator('#blueprint-title').inputValue(), '跨栏保存回归')
  const savedBlueprint = (await api('db:blueprint-get-all', secondBook.projectPath))[0]
  await api('db:blueprint-upsert', { ...savedBlueprint, title: '第一声钟响' }, secondBook.projectPath)
  const windowSize = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  const minimumWindowSize = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMinimumSize())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setMinimumSize(800, 600))
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(860, size[1]), windowSize)
  await page.waitForFunction(() => window.matchMedia('(max-width: 920px)').matches)
  await rightInspector.waitFor({ state: 'visible' })
  const narrowWriter = await page.locator('.workbench-writer').boundingBox()
  const narrowComposer = await page.locator('.workbench-composer').boundingBox()
  assert(narrowWriter && narrowComposer)
  assert.equal(narrowComposer.x, narrowWriter.x)
  assert.equal(narrowComposer.width, narrowWriter.width)
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), windowSize)
  await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setMinimumSize(...size), minimumWindowSize)
  await page.waitForFunction(() => !window.matchMedia('(max-width: 920px)').matches)
  await page.getByRole('button', { name: '写作第1章', exact: true }).click()
  const writer = page.getByLabel('本次写手', { exact: true })
  await writer.waitFor()
  assert.equal(await writer.inputValue(), 'standard')
  assert.equal(await writer.locator('option[value=persona]').getAttribute('disabled'), '')
  await page.keyboard.press('Escape')

  const fixtureChapters = Array.from({ length: 89 }, (_, offset) => ({
    ...savedBlueprint, chapterNumber: offset + 2, title: `章纲夹具 ${offset + 2}`,
  }))
  assert.equal((await api('db:blueprint-upsert-many', fixtureChapters, secondBook.projectPath)).success, true)
  const currentTools = await openBookMore(shelf, '钟楼测试书')
  await currentTools.getByRole('button', { name: '各章章纲', exact: true }).click()
  const indexTab = rightInspector.getByRole('tab', { name: '章节大纲', exact: true })
  const lateChapter = rightInspector.locator('.book-inspector-row').filter({ hasText: '章纲夹具 90' })
  await lateChapter.dblclick()
  const chapter90 = rightInspector.getByRole('tab', { name: '编排章纲 · 90', exact: true })
  const activeTitle = rightInspector.locator('.chapter-plan-title-input:visible')
  await activeTitle.fill('第九十章未存改动')
  await indexTab.click()
  const firstChapter = rightInspector.locator('.book-inspector-row').filter({ hasText: '第一声钟响' })
  await firstChapter.press('Enter')
  const chapter1 = rightInspector.getByRole('tab', { name: '编排章纲 · 1', exact: true })
  await chapter1.waitFor()
  await activeTitle.fill('第一章待审改动')
  assert.equal((await api('db:blueprint-upsert', { ...savedBlueprint, title: '第一章并发保存' }, secondBook.projectPath)).success, true)
  await rightInspector.getByRole('button', { name: '保存本章蓝图', exact: true }).click()
  await rightInspector.locator('.chapter-plan-notice--error:visible').waitFor()
  assert.equal(await activeTitle.inputValue(), '第一章待审改动')
  await chapter90.click()
  assert.equal(await activeTitle.inputValue(), '第九十章未存改动')
  await chapter90.locator('..').locator('.inspector-reference-tab-move').click()
  const movedChapter90 = page.locator('.workbench-main-reference').getByRole('tab', { name: '编排章纲 · 90', exact: true })
  await movedChapter90.waitFor()
  const afterChapterEdit = await api('db:blueprint-get-all', secondBook.projectPath)
  assert.equal(afterChapterEdit.find(item => item.chapterNumber === 90).title, '第九十章未存改动')
  assert.equal(afterChapterEdit[0].title, '第一章并发保存')
  await chapter1.locator('..').locator('.inspector-reference-tab-close').click()
  await page.getByRole('dialog').getByRole('button', { name: '仍然关闭', exact: true }).click()
  await chapter1.waitFor({ state: 'detached' })

  const selectedDraft = '灯亮了🌙。\r\n\r\n灯亮了🌙。'
  const selectionDraft = await api('db:draft-create', { chapterNumber: 90, version: 1, source: 'write', content: selectedDraft, wordCount: 12 }, secondBook.projectPath)
  assert.equal(selectionDraft.success, true)
  await api('llm:set-default-model', modelId)
  await page.reload()
  await openBookMore(shelf, '钟楼测试书')
  await shelf.locator('.booknav-chapter').filter({ hasText: '第九十章未存改动' }).locator('.booknav-chapter-label').click()
  const mainBookTab = page.locator('.workbench-main-view-tabs').getByRole('button', { name: '书稿', exact: true })
  if (await mainBookTab.isVisible()) await mainBookTab.click()
  const paragraphs = page.locator('.workbench-reader article p[data-start]')
  await paragraphs.last().evaluate(paragraph => {
    const range = document.createRange()
    range.selectNodeContents(paragraph)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await page.getByRole('button', { name: '将选段交给 AI', exact: true }).click()
  await page.getByRole('button', { name: '移除选段', exact: true }).waitFor()
  const composeSelection = page.locator('.workbench-composer textarea')
  await composeSelection.fill('改写第二处灯亮。')
  await composeSelection.press('Enter')
  await rightInspector.getByRole('button', { name: '采纳修稿', exact: true }).waitFor()
  assert.equal((await api('db:draft-get-full', selectionDraft.id, secondBook.projectPath)).content, selectedDraft)
  assert(requests.some(call => call.messages.at(-1).content.includes('改写第二处灯亮。')))
  await rightInspector.getByRole('button', { name: '采纳修稿', exact: true }).click()
  await poll(() => api('db:draft-get-full', selectionDraft.id, secondBook.projectPath), value => value.content === '灯亮了🌙。\r\n\r\n完成作者工作台验收。')

  await shelf.getByRole('button', { name: '渡口测试书', exact: true }).click()
  await page.locator('.booknav-project-row[aria-current=location]').filter({ hasText: '渡口测试书' }).waitFor()
  await openBookMore(shelf, '渡口测试书')
  await shelf.locator('.booknav-book-links').getByRole('button', { name: '资产库', exact: true }).click()
  await rightInspector.waitFor({ state: 'visible' })
  await assert.rejects(() => rightInspector.getByText('检查器隔离地点', { exact: true }).waitFor({ timeout: 250 }))

  await app.close()
  app = undefined
  await boot()
  jobs = await api('author-core:job-list', authorId)
  assert.equal(jobs.length, 5)
  assert.equal(jobs[0].lessonStage, 'learn')
  assert.equal(jobs[2].status, 'cancelled')
  assert.equal((await api('author-core:status')).modelId, modelId)
  assert.equal((await api('author-core:runtime-get')).settings.webAccess, 'off')
  assert.equal((await api('author-core:snapshot-get')).snapshotId, replacement.snapshotId)
  await checkReadingAndWriting()
  await checkAutonomousReading()
  assert.deepEqual(errors, [])
  console.log('Verified isolated author desktop, book inspector references, cross-book isolation, composer geometry, model binding, chat, idempotency, cancellation, source receipts, lessons, restart, sequential reading, offline autonomous reading with same-day dedup, and normal writing source delivery.')
}

main().catch(async error => {
  console.error(error)
  if (page) console.error((await page.locator('body').innerText().catch(() => '')).slice(0, 2000))
  process.exitCode = 1
}).finally(async () => {
  await app?.close().catch(() => {})
  server.closeAllConnections()
  server.close()
})
