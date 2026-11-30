/**
 * [INPUT]: 依赖更新控制器、宿主装配源码、SDK 退出安装钩子与隔离的 Electron、IPC、定时器和偏好存储替身。
 * [OUTPUT]: 验证更新状态、提醒策略、可信入口、安装调度与更新源覆盖配置；宿主拒绝安装时保留已下载的状态；
 *           Windows 稍后安装、退出与会话结束均不自动安装；取消使旧回调失效，宽限期后可重试；
 *           核对两种系统通知和迁移阻止安装的托盘对话框在发出时使用设备语言。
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
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import * as localeModule from '../src/main/locale.ts'
import { updateCopy } from '../src/main/update-copy.ts'
import { runtimeFixture, settleRuntime, updaterFixture } from './fixtures/runtime-supervisor.mjs'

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

test('定制版必须先确认离线源；拒绝后不获取清单或继续下载旧候选', async t => {
  let allowed = false
  const f = fixture(t, { prepareSource: async () => allowed })
  assert.equal((await f.controller.check()).state, 'unconfigured')
  assert.equal(f.checks(), 0)
  allowed = true
  await f.controller.check('manual')
  allowed = false
  await f.controller.download(f.release.version)
  assert.equal(f.checks(), 1)
  assert.equal(f.downloads(), 0)
  assert.equal(f.controller.getStatus().version, undefined)
})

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
  f.updater.checkForUpdates = async () => { checks++; f.updater.emit('update-available', f.release); return { updateInfo: f.release } }
  const downloading = f.controller.download(f.release.version)
  assert.equal(f.controller.download(f.release.version), downloading)
  await tick()
  f.updater.emit('download-progress', { percent: 42.5, transferred: 425, total: 1000, bytesPerSecond: 100 })
  assert.equal(f.controller.getStatus().progress.percent, 42.5)
  assert.equal(f.controller.getStatus().releaseNotes, f.release.releaseNotes)
  await f.controller.check()
  assert.equal(checks, 2)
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
    pending[0]()
    assert.deepEqual(f.installCalls, dispose ? [] : [[true, true]])
  }
})

test('取消安装后可重试，旧的调度和安装回调不能借新请求启动安装器', async t => {
  for (const scheduled of [false, true]) {
    const pending = []
    const f = fixture(t, { scheduleInstall: install => pending.push(install) })
    await f.controller.check()
    await f.controller.download(f.release.version)
    f.controller.install()
    if (scheduled) await tick()
    f.controller.cancelInstall()
    assert.equal(f.controller.getStatus().state, 'downloaded')
    f.controller.install()
    await tick()
    assert.equal(pending.length, scheduled ? 2 : 1)
    if (scheduled) pending[0]()
    assert.equal(f.installs(), 0)
    pending.at(-1)()
    pending.at(-1)()
    assert.equal(f.installs(), 1)
  }
})

test('安装前置条件在调度前和执行前重新检查，阻止后仍可重试', async t => {
  for (const scheduled of [false, true]) {
    let blocked
    const pending = []
    const f = fixture(t, { canInstall: () => blocked, scheduleInstall: install => pending.push(install) })
    await f.controller.check()
    await f.controller.download(f.release.version)
    f.controller.install()
    if (scheduled) await tick()
    blocked = ErrorCode.updateSessionEnding
    await tick()
    if (scheduled) pending[0]()
    assert.equal(f.installs(), 0)
    assert.equal(f.controller.getStatus().state, 'downloaded')
    blocked = undefined
    f.controller.install()
    await tick()
    pending.at(-1)()
    assert.equal(f.installs(), 1)
  }
})

test('缓存恢复期间不允许并行下载，手动检查不额外弹窗或改写稍后选择', async t => {
  const restoring = deferred()
  const prefs = { autoDownload: false, remindVersion: '26.909.1', remindAt: Date.now() + REMIND_LATER_MS }
  const f = fixture(t, {
    preferences: prefs,
    savePreferences: () => assert.fail('缓存恢复不能改写偏好'),
    restoreDownloadedUpdate: async () => {
      await restoring.promise
      f.updater.emit('update-downloaded', f.release)
    },
  })
  const check = f.controller.check()
  await tick()
  assert.equal(f.controller.getStatus().state, 'checking')
  await assert.rejects(f.controller.download(f.release.version), /update_not_available/)
  assert.equal(f.controller.check('manual'), check)
  restoring.resolve()
  const status = await check
  assert.equal(status.state, 'downloaded')
  assert.equal(status.prompt, false)
  assert.equal(status.remindAt, prefs.remindAt)
  assert.equal(f.downloads(), 0)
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

test('downloaded updates keep checking while reminders never download the same package again', async t => {
  let now = 1_000_000
  const f = fixture(t, { now: () => now })
  await f.controller.check()
  await f.controller.download(f.release.version)
  f.controller.remindLater(f.release.version)
  assert.equal((await f.controller.check()).prompt, false)
  now += REMIND_LATER_MS
  assert.equal((await f.controller.check()).prompt, true)
  assert.equal(f.checks(), 4)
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
  // 已经下载好时仍检查索引，同一安装包保留就绪状态。
  f.updater.checkForUpdates = async () => { checks++; f.updater.emit('update-available', f.release); return { updateInfo: f.release } }
  f.updater.emit('update-available', f.release)
  await f.controller.download(f.release.version)
  const ready = f.controller.getStatus()
  assert.equal(ready.state, 'downloaded')
  await f.controller.check('reveal')
  assert.equal(f.controller.getStatus().state, 'downloaded')
  assert.equal(f.controller.getStatus().prompt, true)
  assert.ok(f.controller.getStatus().promptId > ready.promptId, '重新点过就要重新打开')
  assert.equal(checks, 3, '下载前与待安装时均刷新索引')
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
  const f = fixture(t, { installOnQuit: true }, true)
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
const { BaseUpdater } = require('electron-updater/out/BaseUpdater')
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
const source = compile('../src/main/updater.ts')
const ipcSource = compile('../src/main/ipc.ts')

test('IPC distinguishes manual checks and persists choices; reminder and interval timers clean up on quit', async () => {
  function setup(packaged, config, env = {}, pinned = null) {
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
      './windows-updater': {},
      './locale': localeModule, './update-copy': { updateCopy },
      './mac-updater': { MacUpdater: class { constructor() { return updater } } },
      './prefs': { readPrefs: () => prefs, writePrefsPatch: patch => { prefs = { ...prefs, ...patch } } },
      './ipc': ipc.exports,
      '@monkeyai/protocol': require('@monkeyai/protocol'),
    }
    const module = { exports: {} }
    new Function('require', 'exports', 'module', 'process', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', '__MONKEYAI_CLIENT_FEED__', source)(
      name => dependencies[name], module.exports, module, { env, platform: 'darwin', resourcesPath: '/test-resources' },
      (_, delay) => { assert.equal(delay, 4 * 60 * 60 * 1000); return timer },
      value => { assert.equal(value, timer); cleared = true },
      (run, delay) => { const handle = { run, delay, cleared: false, unref() {} }; timers.push(handle); return handle },
      value => { if (value) value.cleared = true },
      pinned,
    )
    const handle = module.exports.setupUpdater()
    return { handlers, lifecycle, emitted, timers, feeds, handle, prefs: () => prefs, cleared: () => cleared }
  }
  // 覆盖的更新地址只接受 HTTPS；回环地址允许 http 供本机联调
  const env = { MONKEYAI_UPDATE_URL: 'https://repo.test/win/x64/' }
  const config = 'provider: generic\nurl: https://repo.test/win/x64/'
  const disabled = setup(true, config, env, '')
  assert.equal(disabled.handlers.get('update:check')().state, 'unconfigured')
  assert.deepEqual(disabled.feeds, [])
  assert.deepEqual(disabled.timers, [])
  assert.equal(setup(true, config, env, 'https://customer.test/mac/arm64/').feeds[0].url, 'https://customer.test/mac/arm64/')
  const insecure = setup(true, '', { MONKEYAI_UPDATE_URL: 'http://updates.example.test/mac/arm64' })
  assert.equal(insecure.handlers.get('update:status')().state, 'error')
  assert.equal(insecure.handlers.get('update:status')().message, ErrorCode.invalidUpdateSource)
  assert.equal(insecure.feeds.length, 0)
  // 更新源配置有误时拿到的是空实现。托盘和白屏兜底对话框只能按 active 判断能不能给出更新入口：
  // 这里的 state 也是 'error'，但和“检查失败、重试有意义”的 'error' 不是一回事，点了永远不会有反应。
  assert.equal(insecure.handle.active, false)
  insecure.handle.check()
  insecure.handle.download()
  insecure.handle.install()
  assert.equal(insecure.feeds.length, 0, '空实现不能真的去联网')
  for (const url of ['https://user:secret@updates.example.test/mac/arm64', 'ftp://updates.example.test/mac/arm64', 'invalid url']) {
    const rejected = setup(true, '', { MONKEYAI_UPDATE_URL: url })
    assert.equal(rejected.handlers.get('update:status')().message, ErrorCode.invalidUpdateSource)
    assert.equal(rejected.feeds.length, 0)
  }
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
  assert.equal(live.emitted.at(-1).installOnQuit, false, 'macOS 下载不能提前交给系统安装')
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
  // 登录服务器切换只改 generic feed；null 恢复 app-update.yml 的构建内置源。
  live.handle.setServerFeed('https://server.test/desktop/win/x64/')
  assert.equal(live.feeds.at(-1).url, 'https://server.test/desktop/win/x64/')
  live.handle.setServerFeed(null)
  assert.equal(live.feeds.at(-1).url, 'https://updates.example.test/mac/arm64')
  // 显式非法配置清掉旧候选并让界面看到错误，而不是继续用上一台服务器的源。
  live.handle.reportSourceError('desktop 更新地址必须是 HTTPS')
  assert.equal(live.handle.getStatus().state, 'error')
  live.lifecycle.emit('will-quit')
  assert.equal(live.cleared(), true)
  assert.equal(live.timers.at(-1).cleared, true)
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

/**
 * Windows 上装配真实的 updater.ts 与 SDK 退出安装钩子；网络、安装进程与 Electron 用替身，定时器由测试触发。
 */
