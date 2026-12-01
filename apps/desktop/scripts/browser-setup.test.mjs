/**
 * [INPUT]: 依赖浏览器装配源码、Electron 和账号替身。
 * [OUTPUT]: 验证设备语言偏好传入浏览器服务；网站权限重置 IPC 只清除仍登录的当前账号；普通桌面与鸿蒙退出时均释放已启用的浏览器服务。
 * [POS]: 浏览器用户控制的账号边界回归；不启动原生桥接或网络服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import * as protocol from '@monkeyai/protocol/browser'

const require = createRequire(import.meta.url), ts = require('typescript')

function fixture(platform = process.platform, options = {}) {
  let account = { id: 'account-a' }, loggedIn = true
  let preferredLocale = options.locale
  const locales = []
  const handlers = new Map(), forgotten = [], created = [], closed = [], published = [], logs = [], lifecycle = new EventEmitter()
  class Bridge extends EventEmitter { async start() {} async stop() { closed.push('bridge') } }
  class Service extends EventEmitter {
    async start() {}
    setLocale(locale) { locales.push(locale) }
    listConnections() { return [] }
    runtimeClosed() { closed.push('runtime') }
    async close() { closed.push('service') }
  }
  const dependencies = {
    electron: { app: { isPackaged: Boolean(options.appImage), getPath: () => '/fixture/user-data', getVersion: () => '1', getLocale: () => 'en-US', on: lifecycle.on.bind(lifecycle) } },
    '@monkeyai/protocol/browser': protocol,
    '../accounts': { currentAccount: () => account, isLoggedIn: () => loggedIn, profileDir: () => '/fixture' },
    '../logging': { writeLog: (level, source, message) => logs.push({ level, source, message }) },
    '../ipc': {
      handle: (name, parse, run) => handlers.set(name, { parse, run }), none: () => [], liveWindows: () => [],
      text: (value, code, limit) => { if (typeof value !== 'string' || value.length > limit) throw new Error(code); return value },
    },
    '../paths': { resourcesDir: '/fixture' },
    '../prefs': { readPrefs: () => ({ locale: preferredLocale }), onPrefsChanged(listener) { lifecycle.on('prefs', listener) } },
    './native-bridge': { NativeBrowserBridge: Bridge },
    './appimage-extension': {
      appImageExtensionDirectory: userData => join(userData, 'browser-extension'),
      publishAppImageExtension: (source, target, version) => {
        if (options.copyError) throw new Error(options.copyError)
        published.push({ source, target, version })
      },
    },
    './harmony-bridge': { HarmonyBrowserBridge: Bridge, exportHarmonyExtension() {}, publishHarmonyExtension() {}, readHarmonyExtensionLocation: () => undefined, writeHarmonyExtensionLocation() {}, isPrivateExtensionPath: () => false, isPublicExtensionPath: () => false },
    '../ohos-file-access': { persistFileAccess() {}, activatePersistedAccess() {} },
    './service': { BrowserService: Service },
    './research': { BrowserResearch: class { constructor() { created.push('research') } close() { closed.push('research') } } },
    './embedded': { EmbeddedBrowser: class { constructor() { created.push('embedded') } } },
    './operations': { BrowserOperationStore: class {} },
    './permissions': { forgetBrowserPermissions: id => forgotten.push(id) },
    './native-registration': { browserHostRegistered: () => false, hasBrowserHostRegistration: () => false, browserExtensionId: () => 'extension' },
  }
  const source = readFileSync(new URL('../src/main/browser/setup.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', '__dirname', 'process', code)(name => name in dependencies ? dependencies[name] : require(name), module.exports, module, '/fixture', { platform, arch: process.arch, env: options.appImage ? { APPIMAGE: '/tmp/.mount_fixture/monkeyai' } : {} })
  module.exports.setupBrowserControl()
  const reset = id => {
    const { parse, run } = handlers.get('browser-control:reset-site-permissions')
    return run({}, ...parse([id]))
  }
  return { locales, setPreference(locale) { preferredLocale = locale; lifecycle.emit('prefs') }, reset, forgotten, created, closed, published, logs, quit: () => lifecycle.emit('before-quit'), status: () => handlers.get('browser-control:status').run(), switchAccount: () => { account = { id: 'account-b' } }, signOut: () => { loggedIn = false } }
}

test('浏览器服务启动时取得设备语言，设备偏好变更后更新服务语言', () => {
  const f = fixture('darwin', { locale: 'ja-JP' })
  assert.deepEqual(f.locales, ['ja-JP'])
  f.setPreference('ar')
  assert.deepEqual(f.locales, ['ja-JP', 'ar'])
})

test('AppImage 把扩展复制到用户数据目录并展示稳定路径', () => {
  const f = fixture('linux', { appImage: true })
  assert.deepEqual(f.published, [{ source: join('/fixture', 'browser-extension'), target: join('/fixture/user-data', 'browser-extension'), version: '1' }])
  assert.equal(f.status().extensionPath, join('/fixture/user-data', 'browser-extension'))
})

test('AppImage 复制失败时回退到挂载点路径并记日志', () => {
  const f = fixture('linux', { appImage: true, copyError: 'extension_directory_unwritable: EACCES' })
  assert.equal(f.logs.length, 1)
  assert.equal(f.logs[0].level, 'warn')
  assert.match(f.logs[0].message, /extension_directory_unwritable/)
  assert.equal(f.status().extensionPath, join('/fixture', 'browser-extension'))
})

test('重置网站权限复核当前账号，拒绝切换账号后的旧请求及退出登录请求', () => {
  const f = fixture()
  f.reset('account-a')
  assert.deepEqual(f.forgotten, ['account-a'])
  assert.throws(() => f.reset('account-b'), /invalid_browser_scope/)
  f.switchAccount()
  assert.throws(() => f.reset('account-a'), /invalid_browser_scope/)
  f.reset('account-b')
  f.signOut()
  assert.throws(() => f.reset('account-b'), /invalid_browser_scope/)
  assert.deepEqual(f.forgotten, ['account-a', 'account-b'])
})

for (const platform of ['darwin', 'ohos']) {
  test(`${platform} 退出时释放已启用的浏览器服务`, () => {
    const f = fixture(platform)
    assert.deepEqual(f.created, platform === 'ohos' ? [] : ['research', 'embedded'])
    f.quit()
    assert.deepEqual(f.closed, [...(platform === 'ohos' ? [] : ['research']), 'runtime', 'bridge', 'service'])
  })
}
