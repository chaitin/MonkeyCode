/**
 * [INPUT]: 依赖 macOS 更新适配、更新控制器、真实 SDK 与本机 HTTP；原生更新器使用事件替身。
 * [OUTPUT]: 验证下载不交接系统、安装前换版、只安装最新包，以及失败重试不残留安装监听。
 * [POS]: macOS 主动安装回归；只传输临时夹具，不启动系统安装器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createUpdateController } from '../src/main/update-controller.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const tick = () => new Promise(resolve => setImmediate(resolve))

function fixture(t, preferences = {}) {
  const native = new EventEmitter(), dir = mkdtempSync(join(tmpdir(), 'monkeyai-mac-update-'))
  const transfers = [], errors = []
  let feed, pendingTransfer, version = '26.909.1', nativeChecks = 0, installs = 0, quits = 0
  native.setFeedURL = value => { feed = value }
  native.checkForUpdates = () => {
    nativeChecks++
    pendingTransfer = (async () => {
      const response = await fetch(feed.url, { headers: feed.headers })
      const { url } = await response.json()
      const archive = await fetch(url)
      transfers.push(await archive.text())
    })()
    void pendingTransfer.catch(error => native.emit('error', error))
  }
  native.quitAndInstall = () => { installs++ }
  const sdkFile = require.resolve('electron-updater/out/MacUpdater'), sdkRequire = createRequire(sdkFile)
  const sdkModule = { exports: {} }
  new Function('require', 'module', 'exports', readFileSync(sdkFile, 'utf8'))(name => {
    if (name === 'electron') return { autoUpdater: native }
    if (name === 'child_process') return { execFileSync: () => 'x86_64' }
    return sdkRequire(name)
  }, sdkModule, sdkModule.exports)
  const source = ts.transpileModule(readFileSync(new URL('../src/main/mac-updater.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', source)(name => {
    if (name === 'electron') return { autoUpdater: native }
    if (name === 'electron-updater') return sdkModule.exports
    return require(name)
  }, module, module.exports)
  const updater = new module.exports.MacUpdater(undefined, { version: '26.909.0', isPackaged: true, quit: () => { quits++ } })
  updater.logger = null
  updater.disableDifferentialDownload = true
  updater.on('error', error => errors.push(error))
  updater.checkForUpdates = async () => {
    const info = { version, files: [{ url: `${version}.zip`, size: Buffer.byteLength(version), sha512: version }] }
    updater.updateInfoAndProvider = {
      info, provider: { resolveFiles: () => [{ url: new URL(`https://updates.example.test/${version}.zip`), info: info.files[0] }] },
    }
    updater.emit('checking-for-update')
    updater.emit('update-available', info)
    return { updateInfo: info, isUpdateAvailable: true }
  }
  // 保留 SDK 的代理服务和原生交接，只用临时包代替远端 ZIP 下载。
  updater.executeDownload = task => {
    const info = task.downloadUpdateOptions.updateInfoAndProvider.info
    const file = join(dir, `${info.version}.zip`)
    writeFileSync(file, info.version)
    return task.done({ ...info, downloadedFile: file })
  }
  const controller = createUpdateController(updater, () => {}, false, { installOnQuit: false, preferences })
  t.after(() => { controller.dispose(); updater.closeServerIfExists(); rmSync(dir, { recursive: true, force: true }) })
  const download = async () => {
    await controller.check('manual')
    await controller.download(version)
    assert.equal(controller.getStatus().state, 'downloaded')
  }
  return {
    updater, native, controller, download, transfers, errors,
    setVersion: next => { version = next }, transfer: () => pendingTransfer,
    checks: () => nativeChecks, installs: () => installs, quits: () => quits,
  }
}

function assertNoInstallListeners(f) {
  assert.equal(f.native.listenerCount('update-downloaded'), 1, '只保留 SDK 的常驻监听')
  assert.equal(f.native.listenerCount('error'), 1)
  assert.equal(f.native.listenerCount('update-not-available'), 0)
}

test('连续两个版本只保存 ZIP，明确安装时才把最新包交给系统', { timeout: 10000 }, async t => {
  const f = fixture(t)
  await f.download()
  f.controller.remindLater('26.909.1')
  f.setVersion('26.909.2')
  await f.download()
  assert.equal(f.checks(), 0, '普通下载不能让系统准备任何旧包')
  assert.equal(f.controller.getStatus().installOnQuit, false)
  f.controller.install()
  f.controller.install()
  await tick()
  await f.transfer()
  assert.equal(f.checks(), 1)
  assert.deepEqual(f.transfers, ['26.909.2'])
  assert.equal(f.installs(), 0, '必须等待原生准备完成')
  f.native.emit('update-downloaded')
  assert.equal(f.installs(), 1)
  assertNoInstallListeners(f)
  f.native.emit('update-downloaded')
  assert.equal(f.installs(), 1, '重复事件不能再次启动安装')
})

for (const autoDownload of [false, true]) {
  test(`安装复检发现新版时不交接旧包，${autoDownload ? '自动' : '手动'}下载后仍须明确安装`, { timeout: 10000 }, async t => {
    const f = fixture(t, { autoDownload })
    await f.download()
    f.setVersion('26.909.2')
    f.controller.install()
    await tick()
    if (autoDownload) {
      if (f.controller.getStatus().state !== 'downloaded') await f.controller.download('26.909.2')
    }
    else await f.download()
    assert.equal(f.checks(), 0)
    f.controller.install()
    await tick()
    await f.transfer()
    f.native.emit('update-downloaded')
    assert.deepEqual(f.transfers, ['26.909.2'])
    assert.equal(f.installs(), 1)
  })
}

test('原生交接失败后重试，不残留旧安装回调，也不复用旧就绪标志', { timeout: 10000 }, async t => {
  const f = fixture(t)
  await f.download()
  f.controller.install()
  await tick()
  await f.transfer()
  f.native.emit('error', new Error('native preparation failed'))
  assert.equal(f.controller.getStatus().state, 'error')
  assertNoInstallListeners(f)
  // 失败后迟到的事件不能安装；SDK 自己仍会记住这个旧就绪标志。
  f.native.emit('update-downloaded')
  assert.equal(f.installs(), 0)
  f.setVersion('26.909.2')
  await f.download()
  f.controller.install()
  await tick()
  await f.transfer()
  assert.equal(f.installs(), 0, '即便 SDK 记住旧版已就绪，也要等待本轮原生事件')
  f.native.emit('update-downloaded')
  assert.equal(f.installs(), 1)
  assertNoInstallListeners(f)
})

test('原生检查同步抛错、无可用更新及退出失败均可回报错误并清理监听', { timeout: 10000 }, async t => {
  for (const failure of ['throw', 'unavailable', 'quit']) {
    const f = fixture(t)
    await f.download()
    if (failure === 'throw') f.native.checkForUpdates = () => { throw new Error('check failed') }
    if (failure === 'unavailable') f.native.checkForUpdates = () => f.native.emit('update-not-available')
    if (failure === 'quit') f.native.quitAndInstall = () => { throw new Error('quit failed') }
    f.controller.install()
    await tick()
    if (failure === 'quit') { await f.transfer(); f.native.emit('update-downloaded') }
    assert.equal(f.controller.getStatus().state, 'error')
    assertNoInstallListeners(f)
    assert.equal(f.installs(), 0)
  }
})
