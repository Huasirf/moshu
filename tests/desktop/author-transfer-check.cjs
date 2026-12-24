const assert = require('node:assert/strict')
const { mkdtemp, readFile, readdir, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function run() {
  const profile = await mkdtemp(path.join(tmpdir(), 'moshu-author-transfer-qa-'))
  const root = path.resolve(__dirname, '../..')
  const executablePath = process.argv[2] || process.env.MOSHU_QA_PACKAGED
  const env = { ...process.env, MOSHU_ROOT: profile, USERPROFILE: profile, APPDATA: path.join(profile, 'roaming'), LOCALAPPDATA: path.join(profile, 'local') }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.VITE_DEV_SERVER_URL
  let app
  let page
  const api = (name, ...args) => page.evaluate(([channel, values]) => window.moshuAPI.invoke(channel, ...values), [name, args])
  const errors = []
  const envelope = path.join(profile, 'sync.moshu-author')
  const verified = path.join(profile, 'verified.sqlite')
  async function boot() {
    app = await electron.launch({ executablePath, args: ['--user-data-dir=' + path.join(profile, 'browser'), ...(executablePath ? [] : [root])], env })
    page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    page.on('pageerror', err => errors.push(err.message))
    await page.waitForFunction(() => window.moshuAPI)
    assert.equal(await api('config:get-moshu-home'), path.join(profile, 'config'))
  }

  try {
    await boot()
    await page.evaluate(() => {
      localStorage.setItem('moshu-feature-tour-v1', 'seen')
      localStorage.setItem('moshu-locale', 'zh-CN')
    })
    await page.reload()
    await api('author-core:shelf-note', { requestId: 'before-export', text: '合成的归档便条' })
    await app.evaluate(({ dialog }, destinations) => {
      const saves = [...destinations]
      const choices = [destinations[0], destinations[1]]
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: saves.shift() })
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [choices.shift()] })
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    }, [envelope, verified])
    await page.getByRole('button', { name: '写作核心', exact: true }).click()
    await page.getByRole('button', { name: '人格作者', exact: true }).click()
    await page.getByRole('button', { name: '权限与控制', exact: true }).click()
    await page.getByRole('button', { name: '数据与插件', exact: true }).click()
    await page.getByRole('button', { name: '立即本地备份', exact: true }).click()
    await page.getByText('本地备份已完成。', { exact: true }).waitFor()
    const password = page.getByLabel(/备份密码/)
    await password.fill('example-fixture-passphrase')
    await page.getByRole('button', { name: '导出加密备份', exact: true }).click()
    await page.getByText('已写入加密备份。', { exact: true }).waitFor()
    assert.equal((await readFile(envelope)).includes(Buffer.from('合成的归档便条')), false)
    await password.fill('example-fixture-passphrase')
    await page.getByRole('button', { name: '解密为恢复副本', exact: true }).click()
    await page.getByText('已生成隔离恢复副本。', { exact: true }).waitFor()
    await api('author-core:shelf-note', { requestId: 'after-export', text: '只存在于切换前的库' })
    await page.getByRole('button', { name: '选择副本并安排恢复', exact: true }).click()
    await page.getByText('已安排下次启动恢复。', { exact: true }).first().waitFor()
    assert.equal((await api('author-core:transfer-state')).restorePending, true)
    assert.equal((await api('author-core:shelf-page', { kind: 'note' })).items.length, 2)
    await app.close()
    app = undefined
    await boot()
    const state = await api('author-core:transfer-state')
    assert.equal(state.restorePending, false)
    assert.match(state.restoreMessage, /已恢复作者库/)
    assert.ok((await readdir(state.directory)).some(name => name.startsWith('before-restore-')))
    assert.deepEqual((await api('author-core:shelf-page', { kind: 'note' })).items.map(item => item.preview), ['合成的归档便条'])
    assert.deepEqual(errors, [])
    console.log('Verified packaged backup controls, encrypted export, verified decryption, confirmed next-start restore and rollback copy.')
  } finally {
    if (app) await app.close()
    await rm(profile, { recursive: true, force: true })
  }
}

run().catch(err => { console.error(err); process.exitCode = 1 })