function windowsHost(t, setupOptions, preferences = {}, cache = { downloaded: false }, initialLocale) {
  const handlers = new Map(), lifecycle = new EventEmitter(), timers = [], installs = [], dialogs = [], notifications = []
  let prefs = { updates: structuredClone(preferences), locale: initialLocale }
  const updater = new EventEmitter()
  updater._logger = { info() {} }
  updater.app = { onQuit: listener => lifecycle.once('quit', (_event, code) => listener(code)) }
  updater.install = (...args) => { installs.push(args); return true }
  updater.isUpdaterActive = () => true
  updater.checkForUpdates = async () => { updater.emit('update-available', { version: '26.909.1' }); return { updateInfo: { version: '26.909.1' } } }
  updater.downloadUpdate = async () => {
    cache.downloaded = true
    updater.emit('update-downloaded', { version: '26.909.1', downloadedFile: 'C:\\Users\\Full\\AppData\\Local\\@monkeyaidesktop-updater\\pending\\MonkeyAI-26.909.1-win-x64.exe' })
    BaseUpdater.prototype.addQuitHandler.call(updater)
    return []
  }
  updater.restoreDownloadedUpdate = async () => {
    if (cache.downloaded) updater.emit('update-downloaded', { version: '26.909.1' })
  }
  updater.quitAndInstall = (...args) => { updater.quitAndInstallCalled = true; return updater.install(...args) }
  let quits = 0
  const webContents = { mainFrame: { url: 'app://monkeyai' }, isDestroyed: () => false, send() {} }
  const window = { isDestroyed: () => false, isFocused: () => false, webContents }
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  const electron = {
    app: { isPackaged: true, once: lifecycle.once.bind(lifecycle), quit: () => { quits++ }, getLocale: () => 'zh-CN' },
    ipcMain: { handle: (name, handler) => handlers.set(name, (...args) => handler(event, ...args.slice(1))) },
    BrowserWindow: { getAllWindows: () => [window], fromWebContents: contents => (contents === webContents ? window : null) },
    Notification: class extends EventEmitter {
      static isSupported() { return true }
      constructor(options) { super(); this.options = options }
      show() { notifications.push(this.options) }
    },
    dialog: { showMessageBox: async options => { dialogs.push(options); return { response: 0 } } },
  }
  const hostProcess = { env: {}, platform: 'win32', resourcesPath: '/test-resources' }
  const ipc = { exports: {} }
  new Function('require', 'exports', 'module', ipcSource)(name => name === 'electron' ? electron : require(name), ipc.exports, ipc)
  const dependencies = {
    'node:fs': {
      existsSync: file => file.endsWith('app-update.yml'),
      readFileSync: () => 'provider: generic\nurl: https://updates.example.test/win/x64\n',
    },
    'node:path': require('node:path'),
    electron,
    'electron-updater': { autoUpdater: updater }, 'js-yaml': require('js-yaml'), './update-controller': { createUpdateController, readUpdatePreferences },
    './windows-updater': { WindowsUpdater: class { constructor() { return updater } } },
    './mac-updater': {},
    './prefs': { readPrefs: () => prefs, writePrefsPatch: patch => { prefs = { ...prefs, ...patch } } },
    './ipc': ipc.exports,
    './locale': localeModule, './update-copy': { updateCopy },
    '@monkeyai/protocol': require('@monkeyai/protocol'),
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', source)(
    name => dependencies[name], module.exports, module, hostProcess,
    () => ({ unref() {} }), () => {},
    (run, delay) => { const handle = { run, delay, unref() {} }; timers.push(handle); return handle },
    handle => { const index = timers.indexOf(handle); if (index >= 0) timers.splice(index, 1) },
  )
  const handle = module.exports.setupUpdater(() => {}, setupOptions)
  t.after(() => lifecycle.emit('will-quit'))
  const downloaded = async () => {
    await tick()
    if (handle.getStatus().state !== 'downloaded') await handlers.get('update:download')(null, '26.909.1')
    assert.equal(handle.getStatus().state, 'downloaded')
  }
  // 会话结束后的恢复定时器
  const graceTimer = () => timers.find(timer => timer.delay === module.exports.SESSION_END_GRACE_MS)
  const exit = () => { lifecycle.emit('will-quit'); lifecycle.emit('quit', {}, 0) }
  return { updater: module.exports, handle, handlers, lifecycle, sdk: updater, installs, timers, dialogs, downloaded, graceTimer, exit, cache, prefs: () => prefs.updates, quits: () => quits,
    notifications, selectLocale: value => { prefs.locale = value } }
}

