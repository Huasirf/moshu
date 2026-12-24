// Usage: node tests/desktop/author-shelf-check.cjs [packaged executable]
const { _electron: electron } = require('playwright')
const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.resolve(__dirname, '../..')
const executablePath = process.argv[2] && path.resolve(process.argv[2])
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-shelf-qa-'))
const env = { ...process.env, MOSHU_ROOT: profile, USERPROFILE: profile, APPDATA: path.join(profile, 'roaming'), LOCALAPPDATA: path.join(profile, 'local') }
for (const key of ['ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL', 'BRAVE_SEARCH_API_KEY', 'BOCHA_SEARCH_API_KEY']) delete env[key]

const modelId = 'shelf-fixture-model'
const modelName = 'fixture-shelf-model'
const firstBody = '黎姐把有孔的一角压在账簿下，窗缝里响了一声。'
const secondBody = '窗缝响了一声。黎姐把账簿推远，露出那个孔。'
const server = http.createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const prompt = JSON.parse(Buffer.concat(chunks).toString()).messages.at(-1).content
  const text = prompt.includes('另写一个版本') ? secondBody : firstBody
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] }) + '\n\n')
  response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
})

async function waitFor(read, predicate) {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    const value = await read()
    if (predicate(value)) return value
    await new Promise(resolve => setTimeout(resolve, 80))
  }
  throw new Error('Result did not arrive')
}

async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const app = await electron.launch({
    executablePath, args: ['--user-data-dir=' + path.join(profile, 'browser'), ...(executablePath ? [] : [root])], env,
  })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const api = (channel, ...args) => page.evaluate(([name, params]) => window.moshuAPI.invoke(name, ...params), [channel, args])
    await page.waitForFunction(() => window.moshuAPI)
    assert.equal(path.resolve(await api('config:get-moshu-home')), path.join(profile, 'config'))
    await page.evaluate(() => {
      localStorage.setItem('moshu-feature-tour-v1', 'seen')
      localStorage.setItem('moshu-locale', 'zh-CN')
    })
    await page.reload()
    await page.getByRole('button', { name: '写作核心', exact: true }).click()
    const persona = page.getByRole('button', { name: '人格作者', exact: true })
    await persona.click()
    assert.equal((await api('llm:save-model', {
      id: modelId, name: '作品夹具', modelName, purposes: ['generation'], provider: 'custom', protocol: 'openai',
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: 'shelf-qa-only', maxTokens: 4096, temperature: 0.1,
    })).success, true)
    await api('author-core:set-model', modelId)
    const { authorId } = await api('author-core:status')
    const conversationId = await api('author-core:main-thread-id')
    const makeJob = (intent, input) => api('author-core:job-start', {
      authorId, conversationId, requestId: randomUUID(), intent, input,
    })
    const first = await makeJob('sample', '写窗边和旧账簿。')
    const second = await makeJob('sample', '请另写一个版本。')
    const chat = await makeJob('chat', '这是聊天而非试写。')
    await waitFor(() => api('author-core:job-list', authorId), jobs =>
      [first, second, chat].every(job => jobs.some(current => current.id === job.id && current.status === 'completed')))
    await assert.rejects(() => api('author-core:shelf-save-work', {
      requestId: randomUUID(), title: '不可保存为作品', jobId: chat.id,
    }))

    const studio = page.locator('.author-studio')
    await studio.getByRole('button', { name: '便条', exact: true }).click()
    const notes = studio.getByRole('region', { name: '便条', exact: true })
    await notes.getByRole('button', { name: '新写便条', exact: true }).click()
    await notes.getByRole('textbox', { name: '便条内容', exact: true }).fill('记下第一次回家的路。')
    await notes.getByRole('button', { name: '保存', exact: true }).click()
    await notes.getByRole('heading', { name: '记下第一次回家的路。', exact: true }).waitFor()
    assert.equal(await notes.getByText('无日期', { exact: true }).isVisible(), true)
    await notes.getByRole('button', { name: '修订便条', exact: true }).click()
    await notes.getByRole('textbox', { name: '便条内容', exact: true }).fill('再看看巷口的旧窗。')
    await notes.getByLabel('约定日期（可选）').fill('2026-11-25')
    await notes.getByRole('button', { name: '保存', exact: true }).click()
    await notes.getByText('再看看巷口的旧窗。', { exact: true }).last().waitFor()
    await notes.getByText('修订历史', { exact: true }).click()
    await notes.getByRole('button', { name: /^v1 ·/ }).click()
    assert.equal(await notes.locator('.author-shelf-prose').textContent(), '记下第一次回家的路。')
    await notes.getByRole('button', { name: '回到最新版', exact: true }).click()
    await notes.getByRole('button', { name: '标记完成', exact: true }).click()
    await waitFor(() => api('author-core:shelf-page', { kind: 'note', status: 'done' }), result => result.items.length === 1)

    await studio.getByRole('button', { name: '人格主页', exact: true }).click()
    await studio.getByRole('button', { name: '作品', exact: true }).click()
    const works = studio.getByRole('region', { name: '她的作品', exact: true })
    await works.getByRole('button', { name: '从试写保存作品', exact: true }).click()
    await works.getByRole('textbox', { name: '标题', exact: true }).fill('窗边的账簿')
    await works.getByRole('combobox', { name: '已完成的试写', exact: true }).selectOption(first.id)
    await works.getByRole('button', { name: '保存', exact: true }).click()
    await works.locator('.author-shelf-prose').waitFor()
    assert.equal(await works.locator('.author-shelf-prose').textContent(), firstBody)
    await works.getByRole('button', { name: '从试写保存新版', exact: true }).click()
    await works.getByRole('combobox', { name: '已完成的试写', exact: true }).selectOption(second.id)
    await works.getByRole('button', { name: '保存', exact: true }).click()
    await waitFor(() => works.locator('.author-shelf-prose').textContent(), text => text === secondBody)
    await works.getByText('修订历史', { exact: true }).click()
    await works.getByRole('button', { name: /^v1 ·/ }).click()
    assert.equal(await works.locator('.author-shelf-prose').textContent(), firstBody)
    await works.getByRole('button', { name: '回到最新版', exact: true }).click()
    await works.getByRole('button', { name: '搁置', exact: true }).click()
    const shelved = await waitFor(() => api('author-core:shelf-page', { kind: 'work', status: 'shelved' }), result => result.items.length === 1)
    const history = await api('author-core:shelf-history', shelved.items[0].id)
    assert.deepEqual(history.revisions.map(revision => [revision.jobId, revision.text]), [
      [second.id, secondBody], [second.id, secondBody], [first.id, firstBody],
    ])
    assert.deepEqual(errors, [])
    console.log('Verified author notes and works on the packaged desktop, including actual sample provenance and revision history.')
  } finally {
    await app.close()
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  server.closeAllConnections()
  server.close()
})
