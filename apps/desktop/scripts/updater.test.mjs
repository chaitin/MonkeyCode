/**
 * [INPUT]: 依赖更新控制器、宿主装配源码、安装器临时目录策略与隔离的 Electron、IPC、文件系统和偏好存储替身。
 * [OUTPUT]: 验证更新状态、提醒策略、可信入口、安装调度与更新源覆盖配置；
 *           Windows 上退出时取消排队安装、安装前换到同卷临时目录并带原值、退出被页面取消后回到已下载、
 *           迁移排定时拒绝安装且托盘入口弹原生说明、启动后收拾上次残留。
 * [POS]: 桌面更新单元回归；真实 HTTP 与文件校验由 updater-http-smoke.mjs 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { createUpdateController, normalizeReleaseNotes, readUpdatePreferences, releaseHistory, REMIND_LATER_MS } from '../src/main/update-controller.ts'
import { ErrorCode } from '@monkeyai/protocol'

const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function fixture(t, options = {}, elevation = false) {
  const updater = new EventEmitter()
  const states = [], installCalls = []
  let checks = 0, downloads = 0
  const release = { version: '26.909.1', releaseNotes: '### 新增\n\n- 应用内更新日志' }
  updater.checkForUpdates = async () => { checks++; updater.emit('update-available', release); return { updateInfo: release } }
  updater.downloadUpdate = async () => { downloads++; updater.emit('update-downloaded', { ...release }); return [] }
  updater.quitAndInstall = (...args) => { installCalls.push(args) }
  const controller = createUpdateController(updater, status => states.push(status), elevation, options)
  t.after(() => controller.dispose())
  return { updater, controller, states, release, installCalls, checks: () => checks, installs: () => installCalls.length, downloads: () => downloads }
}

test('checking does not download; explicit downloads coalesce, stream progress, and install only once ready', async t => {
  const f = fixture(t), check = deferred(), download = deferred()
  let checks = 0, downloads = 0
  f.updater.checkForUpdates = () => { checks++; return check.promise }
  f.updater.downloadUpdate = () => { downloads++; return download.promise }
  assert.throws(() => f.controller.install(), /update_not_ready/)
  const first = f.controller.check(), second = f.controller.check()
  assert.equal(first, second)
  await tick()
  assert.equal(checks, 1)
  f.updater.emit('update-available', f.release)
  check.resolve({ updateInfo: f.release })
  await first
  assert.equal(f.controller.getStatus().state, 'available')
  assert.equal(f.controller.getStatus().prompt, true)
  assert.equal(downloads, 0)
  assert.equal(f.updater.autoDownload, false)
  const downloading = f.controller.download(f.release.version)
  assert.equal(f.controller.download(f.release.version), downloading)
  await tick()
  f.updater.emit('download-progress', { percent: 42.5, transferred: 425, total: 1000, bytesPerSecond: 100 })
  assert.equal(f.controller.getStatus().progress.percent, 42.5)
  assert.equal(f.controller.getStatus().releaseNotes, f.release.releaseNotes)
  await f.controller.check()
  assert.equal(checks, 1)
  f.updater.emit('update-downloaded', { version: f.release.version })
  download.resolve([])
  await downloading
  assert.equal(downloads, 1)
  f.updater.emit('download-progress', { percent: 99 })
  assert.equal(f.controller.getStatus().state, 'downloaded')
  assert.equal(f.controller.getStatus().releaseNotes, f.release.releaseNotes)
  f.controller.install()
  f.controller.install()
  await tick()
  assert.deepEqual(f.installCalls, [[true, true]], '安装只触发一次，并要求静默安装后重新打开应用')
  assert.equal(f.updater.autoInstallOnAppQuit, true)
  assert.equal(f.updater.allowDowngrade, false)
  assert.ok(f.states.every((state, index) => index === 0 || state.revision > f.states[index - 1].revision))
})

test('installation waits for the host; repeated clicks schedule once and disposal cancels pending installation', async t => {
  for (const dispose of [false, true]) {
    const pending = []
    const f = fixture(t, { scheduleInstall: install => pending.push(install) })
    await f.controller.check()
    await f.controller.download(f.release.version)
    f.controller.install()
    f.controller.install()
    await tick()
    assert.equal(pending.length, 1)
    assert.equal(f.installs(), 0, '宿主尚未完成退出收尾，不能启动安装器')
    assert.equal(f.controller.getStatus().state, 'installing')
    if (dispose) f.controller.dispose()
    pending[0]()
    assert.deepEqual(f.installCalls, dispose ? [] : [[true, true]])
  }
})

test('a failure to schedule installation becomes an update error without starting the installer', async t => {
  const f = fixture(t, { scheduleInstall: () => { throw new Error('quit failed') } })
  await f.controller.check()
  await f.controller.download(f.release.version)
  f.controller.install()
  await tick()
  assert.equal(f.installs(), 0)
  assert.equal(f.controller.getStatus().state, 'error')
  assert.equal(f.controller.getStatus().message, 'quit failed')
})

test('skip persists across restarts, prevents automatic download, and only affects one version', async t => {
  let saved
  const first = fixture(t, { savePreferences: prefs => { saved = structuredClone(prefs) } })
  await first.controller.check()
  first.controller.skip(first.release.version)
  first.controller.setAutoDownload(true)
  const next = fixture(t, { preferences: saved })
  await next.controller.check()
  assert.equal(next.controller.getStatus().skipped, true)
  assert.equal(next.controller.getStatus().prompt, false)
  assert.equal(next.downloads(), 0)
  const manual = await next.controller.check('manual')
  assert.equal(manual.canDownload, true)
  assert.equal(manual.prompt, false)
  assert.equal(next.downloads(), 0, 'manual checks still wait for consent')
  next.release.version = '26.909.2'
  await next.controller.check()
  await tick()
  assert.equal(next.downloads(), 1, 'a future version respects the saved auto-download preference')
})

test('manual download can recover a skipped version and clears the persisted skip', async t => {
  let saved
  const f = fixture(t, { preferences: { skippedVersion: '26.909.1' }, savePreferences: prefs => { saved = prefs } })
  await f.controller.check('manual')
  await f.controller.download('26.909.1')
  assert.equal(f.downloads(), 1)
  assert.equal(saved.skippedVersion, undefined)
})

test('remind later survives restart, waits 24 hours, and does not suppress a newer version', async t => {
  let now = 1_000_000, saved
  const options = { now: () => now, savePreferences: prefs => { saved = structuredClone(prefs) } }
  const f = fixture(t, options)
  await f.controller.check()
  f.controller.skip(f.release.version)
  const reminder = f.controller.remindLater(f.release.version)
  assert.equal(reminder.remindAt, now + REMIND_LATER_MS)
  assert.equal(saved.skippedVersion, undefined, 'requesting a reminder supersedes a prior skip')
  const restart = fixture(t, { ...options, preferences: saved })
  assert.equal((await restart.controller.check()).prompt, false)
  now += REMIND_LATER_MS - 1
  assert.equal((await restart.controller.check()).prompt, false)
  now++
  assert.equal((await restart.controller.check()).prompt, true)
  const count = restart.controller.getStatus().promptId
  await restart.controller.check()
  assert.equal(restart.controller.getStatus().promptId, count, 'periodic checks do not repeat a visible offer')
  restart.controller.remindLater(restart.release.version)
  restart.release.version = '26.909.2'
  assert.equal((await restart.controller.check()).prompt, true)
})

test('downloaded updates can be reminded later without checking or downloading again', async t => {
  let now = 1_000_000
  const f = fixture(t, { now: () => now })
  await f.controller.check()
  await f.controller.download(f.release.version)
  f.controller.remindLater(f.release.version)
  assert.equal((await f.controller.check()).prompt, false)
  now += REMIND_LATER_MS
  assert.equal((await f.controller.check()).prompt, true)
  assert.equal(f.checks(), 1)
  assert.equal(f.downloads(), 1)
})

test('a manual check joining a background request prevents an unsolicited prompt or download', async t => {
  const f = fixture(t, { preferences: { autoDownload: true } }), result = deferred()
  f.updater.checkForUpdates = () => result.promise
  const background = f.controller.check()
  const manual = f.controller.check('manual')
  assert.equal(background, manual)
  f.updater.emit('update-available', f.release)
  result.resolve({ updateInfo: f.release })
  await manual
  assert.equal(f.controller.getStatus().prompt, false)
  assert.equal(f.downloads(), 0)
})

// 托盘点“检查更新”时窗口可能根本没在眼前：结果只落到托盘菜单的标签上等于没有回执。
test('a tray check opens the update UI right away and keeps it through the result', async t => {
  const f = fixture(t), check = deferred()
  let checks = 0
  f.updater.checkForUpdates = () => { checks++; return check.promise }
  const checking = f.controller.check('reveal')
  assert.equal(f.states.at(-1).state, 'checking')
  assert.equal(f.states.at(-1).prompt, true, '不能等出结果才提醒，点完就要看到弹窗')
  const id = f.states.at(-1).promptId
  f.updater.emit('update-not-available', { version: f.release.version })
  check.resolve({ updateInfo: { version: f.release.version } })
  const latest = await checking
  assert.equal(latest.state, 'none')
  assert.equal(latest.prompt, true, '“已是最新版本”也是回执')
  assert.equal(latest.promptId, id, '同一次检查只打开一次，中途关掉不会被结果顶回来')
  // 已经下载好时不必再联网，但入口照样要把弹窗叫出来
  f.updater.emit('update-available', f.release)
  await f.controller.download(f.release.version)
  const ready = f.controller.getStatus()
  assert.equal(ready.state, 'downloaded')
  await f.controller.check('reveal')
  assert.equal(f.controller.getStatus().state, 'downloaded')
  assert.equal(f.controller.getStatus().prompt, true)
  assert.ok(f.controller.getStatus().promptId > ready.promptId, '重新点过就要重新打开')
  assert.equal(checks, 1, '已经下载好的更新不必为了打开弹窗再联网检查一次')
})

test('failed checks and downloads can retry; checksum failures never become installable', async t => {
  const f = fixture(t)
  const goodCheck = f.updater.checkForUpdates, goodDownload = f.updater.downloadUpdate
  f.updater.checkForUpdates = async () => { throw new Error('offline') }
  assert.equal((await f.controller.check()).message, 'offline')
  assert.equal(f.controller.getStatus().canDownload, false)
  f.updater.checkForUpdates = goodCheck
  await f.controller.check()
  f.updater.downloadUpdate = async () => { throw new Error('checksum mismatch') }
  assert.equal((await f.controller.download(f.release.version)).message, 'checksum mismatch')
  assert.equal(f.controller.getStatus().canDownload, true)
  assert.throws(() => f.controller.install(), /update_not_ready/)
  f.updater.downloadUpdate = goodDownload
  assert.equal((await f.controller.download(f.release.version)).state, 'downloaded')
})

test('persistence failure and stale-version clicks leave the offered update unchanged', async t => {
  const f = fixture(t, { savePreferences: () => { throw new Error('disk full') } })
  await f.controller.check()
  const initial = f.controller.getStatus()
  assert.throws(() => f.controller.skip(f.release.version), /disk full/)
  assert.throws(() => f.controller.remindLater(f.release.version), /disk full/)
  assert.equal(f.controller.getStatus(), initial)
  assert.throws(() => f.controller.skip('old'), /update_not_available/)
  await assert.rejects(f.controller.download('old'), /update_not_available/)
  assert.equal(f.downloads(), 0)
})

test('system packages require explicit install; disposal cancels a queued install', async t => {
  const f = fixture(t, {}, true)
  assert.equal(f.updater.autoInstallOnAppQuit, false)
  assert.equal(f.controller.getStatus().requiresElevation, true)
  await f.controller.check()
  await f.controller.download(f.release.version)
  f.controller.install()
  f.controller.dispose()
  await tick()
  assert.equal(f.installs(), 0)
  assert.equal(f.updater.listenerCount('download-progress'), 0)
})

test('new versions never inherit release notes; malformed preferences use safe defaults', async t => {
  const f = fixture(t)
  await f.controller.check()
  assert.equal(f.controller.getStatus().releaseNotes, f.release.releaseNotes)
  f.updater.emit('update-not-available', { version: '26.909.2' })
  assert.equal(f.controller.getStatus().releaseNotes, undefined)
  assert.equal(f.controller.getStatus().canDownload, false)
  assert.equal(normalizeReleaseNotes([{ version: '26.909.1', note: '- Improved updates' }, { note: '' }]), '## 26.909.1\n\n- Improved updates')
  assert.equal(readUpdatePreferences(null).autoDownload, false)
  assert.equal(readUpdatePreferences({ autoDownload: 'true', remindAt: Infinity }).autoDownload, false)
  assert.equal(readUpdatePreferences({ remindAt: 'tomorrow' }).remindAt, undefined)
})

test('cross-version upgrades show every intervening release in version order and keep that history after download', async t => {
  const f = fixture(t)
  f.updater.currentVersion = { version: '26.911.8' }
  f.release.version = '26.912.1'
  f.release.releaseNotes = [
    { version: '26.911.9', note: 'Ninth release' }, { version: '26.912.1', note: 'Latest release' },
    { version: '26.911.10', note: 'Tenth release' }, { version: '26.911.8', note: 'Already installed' },
    { version: '26.904.2', note: 'Older release' }, { version: '26.913.1', note: 'Future release' },
    { version: '26.911.10', note: 'Duplicate release' }, { version: 'not-a-version', note: 'Invalid release' },
    null, { note: 'Unversioned note' }, { version: '26.911.11', note: '  ' },
  ]
  const expected = '## 26.912.1\n\nLatest release\n\n---\n\n## 26.911.10\n\nTenth release\n\n---\n\n## 26.911.9\n\nNinth release'
  assert.equal((await f.controller.check('manual')).releaseNotes, expected)
  f.updater.emit('update-downloaded', { version: f.release.version })
  assert.equal(f.controller.getStatus().releaseNotes, expected)
  assert.equal(f.controller.getStatus().state, 'downloaded')
})

test('an up-to-date client shows the most recent releases, and legacy single-release feeds remain readable', async t => {
  const f = fixture(t)
  f.updater.currentVersion = { version: f.release.version }
  const history = [
    { version: '26.904.2', note: 'Old release' }, { version: f.release.version, note: 'Current release' },
    { version: '26.905.1', note: 'Fifth' }, { version: '26.906.1', note: 'Fourth' }, { version: '26.907.1', note: 'Third' }, { version: '26.908.1', note: 'Second' },
  ]
  f.updater.emit('update-not-available', { version: f.release.version, releaseNotes: history })
  assert.equal(f.controller.getStatus().state, 'none')
  assert.deepEqual(f.controller.getStatus().releaseNotes.match(/^## .+$/gm), ['## 26.909.1', '## 26.908.1', '## 26.907.1', '## 26.906.1', '## 26.905.1'])
  assert.match(f.controller.getStatus().releaseNotes, /^## 26\.909\.1\n\nCurrent release\n\n---\n\n## 26\.908\.1/)
  assert.equal(normalizeReleaseNotes(' Legacy notes ', { currentVersion: '26.904.2', targetVersion: '26.909.1' }), 'Legacy notes')
  assert.equal(normalizeReleaseNotes(history.slice(0, 2), { currentVersion: '26.912.1', targetVersion: f.release.version }), `## ${f.release.version}\n\nCurrent release\n\n---\n\n## 26.904.2\n\nOld release`)
  assert.equal(normalizeReleaseNotes([{ version: '26.904.2', note: 'Old release' }], { currentVersion: '26.904.2', targetVersion: '26.909.1' }), undefined)
})

test('release history lists every archived release up to the target and survives downloads without notes', async t => {
  const f = fixture(t)
  f.updater.currentVersion = { version: '26.904.2' }
  assert.deepEqual(f.controller.getReleaseHistory(), [])
  f.release.releaseNotes = [
    { version: '26.904.2', note: 'Installed' }, { version: '26.913.1', note: 'Future' }, { version: '26.909.1', note: 'Latest' },
    { version: '26.901.1', note: 'Oldest' }, { version: '26.905.1', note: ' ' }, { version: 'nope', note: 'Invalid' },
  ]
  await f.controller.check('manual')
  const expected = [{ version: '26.909.1', note: 'Latest' }, { version: '26.904.2', note: 'Installed' }, { version: '26.901.1', note: 'Oldest' }]
  assert.deepEqual(f.controller.getReleaseHistory(), expected)
  assert.equal(f.controller.getStatus().releaseNotes, '## 26.909.1\n\nLatest')
  f.updater.emit('update-downloaded', { version: f.release.version })
  assert.deepEqual(f.controller.getReleaseHistory(), expected)
  assert.deepEqual(releaseHistory(' Legacy ', '26.909.1'), [{ version: '26.909.1', note: 'Legacy' }])
})

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
const source = compile('../src/main/updater.ts')
const ipcSource = compile('../src/main/ipc.ts')

test('IPC distinguishes manual checks and persists choices; reminder and interval timers clean up on quit', async () => {
  function setup(packaged, config, env = {}) {
    const handlers = new Map(), lifecycle = new EventEmitter(), emitted = [], timers = [], feeds = []
    const updater = new EventEmitter()
    let prefs = { locale: 'zh-CN' }, cleared = false
    updater.isUpdaterActive = () => true
    updater.setFeedURL = options => feeds.push(options)
    updater.checkForUpdates = async () => { updater.emit('update-available', { version: '26.909.1' }); return { updateInfo: { version: '26.909.1' } } }
    const timer = { unref() {} }
    // IPC 只接受主窗口主 frame；handler 调用统一注入可信事件
    const webContents = { mainFrame: { url: 'app://monkeyai' }, isDestroyed: () => false, send: (_, status) => emitted.push(status) }
    const window = { isDestroyed: () => false, webContents }
    // 渲染进程崩溃后的窗口：BrowserWindow 和 WebContents 都还在，只有主 frame 没了，广播必须跳过它
    const dead = { isDestroyed: () => false, webContents: { mainFrame: { get url() { throw new Error('Render frame was disposed') } }, isDestroyed: () => false, send: () => { throw new Error('sent to a dead renderer') } } }
    const event = { sender: webContents, senderFrame: webContents.mainFrame }
    const electron = { app: { isPackaged: packaged, once: lifecycle.once.bind(lifecycle) }, ipcMain: { handle: (name, handler) => handlers.set(name, (...args) => handler(event, ...args.slice(1))) }, BrowserWindow: { getAllWindows: () => [window, dead], fromWebContents: contents => (contents === webContents ? window : null) }, Notification: { isSupported: () => false } }
    const ipc = { exports: {} }
    new Function('require', 'exports', 'module', ipcSource)(name => name === 'electron' ? electron : require(name), ipc.exports, ipc)
    const dependencies = {
      'node:fs': { existsSync: file => file.endsWith('app-update.yml'), readFileSync: () => config },
      'node:path': require('node:path'),
      electron,
      'electron-updater': { autoUpdater: updater }, 'js-yaml': require('js-yaml'), './update-controller': { createUpdateController, readUpdatePreferences },
      './prefs': { readPrefs: () => prefs, writePrefsPatch: patch => { prefs = { ...prefs, ...patch } } },
      './ipc': ipc.exports,
      '@monkeyai/protocol': require('@monkeyai/protocol'),
    }
    const module = { exports: {} }
    new Function('require', 'exports', 'module', 'process', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', source)(
      name => dependencies[name], module.exports, module, { env, platform: 'darwin', resourcesPath: '/test-resources' },
      (_, delay) => { assert.equal(delay, 4 * 60 * 60 * 1000); return timer },
      value => { assert.equal(value, timer); cleared = true },
      (run, delay) => { const handle = { run, delay, cleared: false, unref() {} }; timers.push(handle); return handle },
      value => { if (value) value.cleared = true },
    )
    const handle = module.exports.setupUpdater()
    return { handlers, lifecycle, emitted, timers, feeds, handle, prefs: () => prefs, cleared: () => cleared }
  }
  // 覆盖的更新地址只接受 HTTPS；回环地址允许 http 供本机联调
  const insecure = setup(true, '', { MONKEYAI_UPDATE_URL: 'http://updates.example.test/mac/arm64' })
  assert.equal(insecure.handlers.get('update:status')().state, 'error')
  assert.match(insecure.handlers.get('update:status')().message, /HTTPS/)
  assert.equal(insecure.feeds.length, 0)
  // 更新源配置有误时拿到的是空实现。托盘和白屏兜底对话框只能按 active 判断能不能给出更新入口：
  // 这里的 state 也是 'error'，但和“检查失败、重试有意义”的 'error' 不是一回事，点了永远不会有反应。
  assert.equal(insecure.handle.active, false)
  insecure.handle.check()
  insecure.handle.download()
  insecure.handle.install()
  assert.equal(insecure.feeds.length, 0, '空实现不能真的去联网')
  for (const url of ['https://user:secret@updates.example.test/mac/arm64', 'ftp://updates.example.test/mac/arm64']) assert.equal(setup(true, '', { MONKEYAI_UPDATE_URL: url }).feeds.length, 0)
  for (const url of ['http://127.0.0.1:8080/mac/arm64', 'http://localhost:8080/mac/arm64', 'http://[::1]:8080/mac/arm64', 'https://updates.example.test/mac/arm64']) {
    const override = setup(true, '', { MONKEYAI_UPDATE_URL: url })
    assert.deepEqual(override.feeds, [{ provider: 'generic', url, useMultipleRangeRequest: false }])
    assert.notEqual(override.handlers.get('update:status')().state, 'error')
    assert.equal(override.handle.active, true)
  }
  const dev = setup(false)
  assert.equal(dev.handlers.get('update:status')().state, 'unsupported')
  assert.equal(dev.handle.active, false)
  assert.throws(() => dev.handlers.get('update:download')(null, '26.909.1'), /update_not_available/)
  dev.handlers.get('update:auto-download')(null, true)
  assert.equal(dev.prefs().updates.autoDownload, true)
  const missing = setup(true, 'provider: generic\nurl: https://updates.monkeyai.example.com/mac/arm64\n')
  assert.equal(missing.handlers.get('update:status')().state, 'unconfigured')
  assert.equal(missing.handle.active, false)
  const live = setup(true, 'provider: generic\nurl: https://updates.example.test/mac/arm64\n')
  assert.equal(live.handle.active, true)
  await tick()
  assert.equal(live.emitted.at(-1).prompt, true)
  live.handlers.get('update:skip')(null, '26.909.1')
  assert.equal(live.prefs().updates.skippedVersion, '26.909.1')
  assert.equal((await live.handlers.get('update:check')()).prompt, false)
  // 托盘的检查入口没有界面可展示结果，提醒必须写进状态，渲染进程读到就能打开弹窗
  live.handle.check()
  assert.equal(live.emitted.at(-1).state, 'checking')
  assert.equal(live.emitted.at(-1).prompt, true)
  await tick()
  assert.equal(live.emitted.at(-1).state, 'available')
  assert.equal(live.emitted.at(-1).prompt, true, '跳过过的版本手动检查回来也要给出回执')
  live.handlers.get('update:remind')(null, '26.909.1')
  assert.ok(live.timers.at(-1).delay > REMIND_LATER_MS - 1000)
  assert.equal(live.prefs().locale, 'zh-CN')
  live.lifecycle.emit('will-quit')
  assert.equal(live.cleared(), true)
  assert.equal(live.timers.at(-1).cleared, true)
})


test('受保护的安装禁用 SDK 退出安装，等待异步结果并报告失败', async t => {
  const gate = deferred()
  let attempts = 0
  const f = fixture(t, { installOnQuit: false, install: async () => { attempts++; await gate.promise } })
  await f.controller.check()
  await f.controller.download('26.909.1')
  assert.equal(f.updater.autoInstallOnAppQuit, false)
  assert.equal(f.controller.getStatus().installOnQuit, false)
  f.controller.install()
  await tick()
  assert.equal(attempts, 1)
  assert.equal(f.controller.getStatus().state, 'installing')
  gate.reject(new Error('signature rejected'))
  await tick()
  assert.equal(f.controller.getStatus().state, 'error')
  assert.deepEqual(f.installCalls, [])
})


test('宿主拒绝安装时保留已下载的状态，条件解除后照常安装', async t => {
  let blocked = ErrorCode.dataMigrationPending
  const f = fixture(t, { canInstall: () => blocked })
  await f.controller.check()
  await f.controller.download(f.release.version)
  assert.throws(() => f.controller.install(), new RegExp(ErrorCode.dataMigrationPending))
  assert.equal(f.controller.getStatus().state, 'downloaded', '拒绝不能把已下载的更新丢掉')
  await tick()
  assert.deepEqual(f.installCalls, [])
  blocked = undefined
  f.controller.install()
  await tick()
  assert.deepEqual(f.installCalls, [[true, true]])
})

const updateTempSource = compile('../src/main/update-temp.ts')

/**
 * Windows 上装配真实的 updater.ts：装在 D 盘、系统临时目录在 C 盘；文件系统、Electron 与 SDK 都是替身。
 * failAfterDownload：SDK 宣布下载完成、挂好退出安装之后又报错（复制 blockmap 失败），界面显示出错
 */
