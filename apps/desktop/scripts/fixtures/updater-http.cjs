/**
 * [INPUT]: 依赖 Electron 网络栈、electron-updater、更新控制器与启动器注入的发行配置。
 * [OUTPUT]: 提供本地更新源，验证独立与内嵌 blockmap、差分重建、全量回退和文件校验。
 * [POS]: updater-http-smoke.mjs 的隔离子进程；模拟单段 Range 与不支持 Range 的源，不运行安装器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { deflateRawSync, gzipSync } = require('node:zlib')
const { app } = require('electron')
const config = require('./config.json')
const { AppImageUpdater, MacUpdater } = require(config.updater)
const { ElectronHttpExecutor } = require(config.executor)
const { dump } = require(config.yaml)
const { createUpdateController } = require('./controller.cjs')

app.setPath('userData', join(__dirname, 'electron-profile'))
const payload = Buffer.from('A non-executable update fixture.\n'.repeat(16384))
const notes = '### 新增\n\n- 应用内版本更新日志\n- 下载进度'
const requests = []
const transfers = []
const versions = { good: '26.909.1', bad: '26.909.2', current: '26.904.2', differential: '26.909.3', 'mac-differential': '26.909.4', 'mac-no-range': '26.909.4' }
const BLOCK_BYTES = 32 * 1024

// --- 差分夹具：两处不相邻的变化，强制走多个 Range 操作 ---
function updateFixture(contents) {
  const blocks = [...contents].map(value => Buffer.alloc(BLOCK_BYTES, value))
  const metadata = JSON.stringify({ version: '2', files: [{
    name: 'file', offset: 0, sizes: blocks.map(block => block.length),
    checksums: blocks.map(block => createHash('sha256').update(block).digest('base64')),
  }] })
  const blockMap = deflateRawSync(metadata)
  const size = Buffer.alloc(4)
  size.writeUInt32BE(blockMap.length)
  return { data: Buffer.concat(blocks), blockmap: gzipSync(metadata), payload: Buffer.concat([...blocks, blockMap, size]), blockMapSize: blockMap.length }
}
const oldImageData = updateFixture('ABCDE')
const newImageData = updateFixture('AXCYE')
const packageName = mode => mode.startsWith('mac-') ? `fixture-${versions[mode]}.zip` : `${mode}.AppImage`

const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  requests.push(path)
  const mode = path.split('/')[1]
  const data = mode.startsWith('mac-') ? newImageData.data : mode === 'differential' ? newImageData.payload : payload
  if (path.endsWith('.blockmap')) {
    response.end(path.includes(versions.current) ? oldImageData.blockmap : newImageData.blockmap)
  } else if (path.endsWith('.yml')) {
    const sha512 = createHash('sha512').update(mode === 'bad' ? Buffer.from('a different payload') : data).digest('base64')
    const blockMapSize = mode === 'differential' ? newImageData.blockMapSize : undefined
    response.end(dump({ version: versions[mode], releaseNotes: notes, files: [{ url: packageName(mode), size: data.length, sha512, blockMapSize }] }))
  } else {
    // OSS 默认只返回 Range 的第一段；多段请求也返回单段，复现线上响应。
    const range = request.headers.range
    const match = mode === 'mac-no-range' ? null : range?.match(/^bytes=(\d+)-(\d+)/)
    let body = data
    if (match) {
      const start = Number(match[1]), end = Math.min(Number(match[2]), data.length - 1)
      response.statusCode = 206
      response.setHeader('Content-Range', `bytes ${start}-${end}/${data.length}`)
      body = data.subarray(start, end + 1)
    }
    transfers.push({ path, range, bytes: body.length })
    response.setHeader('Accept-Ranges', mode === 'mac-no-range' ? 'none' : 'bytes')
    response.setHeader('Content-Type', mode.startsWith('mac-') ? 'application/zip' : 'application/octet-stream')
    response.setHeader('Content-Length', body.length)
    response.end(body)
  }
})

async function scenario(mode, url) {
  const mac = mode.startsWith('mac-')
  const packagePath = `/${mode}/${packageName(mode)}`
  const folder = join(__dirname, mode)
  mkdirSync(folder, { recursive: true })
  const file = join(folder, 'app-update.yml')
  writeFileSync(file, dump({ ...config.publish, url, updaterCacheDirName: 'download-cache' }))
  const oldImage = join(folder, 'old.AppImage')
  writeFileSync(oldImage, mode === 'differential' ? oldImageData.payload : 'Old non-executable fixture')
  process.env.APPIMAGE = oldImage
  const adapter = { version: '26.904.2', name: 'MonkeyAI updater test', isPackaged: true, appUpdateConfigPath: file, userDataPath: folder, baseCachePath: folder,
    whenReady: async () => {}, onQuit() {}, quit() { throw new Error('This test must never install or quit via the updater') }, relaunch() { throw new Error('Unexpected relaunch') } }
  const updater = mac ? new MacUpdater(undefined, adapter) : new AppImageUpdater(undefined, adapter)
  updater.httpExecutor = new ElectronHttpExecutor(() => {})
  if (mac) {
    const cache = join(folder, 'download-cache')
    mkdirSync(cache, { recursive: true })
    writeFileSync(join(cache, 'update.zip'), oldImageData.data)
    // 保留真实 MacUpdater 下载与校验；截断下载后的 Squirrel 交接，防止安装合成夹具。
    updater.updateDownloaded = async (_file, event) => { updater.emit('update-downloaded', event) }
    updater.nativeUpdater.setFeedURL = () => { throw new Error('Unexpected native updater handoff') }
  } else {
    updater._testOnlyOptions = { platform: 'linux' }
  }
  updater.disableDifferentialDownload = !mac && mode !== 'differential'
  const errors = []
  updater.logger = { info() {}, warn() {}, error: message => errors.push(String(message)) }
  const states = []
  let finish
  const completed = new Promise(resolve => { finish = resolve })
  const controller = createUpdateController(updater, status => {
    states.push(status)
    if (['downloaded', 'error', 'none'].includes(status.state)) finish(status)
  }, true)
  // 只验证下载；进程退出也不能触发安装。
  updater.autoInstallOnAppQuit = false
  updater.quitAndInstall = () => { throw new Error('Unexpected install') }
  const timeout = setTimeout(() => { console.error('Updater integration timed out'); app.exit(1) }, 12000)
  try {
    const checked = await controller.check()
    assert.equal(requests.includes(packagePath), false, 'Checking must not download the package')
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
      assert.ok(requests.includes(packagePath))
      const downloads = transfers.filter(transfer => transfer.path === packagePath)
      if (mac) {
        assert.ok(requests.includes(`/${mode}/fixture-${versions.current}.zip.blockmap`), '必须读取旧版独立 blockmap')
        assert.ok(requests.includes(packagePath + '.blockmap'), '必须读取新版独立 blockmap')
      }
      if (mode === 'differential' || mode === 'mac-differential') {
        assert.deepEqual(errors, [], '差分下载必须成功，不能依赖全量回退')
        assert.deepEqual(readFileSync(updater.downloadedUpdateHelper.file), mac ? newImageData.data : newImageData.payload, '复用旧块后必须重建出完全一致的新版')
        assert.equal(downloads.length, mac ? 2 : 3, '只请求两个变化区间，以及 AppImage 的 blockmap 尾部')
        assert.ok(downloads.every(transfer => /^bytes=\d+-\d+$/.test(transfer.range)), '每个请求只带一个 Range')
        const bytes = downloads.reduce((sum, transfer) => sum + transfer.bytes, 0)
        assert.equal(bytes, 2 * BLOCK_BYTES + (mac ? 0 : newImageData.blockMapSize + 4))
        assert.ok(bytes < newImageData.payload.length, '差分请求不能隐式下载整个安装包')
        const progress = states.filter(state => state.progress?.transferred > 0).at(-1)?.progress
        assert.equal(progress?.transferred, 2 * BLOCK_BYTES, '进度只累计联网下载的变化块')
        assert.equal(progress?.percent, 100)
      } else if (mode === 'mac-no-range') {
        assert.ok(errors.some(message => /Cannot download differentially, fallback to full download/.test(message)))
        assert.ok(downloads.some(transfer => transfer.range), '先尝试差分请求')
        assert.equal(downloads.filter(transfer => !transfer.range).length, 1, '差分失败后只进行一次全量下载')
        assert.deepEqual(readFileSync(updater.downloadedUpdateHelper.file), newImageData.data, '回退后的完整包必须与新版一致')
      }
    }
    console.log(JSON.stringify({ scenario: mode, state: result.state, notesVisible: result.releaseNotes === notes, installationAttempted: false }))
  } finally { clearTimeout(timeout); controller.dispose() }
}

app.whenReady().then(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  for (const mode of ['good', 'bad', 'current', 'differential']) await scenario(mode, base + '/' + mode + '/')
  if (process.platform === 'darwin') {
    for (const mode of ['mac-differential', 'mac-no-range']) await scenario(mode, base + '/' + mode + '/')
  }
  await new Promise(resolve => server.close(resolve))
  app.quit()
}).catch(error => { console.error(error.stack); app.exit(1) })
