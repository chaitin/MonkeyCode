const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { app } = require('electron')
const config = require('./config.json')
const { AppImageUpdater } = require(config.updater)
const { ElectronHttpExecutor } = require(config.executor)
const { dump } = require(config.yaml)
const { createUpdateController } = require('./controller.cjs')

app.setPath('userData', join(__dirname, 'electron-profile'))
const payload = Buffer.from('A non-executable update fixture.\n'.repeat(16384))
const notes = '### 新增\n\n- 应用内版本更新日志\n- 下载进度'
const requests = []
const versions = { good: '26.909.1', bad: '26.909.2', current: '26.904.2' }
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  requests.push(path)
  const mode = path.split('/')[1]
  if (path.endsWith('.yml')) {
    const sha512 = createHash('sha512').update(mode === 'bad' ? Buffer.from('a different payload') : payload).digest('base64')
    response.end(dump({ version: versions[mode], releaseNotes: notes, files: [{ url: mode + '.AppImage', size: payload.length, sha512 }] }))
  } else {
    response.setHeader('Content-Length', payload.length)
    response.end(payload)
  }
})

async function scenario(mode, url) {
  const folder = join(__dirname, mode)
  mkdirSync(folder, { recursive: true })
  const file = join(folder, 'app-update.yml')
  writeFileSync(file, dump({ provider: 'generic', url, updaterCacheDirName: 'download-cache' }))
  const oldImage = join(folder, 'old.AppImage')
  writeFileSync(oldImage, 'Old non-executable fixture')
  process.env.APPIMAGE = oldImage
  const adapter = { version: '26.904.2', name: 'MonkeyAI updater test', isPackaged: true, appUpdateConfigPath: file, userDataPath: folder, baseCachePath: folder,
    whenReady: async () => {}, onQuit() {}, quit() { throw new Error('This test must never install or quit via the updater') }, relaunch() { throw new Error('Unexpected relaunch') } }
  const updater = new AppImageUpdater(undefined, adapter)
  updater.httpExecutor = new ElectronHttpExecutor(() => {})
  updater._testOnlyOptions = { platform: 'linux' }
  updater.disableDifferentialDownload = true
  updater.logger = null
  updater.setFeedURL({ provider: 'generic', url })
  const states = []
  let finish
  const completed = new Promise(resolve => { finish = resolve })
  const controller = createUpdateController(updater, status => {
    states.push(status)
    if (['downloaded', 'error', 'none'].includes(status.state)) finish(status)
  }, true)
  // These are download-only fixtures, even when the test process later exits.
  updater.autoInstallOnAppQuit = false
  updater.quitAndInstall = () => { throw new Error('Unexpected install') }
  const timeout = setTimeout(() => { console.error('Updater integration timed out'); app.exit(1) }, 12000)
  try {
    const checked = await controller.check()
    assert.equal(requests.some(path => path === `/${mode}/${mode}.AppImage`), false, 'Checking must not download the package')
    if (mode !== 'current') {
      assert.equal(checked.state, 'available')
      assert.equal(checked.releaseNotes, notes)
      await controller.download(checked.version)
    }
    const result = await completed
    if (mode === 'bad') {
      assert.equal(result.state, 'error')
      assert.match(result.message, /checksum|sha512/i)
    } else if (mode === 'current') {
      assert.equal(result.state, 'none')
      assert.equal(requests.some(path => path === '/current/current.AppImage'), false)
    } else {
      assert.equal(result.state, 'downloaded')
      const available = states.find(state => state.state === 'available')
      assert.equal(available.releaseNotes, notes)
      assert.equal(result.releaseNotes, notes)
      assert.ok(requests.includes('/good/good.AppImage'))
    }
    console.log(JSON.stringify({ scenario: mode, state: result.state, notesVisible: result.releaseNotes === notes, installationAttempted: false }))
  } finally { clearTimeout(timeout); controller.dispose() }
}

app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  for (const mode of ['good', 'bad', 'current']) await scenario(mode, base + '/' + mode + '/')
  await new Promise(resolve => server.close(resolve))
  app.quit()
}).catch(error => { console.error(error.stack); app.exit(1) })
