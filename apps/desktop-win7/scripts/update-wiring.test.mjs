/**
 * [INPUT]: 依赖共享更新宿主、真实更新控制器与 NSIS、IPC 替身。
 * [OUTPUT]: 验证共享发布者、验签接线、feed 摘要、安装前回收及失败恢复。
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

function fixture(t, { names = publishers, fail = false, files } = {}) {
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
    verify: async (names, file) => { calls.push({ verify: names, file }); return null },
    install: async (names, file, args, digest, prepare) => {
      calls.push({ install: names, file, args, digest })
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
  const host = module.exports.setupUpdater(() => {}, { security, prepareInstall: async () => { calls.push('stop'); return () => calls.push('resume') } })
  t.after(() => lifecycle.emit('will-quit'))
  return { updater, host, calls, handlers }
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