function windowsHost(t, setupOptions, { failAfterDownload = false } = {}) {
  const handlers = new Map(), lifecycle = new EventEmitter(), timers = [], created = [], swept = [], installs = [], dialogs = []
  const env = { TEMP: 'C:\\Users\\Full\\AppData\\Local\\Temp' }
  const updater = new EventEmitter()
  updater.isUpdaterActive = () => true
  updater.checkForUpdates = async () => { updater.emit('update-available', { version: '26.909.1' }); return { updateInfo: { version: '26.909.1' } } }
  updater.downloadUpdate = async () => {
    updater.emit('update-downloaded', { version: '26.909.1', downloadedFile: 'C:\\Users\\Full\\AppData\\Local\\@monkeyaidesktop-updater\\pending\\MonkeyAI-26.909.1-win-x64.exe' })
    if (failAfterDownload) throw new Error('EBUSY: current.blockmap')
    return []
  }
  // 安装器继承此刻的环境：记下启动时的 TMP 与交给它的原值
  updater.quitAndInstall = (...args) => installs.push({ args, temp: env.TMP, restore: env.MONKEYAI_RESTORE_TMP })
  let quits = 0
  const webContents = { mainFrame: { url: 'app://monkeyai' }, isDestroyed: () => false, send() {} }
  const window = { isDestroyed: () => false, webContents }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  const electron = {
    app: { isPackaged: true, once: lifecycle.once.bind(lifecycle), quit: () => { quits++ }, getLocale: () => 'zh-CN', getName: () => 'MonkeyAI', getPath: name => name === 'exe' ? 'D:\\Programs\\MonkeyAI\\MonkeyAI.exe' : `/test-${name}` },
    ipcMain: { handle: (name, handler) => handlers.set(name, (...args) => handler(event, ...args.slice(1))) },
    BrowserWindow: { getAllWindows: () => [window], fromWebContents: contents => (contents === webContents ? window : null) },
    Notification: { isSupported: () => false },
    dialog: { showMessageBox: async options => { dialogs.push(options); return { response: 0 } } },
  }
  const hostProcess = { env, platform: 'win32', resourcesPath: '/test-resources' }
  const ipc = { exports: {} }
  new Function('require', 'exports', 'module', ipcSource)(name => name === 'electron' ? electron : require(name), ipc.exports, ipc)
  const temp = { exports: {} }
  const fs = { mkdirSync: dir => created.push(dir), readdirSync: dir => { swept.push(dir); throw new Error('ENOENT') }, rmdirSync() {}, lstatSync() { throw new Error('ENOENT') } }
  new Function('require', 'exports', 'module', 'process', updateTempSource)(name => name === 'node:fs' ? fs : require(name), temp.exports, temp, hostProcess)
  const dependencies = {
    'node:fs': {
      existsSync: file => file.endsWith('app-update.yml'),
      readFileSync: () => 'provider: generic\nurl: https://updates.example.test/win/x64\n',
      // 卷序列号按盘符给：C 盘与 D 盘不同
      statSync: path => ({ size: 212 * 1024 * 1024, dev: /^d:/i.test(path) ? 4 : 3 }),
      realpathSync: Object.assign(path => path, { native: path => path }),
    },
    'node:path': require('node:path'),
    electron,
    'electron-updater': { autoUpdater: updater }, 'js-yaml': require('js-yaml'), './update-controller': { createUpdateController, readUpdatePreferences },
    './prefs': { readPrefs: () => ({}), writePrefsPatch() {} },
    './ipc': ipc.exports,
    './data-location': { freeSpace: () => 50 * 1024 ** 3 },
    './update-temp': temp.exports,
    '@monkeyai/protocol': require('@monkeyai/protocol'),
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', source)(
    name => dependencies[name], module.exports, module, hostProcess,
    () => ({ unref() {} }), () => {},
    (run, delay) => { const handle = { run, delay, unref() {} }; timers.push(handle); return handle },
    () => {},
  )
  const handle = module.exports.setupUpdater(() => {}, setupOptions)
  t.after(() => lifecycle.emit('will-quit'))
  const downloaded = async () => {
    await tick()
    await handlers.get('update:download')(null, '26.909.1')
    assert.equal(handle.getStatus().state, failAfterDownload ? 'error' : 'downloaded')
  }
  return { updater: module.exports, handle, handlers, lifecycle, sdk: updater, env, installs, created, swept, timers, dialogs, downloaded, quits: () => quits }
}

