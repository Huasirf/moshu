// Build the renderer and main process before running, or pass a packaged executable as argv[2].
const { _electron: electron } = require('playwright')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const root = path.resolve(__dirname, '../..')
const executablePath = process.argv[2] && path.resolve(process.argv[2])
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'moshu-course-qa-'))
const env = { ...process.env, MOSHU_ROOT: profile, USERPROFILE: profile, APPDATA: path.join(profile, 'roaming'), LOCALAPPDATA: path.join(profile, 'local') }
for (const key of ['ELECTRON_RUN_AS_NODE', 'VITE_DEV_SERVER_URL', 'BRAVE_SEARCH_API_KEY', 'BOCHA_SEARCH_API_KEY']) delete env[key]

const longAnswer = Array.from({ length: 280 }, (_, i) => `第${i + 1}行，返程票折起后放进外套口袋。`).join('\n')
const shortAnswer = '第二个会话的独立答卷。'
const transferAnswer = '迁移题一的独立答卷。'
let baselineCalls = 0
let transfers = 0
let failTransfer = true
const server = http.createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const payload = JSON.parse(Buffer.concat(chunks).toString())
  const prompt = payload.messages.at(-1).content
  let result
  if (prompt.includes('把“他把锁匙交还给房东”交给')) {
    transfers += 1
    if (failTransfer) {
      response.writeHead(400, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'Isolated fixture failure' } }))
      return
    }
    result = transferAnswer
  } else if (prompt.includes('【课程】')) {
    result = baselineCalls++ === 0 ? longAnswer : shortAnswer
  } else {
    result = '隔离课程测试。'
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream' })
  response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: result } }] }) + '\n\n')
  response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
})

async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const app = await electron.launch({
    executablePath, args: ['--user-data-dir=' + path.join(profile, 'browser'), ...(executablePath ? [] : [root])], env,
  })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(12000)
    const api = (channel, ...args) => page.evaluate(([name, params]) => window.moshuAPI.invoke(name, ...params), [channel, args])
    await page.waitForFunction(() => window.moshuAPI)
    assert.equal(path.resolve(await api('config:get-moshu-home')), path.join(profile, 'config'))
    await page.evaluate(() => {
      localStorage.setItem('moshu-feature-tour-v1', 'seen')
      localStorage.setItem('moshu-locale', 'zh-CN')
    })
    await page.reload()
    await page.getByRole('button', { name: '写作核心', exact: true }).click()
    await page.getByRole('button', { name: '人格作者', exact: true }).click()
    await page.locator('.author-hub-nav').getByRole('button', { name: '学习', exact: true }).click()
    await page.locator('.author-learning-hub').getByRole('tab', { name: '写作练习', exact: true }).click()
    const course = page.getByRole('region', { name: '写作课程', exact: true })
    const run = course.getByRole('button', { name: '运行本题', exact: true })
    const status = course.locator('header .author-page-badge')
    const answer = course.getByRole('textbox', { name: /作者答卷/ })
    const attempts = course.getByRole('combobox', { name: '已完成的练习' })
    const sessions = course.getByRole('combobox', { name: '练习会话' })
    await course.locator('header .author-page-badge[data-state=blocked]').waitFor()
    assert.equal(await status.textContent(), '尚未配置作者模型')
    assert.equal(await run.isDisabled(), true)
    const reason = await run.getAttribute('aria-describedby')
    assert.equal(await course.locator('[id="' + reason + '"]').textContent(), await status.textContent())
    const localModel = 'course-qa-model'
    assert.equal((await api('llm:save-model', {
      id: localModel, name: '课程合成模型', modelName: 'fixture-course', purposes: ['generation'],
      provider: 'custom', protocol: 'openai', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      apiKey: 'course-qa-only', maxTokens: 4096, temperature: 0.1,
    })).success, true)
    await api('author-core:set-model', localModel)
    await run.click()
    await answer.waitFor()
    assert.equal(await answer.inputValue(), longAnswer)
    const firstSession = await sessions.inputValue()
    const firstAttempt = await attempts.inputValue()
    await course.getByText('讲义', { exact: true }).click()
    const sizes = [
      { width: 1440, height: 900, zoom: 1 },
      { width: 1024, height: 700, zoom: 1.25 },
      { width: 520, height: 700, zoom: 1.25 },
    ]
    for (const size of sizes) {
      await app.evaluate(({ BrowserWindow }, { width, height, zoom }) => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win.isMaximized()) win.unmaximize()
        win.setMinimumSize(300, 350)
        win.setContentSize(width, height)
        win.webContents.setZoomFactor(zoom)
      }, size)
      await page.waitForFunction(expected => Math.abs(window.innerWidth - expected) < 15, Math.round(size.width / size.zoom))
      const m = await course.evaluate(section => {
        const question = section.querySelector('.author-course-question').getBoundingClientRect()
        const feedback = section.querySelector('.author-control-section').getBoundingClientRect()
        const scroller = section.querySelector('.author-course-scroll')
        return { inner: window.innerWidth, questionBottom: question.bottom, feedbackTop: feedback.top,
          scroller: scroller.clientHeight, scrollHeight: scroller.scrollHeight }
      })
      assert(m.questionBottom <= m.feedbackTop, JSON.stringify(m))
      if (size.zoom > 1) assert(m.scrollHeight > m.scroller, JSON.stringify(m))
      console.log('Course geometry', JSON.stringify(m))
    }
    await course.getByRole('button', { name: /迁移题一/ }).click()
    await run.click()
    const retry = course.getByRole('button', { name: '重试练习', exact: true })
    await retry.waitFor()
    assert(transfers > 0)
    const beforeRetry = transfers
    await retry.click()
    await course.getByText('重试可能产生新的模型调用', { exact: false }).waitFor()
    failTransfer = false
    await retry.click()
    await answer.waitFor()
    assert.equal(await answer.inputValue(), transferAnswer)
    assert.equal(await course.getByRole('button', { name: /迁移题二/ }).isEnabled(), true)
    assert.equal(transfers, beforeRetry + 1)

    await course.getByRole('button', { name: '新建练习会话', exact: true }).click()
    assert.notEqual(await sessions.inputValue(), firstSession)
    assert.equal(await answer.count(), 0)
    assert.equal(await course.getByRole('button', { name: /迁移题一/ }).isDisabled(), true)
    await run.click()
    await answer.waitFor()
    assert.equal(await answer.inputValue(), shortAnswer)
    assert.equal(await attempts.locator('option').count(), 1)
    await course.getByRole('button', { name: '全部练习历史', exact: true }).click()
    assert.equal(await attempts.locator('option').count(), 3)
    await attempts.selectOption(firstAttempt)
    await answer.waitFor()
    assert.equal(await answer.inputValue(), longAnswer)
    await sessions.selectOption(firstSession)
    assert.equal(await course.getByRole('button', { name: '当前会话', exact: true }).getAttribute('aria-pressed'), 'true')
    assert.deepEqual(errors, [])
    console.log('P0 desktop passed: missing-model state; long answer geometry; stage retry and unlock; per-session and history separation.')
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
