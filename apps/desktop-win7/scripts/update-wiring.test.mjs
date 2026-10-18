/**
 * [INPUT]: 依赖共享更新宿主、真实更新控制器、安装器临时目录策略与 NSIS、IPC、文件系统替身。
 * [OUTPUT]: 验证共享发布者、验签接线、feed 摘要、安装前回收、只经参数交给验签进程的同卷临时目录、失败恢复，
 *           以及验签期间关机或排定迁移时不再启动安装器。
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
const tempSource = ts.transpileModule(readFileSync(new URL('../../desktop/src/main/update-temp.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
// 兼容版装在 D 盘、系统临时目录在 C 盘：验签进程和它启动的安装器要用 D 盘上的临时目录
const SAME_VOLUME_TEMP = 'D:\\Legacy\\_MonkeyAI Legacy-update-temp'
const ORIGINAL_TEMP = 'C:\\Users\\Tester\\AppData\\Local\\Temp'
const tick = () => new Promise(resolve => setImmediate(resolve))
const publishers = ['MonkeyAI']

function fixture(t, { names = publishers, fail = false, files, gate } = {}) {
  const updater = new EventEmitter(), lifecycle = new EventEmitter(), calls = [], handlers = new Map()
  const release = { version: '26.1015.2', downloadedFile: '/fixture/legacy.exe', files: files ?? [{ url: 'legacy.exe', sha512: 'feed-digest' }] }
  Object.assign(updater, {
    isUpdaterActive: () => true,
    verifyUpdateCodeSignature: () => { throw new Error('Default verifier must not run') },
    checkForUpdates: async () => { updater.emit('update-available', release); return { updateInfo: release } },
    downloadUpdate: async () => { updater.emit('update-downloaded', release); return [] },
    quitAndInstall: () => { throw new Error('Unprotected SDK installer must not run') },
  })
  const electron = { app: { isPackaged: true, once: lifecycle.once.bind(lifecycle), quit: () => calls.push('quit'), getName: () => 'MonkeyAI Legacy', getPath: name => name === 'exe' ? 'D:\\Legacy\\MonkeyAI Legacy\\MonkeyAI Legacy.exe' : `/fixture-${name}` }, Notification: { isSupported: () => false }, dialog: { showMessageBox: async () => ({ response: 0 }) } }
  const env = { MONKEYAI_UPDATE_URL: 'https://modern-must-not-use.invalid', TEMP: 'C:\\Users\\Tester\\AppData\\Local\\Temp' }
  const hostProcess = { platform: 'win32', resourcesPath: '/fixture', env }
  const temp = { exports: {} }
  new Function('require', 'exports', 'module', 'process', tempSource)(id => id === 'node:fs' ? { mkdirSync() {}, readdirSync: () => [], rmdirSync() {}, lstatSync() { throw new Error('ENOENT') } } : require(id), temp.exports, temp, hostProcess)
  const security = {
    verify: async (names, file) => { calls.push({ verify: names, file }); return null },
    install: async (names, file, args, digest, prepare, installerEnv) => {
      calls.push({ install: names, file, args, digest, env: installerEnv, hostTemp: env.TMP })
      // 验签要几秒到几十秒：测试在这期间模拟关机
      if (gate) await gate
      await prepare()
      calls.push('launch')
      if (fail) throw new Error('launch rejected')
    },
  }
  const deps = {
    electron, 'electron-updater': { autoUpdater: updater },
    // 卷序列号按盘符给：C 盘与 D 盘不同；兼容版的 Node 16 查不到剩余空间
    'node:fs': { existsSync: path => path.endsWith('app-update.yml'), readFileSync: () => '', statSync: path => ({ size: 180 * 1024 * 1024, dev: /^d:/i.test(path) ? 4 : 3 }), realpathSync: Object.assign(path => path, { native: path => path }) },
    './data-location': { freeSpace: () => null },
    './update-temp': temp.exports,
    'js-yaml': { load: () => ({ provider: 'generic', url: 'https://legacy.invalid/', publisherName: names }) },
    './update-controller': { createUpdateController, readUpdatePreferences },
    './ipc': { liveWindows: () => [], handle: (name, _parse, handler) => handlers.set(name, handler), none: () => [], text: value => value, flag: value => value },
    './prefs': { readPrefs: () => ({}), writePrefsPatch() {} },
  }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', 'process', source)(id => id in deps ? deps[id] : require(id), module.exports, module, hostProcess)
  const host = module.exports.setupUpdater(() => {}, { security, prepareInstall: async () => { calls.push('stop'); return () => calls.push('resume') } })
  t.after(() => lifecycle.emit('will-quit'))
  return { updater, host, calls, handlers, env, updaterModule: module.exports }
}

test('受保护更新接收公司名配置，安装采用 feed 摘要并先回收运行时', async t => {
  const f = fixture(t)
  await f.updater.verifyUpdateCodeSignature(['SDK CN'], 'fixture.exe')
  assert.deepEqual(f.calls.shift(), { verify: publishers, file: 'fixture.exe' })
  await tick()
  await f.handlers.get('update:download')({}, '26.1015.2')
  f.host.install()
  await tick(); await tick()
  assert.deepEqual(f.calls, [{
    install: publishers, file: '/fixture/legacy.exe', args: ['--updated', '/S', '--force-run'], digest: 'feed-digest',
    // 查不到剩余空间也照常换；只交给验签进程，宿主自己的环境不变
    env: { TMP: SAME_VOLUME_TEMP, TEMP: SAME_VOLUME_TEMP, MONKEYAI_RESTORE_TMP: ORIGINAL_TEMP, MONKEYAI_RESTORE_TEMP: ORIGINAL_TEMP }, hostTemp: undefined,
  }, 'stop', 'launch', 'quit'])
  assert.equal(f.env.TMP, undefined)
  assert.equal(f.updater.autoInstallOnAppQuit, false)
})

test('受保护启动失败恢复运行时，不走 SDK 安装或退出', async t => {
  const f = fixture(t, { fail: true })
  await tick(); await f.handlers.get('update:download')({}, '26.1015.2')
  f.host.install(); await tick(); await tick()
  assert.deepEqual(f.calls.slice(1), ['stop', 'launch', 'resume'])
  assert.equal(f.host.getStatus().state, 'error')
  assert.equal(f.calls[0].env.TMP, SAME_VOLUME_TEMP)
  assert.equal(f.env.TMP, undefined, '宿主的环境从头到尾没变')
  assert.equal(f.env.TEMP, ORIGINAL_TEMP)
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


test('验签期间系统开始关机或排定了迁移：不回收运行时、不启动安装器，之后的安装直接拒绝', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const f = fixture(t, { gate })
  await tick(); await f.handlers.get('update:download')({}, '26.1015.2')
  f.host.install(); await tick(); await tick()
  assert.equal(f.calls.length, 1, '正在验签')
  f.updaterModule.skipInstallOnQuit()
  release()
  await tick(); await tick()
  assert.deepEqual(f.calls.slice(1), [], '不回收运行时，也不启动安装器')
  assert.equal(f.host.getStatus().state, 'error')
  f.host.install(); await tick(); await tick()
  assert.equal(f.calls.length, 1, '这次运行不再进入验签')
})