// 装在 D:\Programs\MonkeyAI：临时目录在旁边，名字不以安装目录开头
const SAME_VOLUME_TEMP = 'D:\\Programs\\_MonkeyAI-update-temp'
const ORIGINAL_TEMP = 'C:\\Users\\Full\\AppData\\Local\\Temp'

test('Windows 主动安装：will-quit 启动安装器前换到安装目录所在卷的临时目录，并把原值交给安装器', async t => {
  const host = windowsHost(t)
  await host.downloaded()
  host.handle.install()
  await tick()
  assert.equal(host.quits(), 1, '先走正常退出，等运行时收尾')
  assert.deepEqual(host.installs, [])
  host.lifecycle.emit('will-quit')
  assert.deepEqual(host.installs, [{ args: [true, true], temp: SAME_VOLUME_TEMP, restore: ORIGINAL_TEMP }])
  assert.deepEqual(host.created, [SAME_VOLUME_TEMP])
  assert.equal(host.env.MONKEYAI_RESTORE_TEMP, ORIGINAL_TEMP)
})

test('Windows 退出时的静默安装按 SDK 的条件换临时目录：界面显示出错、SDK 仍拿着安装包时也换', async t => {
  const quiet = windowsHost(t)
  await quiet.downloaded()
  assert.equal(quiet.sdk.autoInstallOnAppQuit, true)
  quiet.lifecycle.emit('will-quit')
  assert.equal(quiet.env.TMP, SAME_VOLUME_TEMP, 'SDK 在随后的 quit 事件里启动安装器，继承这里的环境')

  const failed = windowsHost(t, undefined, { failAfterDownload: true })
  await failed.downloaded()
  failed.lifecycle.emit('will-quit')
  assert.equal(failed.env.TMP, SAME_VOLUME_TEMP, '复制 blockmap 失败后界面是出错，但 SDK 退出时照样安装')
})

