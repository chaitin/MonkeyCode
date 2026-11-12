/**
 * [INPUT]: 依赖更新控制器与可切换发行索引、延迟检查及下载的 SDK 替身。
 * [OUTPUT]: 验证下载前追新、待安装换版、安装复检独占与等待状态、取消停止后续检查、偏好失败及断网提醒。
 * [POS]: 更新跨版本回归；真实 SDK 缓存替换由 updater-http-smoke.mjs 验证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createUpdateController, REMIND_LATER_MS } from '../src/main/update-controller.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const release = version => ({ version, files: [{ url: `${version}.exe`, sha512: version }], releaseNotes: `Notes ${version}` })
function fixture(t, options = {}) {
  const updater = new EventEmitter(), downloads = [], installs = []
  let feed = release('26.909.1'), target, checks = 0
  updater.checkForUpdates = async () => {
    checks++
    updater.emit('checking-for-update')
    target = structuredClone(feed)
    updater.emit('update-available', target)
    return { updateInfo: target, isUpdateAvailable: true }
  }
  updater.downloadUpdate = async () => {
    downloads.push(target.version)
    updater.emit('update-downloaded', structuredClone(target))
    return []
  }
  updater.quitAndInstall = () => installs.push(downloads.at(-1))
  const controller = createUpdateController(updater, () => {}, false, options)
  t.after(() => controller.dispose())
  return { updater, controller, downloads, installs, checks: () => checks, setFeed: next => { feed = next } }
}

test('点击旧版本的下载按钮时重新读取索引，只下载新版本，并合并重复点击', async t => {
  const f = fixture(t)
  await f.controller.check('manual')
  f.setFeed(release('26.909.2'))
  const first = f.controller.download('26.909.1')
  assert.equal(f.controller.download('26.909.1'), first)
  const result = await first
  assert.equal(result.version, '26.909.2')
  assert.equal(result.releaseNotes, 'Notes 26.909.2')
  assert.equal(result.state, 'downloaded')
  assert.deepEqual(f.downloads, ['26.909.2'])
  assert.equal(f.checks(), 2)
})

for (const autoDownload of [false, true]) {
  test(`${autoDownload ? '自动' : '手动'}下载后稍后安装，检查发现新版可直接更新目标`, async t => {
    const f = fixture(t, { preferences: { autoDownload } })
    await f.controller.check('manual')
    await f.controller.download('26.909.1')
    f.controller.remindLater('26.909.1')
    f.setFeed(release('26.909.2'))
    await f.controller.check()
    await tick()
    assert.equal(f.controller.getStatus().version, '26.909.2')
    assert.equal(f.controller.getStatus().remindAt, undefined)
    assert.deepEqual(f.installs, [])
    if (!autoDownload) {
      assert.equal(f.controller.getStatus().state, 'available')
      assert.equal(f.updater.autoInstallOnAppQuit, false, '新版尚未下载，退出不能安装旧包')
      assert.throws(() => f.controller.install(), /update_not_ready/)
      await f.controller.download('26.909.2')
    }
    assert.deepEqual(f.downloads, ['26.909.1', '26.909.2'])
    assert.equal(f.controller.getStatus().state, 'downloaded')
    f.controller.install()
    await tick()
    assert.deepEqual(f.installs, ['26.909.2'])
  })
}

test('立即安装前发现新版，不启动旧安装器；新版下载后只安装一次', async t => {
  const f = fixture(t)
  await f.controller.check()
  await f.controller.download('26.909.1')
  f.setFeed(release('26.909.2'))
  f.controller.install()
  f.controller.install()
  await tick()
  assert.deepEqual(f.installs, [])
  assert.equal(f.controller.getStatus().state, 'available')
  assert.equal(f.controller.getStatus().version, '26.909.2')
  assert.equal(f.controller.getStatus().prompt, true)
  assert.equal(f.controller.getStatus().installPending, false)
  assert.equal(f.controller.getStatus().canDownload, true)
  await f.controller.download('26.909.2')
  f.controller.install()
  await tick()
  assert.deepEqual(f.installs, ['26.909.2'])
})

test('同一包只更新发行说明；同版本更换摘要必须重新下载', async t => {
  const f = fixture(t)
  await f.controller.check()
  await f.controller.download('26.909.1')
  f.controller.remindLater('26.909.1')
  const remindAt = f.controller.getStatus().remindAt
  f.setFeed({ ...release('26.909.1'), releaseNotes: 'Revised notes' })
  let result = await f.controller.check()
  assert.equal(result.state, 'downloaded')
  assert.equal(result.releaseNotes, 'Revised notes')
  assert.equal(result.remindAt, remindAt)
  assert.equal(result.prompt, false)
  assert.equal(f.downloads.length, 1)
  f.setFeed({ ...release('26.909.1'), files: [{ url: 'replaced.exe', sha512: 'replaced' }] })
  result = await f.controller.check('manual')
  assert.equal(result.state, 'available')
  assert.equal(f.updater.autoInstallOnAppQuit, false)
  assert.throws(() => f.controller.install(), /update_not_ready/)
})

test('下载前检查失败不下载旧目标；已下载的包在断网后仍可安装', async t => {
  const f = fixture(t)
  await f.controller.check()
  const check = f.updater.checkForUpdates
  const offline = async () => { f.updater.emit('error', new Error('offline')); throw new Error('offline') }
  f.updater.checkForUpdates = offline
  assert.equal((await f.controller.download('26.909.1')).state, 'error')
  assert.deepEqual(f.downloads, [])
  f.updater.checkForUpdates = check
  await f.controller.check()
  await f.controller.download('26.909.1')
  f.updater.checkForUpdates = offline
  assert.equal((await f.controller.check()).state, 'downloaded')
  f.controller.install()
  await tick()
  assert.deepEqual(f.installs, ['26.909.1'])
})

test('已知新版下载失败后不能安装旧包，重试仍下载新版', async t => {
  const f = fixture(t)
  await f.controller.check()
  await f.controller.download('26.909.1')
  f.setFeed(release('26.909.2'))
  await f.controller.check()
  const download = f.updater.downloadUpdate
  f.updater.downloadUpdate = async () => { throw new Error('checksum mismatch') }
  assert.equal((await f.controller.download('26.909.2')).state, 'error')
  assert.equal(f.controller.getStatus().version, '26.909.2')
  assert.equal(f.updater.autoInstallOnAppQuit, false)
  assert.throws(() => f.controller.install(), /update_not_ready/)
  f.updater.downloadUpdate = download
  await f.controller.download('26.909.2')
  assert.equal(f.controller.getStatus().state, 'downloaded')
})

test('下载期间不并行检查；下载完成后的安装复检能发现期间发布的新版本', async t => {
  const f = fixture(t), waiting = deferred()
  await f.controller.check()
  const download = f.updater.downloadUpdate
  f.updater.downloadUpdate = async () => { await waiting.promise; return download() }
  const pending = f.controller.download('26.909.1')
  await tick()
  f.setFeed(release('26.909.2'))
  await f.controller.check('manual')
  assert.equal(f.checks(), 2)
  waiting.resolve()
  await pending
  f.controller.install()
  await tick()
  assert.deepEqual(f.installs, [])
  assert.equal(f.controller.getStatus().version, '26.909.2')
})

test('安装复检期间取消请求，新版结果不能重启已取消的安装', async t => {
  const f = fixture(t), waiting = deferred()
  await f.controller.check()
  await f.controller.download('26.909.1')
  const check = f.updater.checkForUpdates
  f.updater.checkForUpdates = async () => { await waiting.promise; return check() }
  f.controller.install()
  await tick()
  assert.equal(f.controller.getStatus().installPending, true)
  f.controller.cancelInstall()
  assert.equal(f.controller.getStatus().installPending, false)
  f.setFeed(release('26.909.2'))
  waiting.resolve()
  await tick()
  assert.deepEqual(f.installs, [])
  assert.equal(f.controller.getStatus().version, '26.909.2')
  assert.equal(f.controller.getStatus().state, 'available')
})

for (const failHandoff of [false, true]) {
  test(`就绪事件早于原生交接完成时，安装等待交接${failHandoff ? '失败后拒绝旧包' : '完成后再复检'}`, async t => {
    const f = fixture(t), waiting = deferred()
    await f.controller.check()
    const download = f.updater.downloadUpdate
    f.updater.downloadUpdate = async () => {
      await download()
      await waiting.promise
      if (failHandoff) throw new Error('native preparation failed')
      return []
    }
    const downloading = f.controller.download('26.909.1')
    await tick()
    assert.equal(f.controller.getStatus().state, 'downloaded')
    f.controller.install()
    await tick()
    assert.equal(f.checks(), 2)
    assert.deepEqual(f.installs, [])
    if (!failHandoff) f.setFeed(release('26.909.2'))
    waiting.resolve()
    await downloading
    await tick()
    assert.deepEqual(f.installs, [])
    assert.equal(f.controller.getStatus().state, 'available')
    assert.equal(f.controller.getStatus().version, failHandoff ? '26.909.1' : '26.909.2')
  })
}

test('销毁期间到达的检查结果不得触发缓存恢复或自动下载', async t => {
  let restores = 0
  const f = fixture(t, { preferences: { autoDownload: true }, restoreDownloadedUpdate: async () => { restores++ } })
  const waiting = deferred(), check = f.updater.checkForUpdates
  f.updater.checkForUpdates = async () => { await waiting.promise; return check() }
  const pending = f.controller.check()
  f.controller.dispose()
  waiting.resolve()
  await pending
  assert.equal(restores, 0)
  assert.deepEqual(f.downloads, [])
})

test('安装复检完成后，后台检查不能吞掉已经确认的安装请求', async t => {
  const f = fixture(t), laterCheck = deferred()
  await f.controller.check()
  await f.controller.download('26.909.1')
  f.controller.install()
  // 等待安装复检结束，但安装仍在 setImmediate 队列中。
  await f.controller.check('manual')
  const check = f.updater.checkForUpdates
  f.updater.checkForUpdates = async () => { await laterCheck.promise; return check() }
  const background = f.controller.check()
  await tick()
  laterCheck.resolve()
  await background
  await tick()
  assert.deepEqual(f.installs, ['26.909.1'])
})

test('已下载更新的稍后提醒到期后，即使断网也会提醒安装', async t => {
  let now = 1000
  const f = fixture(t, { now: () => now })
  await f.controller.check()
  await f.controller.download('26.909.1')
  f.controller.remindLater('26.909.1')
  now += REMIND_LATER_MS
  f.updater.checkForUpdates = async () => { throw new Error('offline') }
  const status = await f.controller.check()
  assert.equal(status.state, 'downloaded')
  assert.equal(status.prompt, true)
  assert.deepEqual(f.downloads, ['26.909.1'])
})

test('等待下载交接期间取消安装，交接完成后不再发起该请求的复检', async t => {
  const f = fixture(t), handoff = deferred()
  await f.controller.check()
  const download = f.updater.downloadUpdate
  f.updater.downloadUpdate = async () => { await download(); await handoff.promise; return [] }
  const downloading = f.controller.download('26.909.1')
  await tick()
  f.controller.install()
  assert.equal(f.controller.getStatus().installPending, true, '等待下载交接时也必须禁用界面操作')
  assert.throws(() => f.controller.remindLater('26.909.1'), /update_not_available/)
  f.controller.cancelInstall()
  assert.equal(f.controller.getStatus().installPending, false)
  handoff.resolve()
  await downloading
  await tick()
  assert.equal(f.checks(), 2)
  assert.deepEqual(f.installs, [])
})

test('安装等待状态从复检持续到宿主调度，启动安装后由 installing 状态接替', async t => {
  let scheduled
  const f = fixture(t, { scheduleInstall: install => { scheduled = install } })
  const waiting = deferred()
  await f.controller.check()
  await f.controller.download('26.909.1')
  const check = f.updater.checkForUpdates
  f.updater.checkForUpdates = async () => { await waiting.promise; return check() }
  f.controller.install()
  assert.equal(f.controller.getStatus().state, 'checking')
  assert.equal(f.controller.getStatus().installPending, true)
  waiting.resolve()
  await tick()
  assert.equal(f.controller.getStatus().state, 'installing')
  assert.equal(f.controller.getStatus().installPending, true)
  assert.deepEqual(f.installs, [])
  scheduled()
  assert.deepEqual(f.installs, ['26.909.1'])
  assert.equal(f.controller.getStatus().installPending, false)
  assert.equal(f.controller.getStatus().state, 'installing')
})

test('自动下载保存偏好失败时返回错误状态，不泄漏检查 Promise 的拒绝', async t => {
  const f = fixture(t, { preferences: { autoDownload: true }, savePreferences: () => { throw new Error('disk full') } })
  const status = await f.controller.check()
  assert.equal(status.state, 'error')
  assert.equal(status.message, 'disk full')
  assert.deepEqual(f.downloads, [])
})

test('手动下载保存偏好失败时仍返回 Promise 与可重试状态，恢复后可以下载', async t => {
  let diskFull = true
  const f = fixture(t, { savePreferences: () => { if (diskFull) throw new Error('disk full') } })
  await f.controller.check('manual')
  const pending = f.controller.download('26.909.1')
  assert.ok(pending instanceof Promise)
  assert.equal((await pending).state, 'error')
  assert.equal(f.controller.getStatus().canDownload, true)
  assert.deepEqual(f.downloads, [])
  diskFull = false
  assert.equal((await f.controller.download('26.909.1')).state, 'downloaded')
})

test('安装复检发现新版但自动下载偏好写入失败时，反馈错误而不启动旧安装器', async t => {
  let diskFull = false
  const f = fixture(t, { preferences: { autoDownload: true }, savePreferences: () => { if (diskFull) throw new Error('disk full') } })
  await f.controller.check('manual')
  await f.controller.download('26.909.1')
  f.setFeed(release('26.909.2'))
  diskFull = true
  f.controller.install()
  await tick()
  assert.equal(f.controller.getStatus().state, 'error')
  assert.equal(f.controller.getStatus().message, 'disk full')
  assert.deepEqual(f.installs, [])
})

for (const downloaded of [false, true]) {
  test(`更新源撤回更新后，${downloaded ? '已经下载' : '尚未下载'}的旧目标均不能继续安装`, async t => {
    const f = fixture(t)
    await f.controller.check()
    if (downloaded) await f.controller.download('26.909.1')
    f.updater.checkForUpdates = async () => {
      const info = release('26.909.0')
      f.updater.emit('update-not-available', info)
      return { updateInfo: info, isUpdateAvailable: false }
    }
    if (downloaded) f.controller.install()
    else await f.controller.download('26.909.1')
    await tick()
    assert.equal(f.controller.getStatus().state, 'none')
    assert.equal(f.updater.autoInstallOnAppQuit, false)
    assert.deepEqual(f.downloads, downloaded ? ['26.909.1'] : [])
    assert.deepEqual(f.installs, [])
  })
}