test('后台发行与下载通知、迁移阻止安装的原生对话框均使用动作发生时的设备语言', async t => {
  const version = '26.909.1'
  const offers = new Set(), downloaded = new Set(), dialogMessages = new Set()
  for (const [index, { value: initial }] of DESKTOP_LOCALES.entries()) {
    const host = windowsHost(t, { canInstall: () => ErrorCode.dataMigrationPending }, {}, { downloaded: false }, initial)
    await tick()
    const offer = host.notifications.at(-1)
    assert.equal(offer.body, updateCopy[initial].available(version))
    assert.equal(offer.title, updateCopy[initial].title(localeModule.productName(initial)))
    offers.add(offer.body)
    const next = DESKTOP_LOCALES[(index + 1) % DESKTOP_LOCALES.length].value
    host.selectLocale(next)
    await host.downloaded()
    assert.deepEqual(host.notifications.at(-1), { title: updateCopy[next].title(localeModule.productName(next)), body: updateCopy[next].downloaded(version) })
    downloaded.add(host.notifications.at(-1).body)
    host.selectLocale(initial)
    host.handle.install()
    assert.equal(host.dialogs.length, 1)
    const dialog = host.dialogs[0]
    assert.equal(dialog.message, updateCopy[initial].locationChange)
    assert.equal(dialog.detail, updateCopy[initial].installAfterChange)
    assert.deepEqual(dialog.buttons, [updateCopy[initial].ok])
    dialogMessages.add(dialog.message)
    assert.deepEqual(host.installs, [])
    assert.equal(host.quits(), 0)
  }
  for (const messages of [offers, downloaded, dialogMessages]) assert.equal(messages.size, DESKTOP_LOCALES.length)
})