test('Windows 跳过退出安装时不碰环境，并取消已排队的主动安装', async t => {
  const skipped = windowsHost(t)
  await skipped.downloaded()
  skipped.handle.install()
  await tick()
  assert.equal(skipped.quits(), 1)
  // 关机或迁移重启：这次退出不装
  skipped.updater.skipInstallOnQuit()
  assert.equal(skipped.sdk.autoInstallOnAppQuit, false)
  skipped.lifecycle.emit('will-quit')
  assert.deepEqual(skipped.installs, [], '已排队的主动安装被取消')
  assert.equal(skipped.env.TMP, undefined)
  assert.deepEqual(skipped.created, [])
})

test('Windows 为安装发起的退出被页面取消后回到已下载，可以再装', async t => {
  const host = windowsHost(t)
  await host.downloaded()
  host.handle.install()
  await tick()
  assert.equal(host.handle.getStatus().state, 'installing')
  host.handle.quitCancelled()
  assert.equal(host.handle.getStatus().state, 'downloaded', '不再卡在正在安装')
  host.handle.quitCancelled()
  host.handle.install()
  await tick()
  assert.equal(host.quits(), 2, '再点一次照常发起退出')
  host.lifecycle.emit('will-quit')
  assert.equal(host.installs.length, 1)
})

