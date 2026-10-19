/**
 * [INPUT]: 依赖共享更新宿主、真实更新控制器与 NSIS、IPC 替身。
 * [OUTPUT]: 验证共享发布者、验签接线、feed 摘要、安装前回收及失败恢复；验签失败时界面拿到错误码、原因进日志；
 *           Windows 会话结束时不再启动安装器，过了宽限期进程还在就恢复。
 * [POS]: 更新策略组合回归；不启动真实安装器或接触签名服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createUpdateController, readUpdatePreferences } from '../../desktop/src/main/update-controller.ts'

const require = createRequire(import.meta.url), ts = require('typescript')
const source = ts.transpileModule(readFileSync(new URL('../../desktop/src/main/updater.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const tick = () => new Promise(resolve => setImmediate(resolve))
const publishers = ['MonkeyAI']
const SESSION_END_GRACE_MS = 30

function fixture(t, { names = publishers, fail = false, files, gate, verifyError } = {}) {
  const updater = new EventEmitter(), lifecycle = new EventEmitter(), calls = [], handlers = new Map()
  const release = { version: '26.1015.2', downloadedFile: '/fixture/legacy.exe', files: files ?? [{ url: 'legacy.exe', sha512: 'feed-digest' }] }
  Object.assign(updater, {
    isUpdaterActive: () => true,
    verifyUpdateCodeSignature: () => { throw new Error('Default verifier must not run') },
    checkForUpdates: async () => { updater.emit('update-available', release); return { updateInfo: release } },
    downloadUpdate: async () => { updater.emit('update-downloaded', release); return [] },
    quitAndInstall: () => { throw new Error('Unprotected SDK installer must not run') },
  })
  const electron = { app: { isPackaged: true, once: lifecycle.once.bind(lifecycle), quit: () => calls.push('quit') }, Notification: { isSupported: () => false } }
  const security = {
    verify: async (names, file) => { calls.push({ verify: names, file }); if (verifyError) throw new Error(verifyError); return null },
    install: async (names, file, args, digest, prepare) => {
      calls.push({ install: names, file, args, digest })
      // 验签要几秒到几十秒：测试在这期间让会话结束
      if (gate) await gate
      await prepare()
      calls.push('launch')
      if (fail) throw new Error('launch rejected')
    },
  }
  const deps = {
    electron, 'electron-updater': { autoUpdater: updater },
    'node:fs': { existsSync: path => path.endsWith('app-update.yml'), readFileSync: () => '' },
    'js-yaml': { load: () => ({ provider: 'generic', url: 'https://legacy.invalid/', publisherName: names }) },
    './update-controller': { createUpdateController, readUpdatePreferences },
    './ipc': { liveWindows: () => [], handle: (name, _parse, handler) => handlers.set(name, handler), none: () => [], text: value => value, flag: value => value },
    './prefs': { readPrefs: () => ({}), writePrefsPatch() {} },
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', source)(id => id in deps ? deps[id] : require(id), module.exports, module, { platform: 'win32', resourcesPath: '/fixture', env: { MONKEYAI_UPDATE_URL: 'https://modern-must-not-use.invalid' } })
  const host = module.exports.setupUpdater(() => {}, { security, prepareInstall: async () => { calls.push('stop'); return () => calls.push('resume') }, sessionEndGraceMs: SESSION_END_GRACE_MS })
  t.after(() => lifecycle.emit('will-quit'))
  return { updater, host, calls, handlers, updaterModule: module.exports }
}

test('受保护更新接收公司名配置，安装采用 feed 摘要并先回收运行时', async t => {
  const f = fixture(t)
  await f.updater.verifyUpdateCodeSignature(['SDK CN'], 'fixture.exe')
  assert.deepEqual(f.calls.shift(), { verify: publishers, file: 'fixture.exe' })
  await tick()
  await f.handlers.get('update:download')({}, '26.1015.2')
  f.host.install()
  await tick(); await tick()
  assert.deepEqual(f.calls, [{ install: publishers, file: '/fixture/legacy.exe', args: ['--updated', '/S', '--force-run'], digest: 'feed-digest' }, 'stop', 'launch', 'quit'])
  assert.equal(f.updater.autoInstallOnAppQuit, false)
})

test('受保护启动失败恢复运行时，不走 SDK 安装或退出', async t => {
  const f = fixture(t, { fail: true })
  await tick(); await f.handlers.get('update:download')({}, '26.1015.2')
  f.host.install(); await tick(); await tick()
  assert.deepEqual(f.calls.slice(1), ['stop', 'launch', 'resume'])
  assert.equal(f.host.getStatus().state, 'error')
})

test('缺少发布者或唯一安装摘要时拒绝安装', async t => {
  for (const names of [[], [''], ['  ']]) {
    const missing = fixture(t, { names })
    assert.equal(missing.host.active, false)
    assert.equal(missing.host.getStatus().state, 'error')
  }
  const ambiguous = fixture(t, { files: [{ url: 'legacy.exe', sha512: 'one' }, { url: 'legacy.exe', sha512: 'two' }] })
  await tick(); await ambiguous.handlers.get('update:download')({}, '26.1015.2')
  ambiguous.host.install(); await tick(); await tick()
  assert.deepEqual(ambiguous.calls, [])
  assert.equal(ambiguous.host.getStatus().state, 'error')
})

test('验签期间 Windows 会话开始结束：不回收运行时、不启动安装器，报会话结束', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const f = fixture(t, { gate })
  await tick(); await f.handlers.get('update:download')({}, '26.1015.2')
  f.host.install(); await tick(); await tick()
  assert.equal(f.calls.length, 1, '正在验签')
  f.updaterModule.sessionEnding()
  release()
  await tick(); await tick()
  assert.deepEqual(f.calls.slice(1), [], '不回收运行时，也不启动安装器')
  assert.deepEqual([f.host.getStatus().state, f.host.getStatus().message], ['error', 'update_session_ending'])
})

test('会话结束后拒绝安装、不进入验签，已下载的状态不变；过了宽限期进程还在（会话没有结束）就能再装', async t => {
  const f = fixture(t)
  await tick(); await f.handlers.get('update:download')({}, '26.1015.2')
  assert.equal(f.host.getStatus().state, 'downloaded')
  f.updaterModule.sessionEnding()
  assert.throws(() => f.handlers.get('update:install')(), /update_session_ending/)
  f.host.install(); await tick(); await tick()
  assert.deepEqual(f.calls, [], '没有进入验签')
  assert.equal(f.host.getStatus().state, 'downloaded')
  await new Promise(resolve => setTimeout(resolve, SESSION_END_GRACE_MS * 3))
  f.host.install(); await tick(); await tick()
  assert.deepEqual(f.calls.slice(1), ['stop', 'launch', 'quit'])
  assert.equal(f.updater.autoInstallOnAppQuit, false, '兼容版本来就不在退出时安装，恢复后仍是 false')
})

test('下载后验签失败：界面拿到可读的错误码，具体原因写进日志', async t => {
  const f = fixture(t, { verifyError: 'Unable to verify the update signature: timed out after 60 s' })
  const warnings = []
  t.mock.method(console, 'warn', message => { warnings.push(message) })
  await assert.rejects(f.updater.verifyUpdateCodeSignature(['SDK CN'], 'fixture.exe'), /^Error: update_verification_failed$/)
  assert.match(warnings.join('\n'), /verification failed: Unable to verify the update signature: timed out after 60 s/)
})