for (const autoDownload of [false, true]) {
  test(`Windows ${autoDownload ? '自动' : '手动'}下载后选择稍后：正常退出不安装，重新打开后仍须明确确认`, async t => {
    const host = windowsHost(t, undefined, { autoDownload })
    await host.downloaded()
    host.handlers.get('update:remind')(null, '26.909.1')
    assert.equal(host.handle.getStatus().state, 'downloaded')
    assert.equal(host.handle.getStatus().prompt, false)
    assert.equal(host.quits(), 0)
    host.exit()
    assert.deepEqual(host.installs, [], 'SDK 的正常退出钩子不能启动安装器')
    assert.equal(host.handle.getStatus().installOnQuit, false, '界面不能提示退出时安装')
    assert.equal(host.handle.getStatus().requiresElevation, false, '手动安装策略不能伪装成需要提权')

    const restarted = windowsHost(t, undefined, host.prefs(), host.cache)
    await tick()
    assert.equal(restarted.sdk.autoInstallOnAppQuit, false)
    assert.equal(restarted.handle.getStatus().prompt, false, '重启后仍保留稍后提醒的选择')
    assert.equal(restarted.handle.getStatus().state, 'downloaded', '重启自动恢复缓存，无需再点下载')
    assert.deepEqual(restarted.installs, [])
    restarted.handlers.get('update:install')(null)
    restarted.handle.install()
    await tick()
    assert.equal(restarted.quits(), 1, '明确安装只安排一次退出')
    assert.deepEqual(restarted.installs, [], '安装等待宿主收尾')
    restarted.exit()
    assert.deepEqual(restarted.installs, [[true, true]], '只启动一次安装器，并在装完后打开应用')
  })
}