test('Windows 迁移排定时拒绝安装，保留已下载的状态，也不退出；托盘入口用原生对话框说明', async t => {
  let pending = true
  const host = windowsHost(t, { canInstall: () => pending ? ErrorCode.dataMigrationPending : undefined })
  await host.downloaded()
  await assert.rejects(async () => host.handlers.get('update:install')(null), new RegExp(ErrorCode.dataMigrationPending))
  await tick()
  assert.equal(host.handle.getStatus().state, 'downloaded')
  assert.equal(host.quits(), 0)
  host.handle.install()
  await tick()
  assert.equal(host.dialogs.length, 1, '托盘没有界面可展示错误')
  assert.match(host.dialogs[0].message, /下次启动/)
  assert.equal(host.quits(), 0)
  pending = false
  host.handle.install()
  await tick()
  assert.equal(host.quits(), 1)
  assert.equal(host.dialogs.length, 1)
})

test('Windows 启动一分钟后收拾安装目录旁边上次留下的安装器临时目录', async t => {
  const host = windowsHost(t)
  const sweep = host.timers.find(timer => timer.delay === 60_000)
  assert.ok(sweep, '启动时排好收拾')
  sweep.run()
  await tick()
  assert.deepEqual(host.swept, [SAME_VOLUME_TEMP])
})