test('Windows 稍后安装后关机，不启动安装器', async t => {
  const host = windowsHost(t)
  await host.downloaded()
  host.handlers.get('update:remind')(null, '26.909.1')
  host.updater.sessionEnding()
  host.exit()
  assert.deepEqual(host.installs, [])
  assert.equal(host.sdk.autoInstallOnAppQuit, false)
})

test('Windows 会话结束：安装入队前后均能取消，退出不安装；关机取消后可重试', async t => {
  for (const scheduled of [false, true]) {
    for (const retry of [false, true]) {
      const host = windowsHost(t)
      await host.downloaded()
      host.handle.install()
      if (scheduled) await tick()
      host.updater.sessionEnding()
      assert.equal(host.handle.getStatus().state, 'downloaded')
      await tick()
      assert.equal(host.quits(), scheduled ? 1 : 0)
      if (retry) {
        host.graceTimer().run()
        host.handle.install()
        await tick()
      }
      host.exit()
      assert.deepEqual(host.installs, retry ? [[true, true]] : [])
      assert.equal(host.sdk.autoInstallOnAppQuit, false)
    }
  }
})

test('Windows 会话结束后拒绝安装、保留已下载的状态；过了宽限期只恢复主动安装', async t => {
  const host = windowsHost(t)
  await host.downloaded()
  assert.equal(host.sdk.autoInstallOnAppQuit, false)
  host.updater.sessionEnding()
  await assert.rejects(async () => host.handlers.get('update:install')(null), new RegExp(ErrorCode.updateSessionEnding))
  assert.equal(host.handle.getStatus().state, 'downloaded')
  assert.equal(host.quits(), 0)
  // 托盘入口：会话正在结束，不弹说明
  host.handle.install()
  await tick()
  assert.deepEqual(host.dialogs, [])
  // 重复的会话结束通知只排一个恢复
  host.updater.sessionEnding()
  assert.equal(host.timers.filter(timer => timer.delay === host.updater.SESSION_END_GRACE_MS).length, 1)
  host.graceTimer().run()
  assert.equal(host.sdk.autoInstallOnAppQuit, false, '会话没有结束：仍须明确点击安装')
  host.handle.install()
  await tick()
  assert.equal(host.quits(), 1)
  host.lifecycle.emit('will-quit')
  assert.deepEqual(host.installs, [[true, true]])
})

test('迁移数据位置的重启关掉的退出安装，不被会话结束后的恢复打开', async t => {
  const host = windowsHost(t)
  await host.downloaded()
  host.updater.sessionEnding()
  host.updater.skipInstallOnQuit()
  host.graceTimer().run()
  assert.equal(host.sdk.autoInstallOnAppQuit, false)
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

for (const explicit of [true, false]) {
  test(`Windows ${explicit ? 'restart update waits for runtime cleanup' : 'normal quit never launches NSIS'}`, { timeout: 5_000 }, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const f = runtimeFixture(t, { platform: 'win32', exitOnStop: false })
    await f.runtime.syncRuntimeToAccount()
    f.children[0].ready()
    const update = updaterFixture(t, f)
    await settleRuntime()
    update.host.download()
    await settleRuntime()
    assert.equal(update.host.getStatus().state, 'downloaded')
    if (explicit) { update.host.install(); update.host.install() }
    else update.quit()
    await settleRuntime()
    assert.equal(f.children[0].stdin.ended, true)
    update.quit()
    await f.runtime.syncRuntimeToAccount()
    t.mock.timers.tick(5_000)
    await settleRuntime()
    assert.equal(update.exited(), false)
    assert.deepEqual(update.launches, [], 'runtime 仍在收尾，NSIS 不能提前启动或触发自动安装')
    assert.equal(f.children.length, 1)
    f.children[0].crash(0)
    await settleRuntime()
    assert.equal(update.exited(), true)
    assert.deepEqual(update.launches, explicit ? [{
      file: '/test-cache/update.exe',
      args: ['--updated', '/S', '--force-run'],
      runtimeExitCode: 0,
    }] : [], '显式更新只安装一次并重新打开；普通退出不安装')
  })
}
