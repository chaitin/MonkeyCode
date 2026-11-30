/**
 * [INPUT]: 依赖网站权限模块、Electron 回调替身和内存偏好。
 * [OUTPUT]: 验证首次询问、按账号和网站记忆、并发合并及撤权后丢弃选择。
 * [POS]: 网站权限回归；不调用系统设备或弹出真实授权窗口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { DESKTOP_LOCALES } from '@monkeyai/protocol/desktop-locale'
import { BrowserControlError, browserOrigin } from '@monkeyai/protocol/browser'

const require = createRequire(import.meta.url)
const ts = require('typescript')

function fixture(locale = 'zh-CN') {
  let prefs = { locale }, allowed = true, url = 'https://example.com/login'
  const prompts = [], handlers = new Map()
  const dependencies = {
    electron: { app: { getLocale: () => 'en-US' }, dialog: { showMessageBox: options => new Promise(resolve => prompts.push({ options, resolve })) } },
    '@monkeyai/protocol/browser': { browserOrigin, BrowserControlError },
    '../prefs': { readPrefs: () => structuredClone(prefs), writePrefsPatch: patch => { prefs = { ...prefs, ...patch } } },
    '../locale': { resolveLocale: value => value },
    './permission-copy': require('../src/main/browser/permission-copy.ts'),
  }
  const source = readFileSync(new URL('../src/main/browser/permissions.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => dependencies[id], module.exports, module)
  const contents = { getURL: () => url, isDestroyed: () => false }
  const install = account => module.exports.installBrowserPermissions({
    setPermissionCheckHandler: callback => { handlers.set(account + ':check', callback) },
    setPermissionRequestHandler: callback => { handlers.set(account + ':request', callback) },
  }, account, page => page === contents && allowed)
  install('a'); install('b')
  return {
    prompts, forget: module.exports.forgetBrowserPermissions,
    revoke: () => { allowed = false }, navigate: next => { url = next },
    request: (permission, details = {}, account = 'a') => new Promise(resolve => handlers.get(account + ':request')(contents, permission, resolve, { requestingUrl: url, ...details })),
    check: (permission, details = {}, account = 'a') => handlers.get(account + ':check')(contents, permission, new URL(url).origin, details),
    saved: () => prefs.browserSitePermissions ?? {},
  }
}

test('首次询问并记住网站选择；账号、网站与媒体类型分别隔离', async () => {
  const f = fixture()
  assert.equal(f.check('media', { mediaType: 'audio' }), false)
  const request = f.request('media', { mediaTypes: ['audio'] })
  assert.equal(f.prompts.length, 1)
  assert.match(f.prompts[0].options.detail, /麦克风/)
  f.prompts[0].resolve({ response: 0 })
  assert.equal(await request, true)
  assert.equal(f.check('media', { mediaType: 'audio' }), true)
  assert.equal(f.check('media', { mediaType: 'video' }), false)
  assert.equal(f.check('media', { mediaType: 'audio' }, 'b'), false)
  assert.equal(await f.request('media', { mediaTypes: ['audio'] }), true)
  assert.equal(f.prompts.length, 1)
  f.navigate('https://other.example.com/')
  assert.equal(f.check('media', { mediaType: 'audio' }), false)
  f.navigate('https://example.com/other')
  assert.equal(f.check('media', { mediaType: 'audio' }), true)
  f.forget('a')
  assert.deepEqual(f.saved(), {})
})

test('阿拉伯语询问列出实际请求的摄像头和麦克风，默认仍为拒绝', async () => {
  const f = fixture('ar')
  const request = f.request('media', { mediaTypes: ['audio', 'video'] })
  const { options, resolve } = f.prompts[0]
  assert.match(options.message, /https:\/\/example\.com/)
  assert.match(options.detail, /الميكروفون/)
  assert.match(options.detail, /الكاميرا/)
  assert.equal(options.buttons[options.defaultId], 'رفض')
  resolve({ response: options.cancelId })
  assert.equal(await request, false)
})

test('两版桌面宿主会询问的网站权限在十种语言中均有显示名', () => {
  const { permissionPrompt } = require('../src/main/browser/permission-copy.ts')
  const permissions = new Set(['media:audio', 'media:video', 'media:unknown'])
  for (const host of ['desktop', 'desktop-win7']) {
    const types = readFileSync(new URL('../../' + host + '/node_modules/electron/electron.d.ts', import.meta.url), 'utf8')
    const union = types.match(/setPermissionRequestHandler\(handler:[^\n]*?permission: (.*?), callback:/)?.[1]
    assert.ok(union, host)
    for (const [, name] of union.matchAll(/'([^']+)'/g)) permissions.add(name)
  }
  // 媒体按设备分别询问。其余三项由宿主自动处理。
  for (const name of ['media', 'fullscreen', 'pointerLock', 'clipboard-sanitized-write']) permissions.delete(name)
  for (const { value: locale } of DESKTOP_LOCALES) {
    for (const name of permissions) {
      const { detail } = permissionPrompt(locale, 'https://example.com', [name])
      assert.notEqual(detail.split('\n')[0], name, locale + ' ' + name)
    }
  }
})

test('同一次权限申请合并询问，拒绝后不再反复弹窗', async () => {
  const f = fixture(), first = f.request('geolocation'), second = f.request('geolocation')
  assert.equal(f.prompts.length, 1)
  f.prompts[0].resolve({ response: 1 })
  assert.deepEqual(await Promise.all([first, second]), [false, false])
  assert.equal(await f.request('geolocation'), false)
  assert.equal(f.prompts.length, 1)
})

test('网页退出归属或跳转后，迟到选择不落盘且不授权', async () => {
  for (const change of [f => f.revoke(), f => f.navigate('https://other.example.com/')]) {
    const f = fixture(), request = f.request('notifications')
    change(f)
    f.prompts[0].resolve({ response: 0 })
    assert.equal(await request, false)
    assert.deepEqual(f.saved(), {})
  }
})

test('正常页面可全屏和锁定指针；撤权页面仍无法获取这些能力', async () => {
  const f = fixture()
  assert.equal(await f.request('fullscreen'), true)
  assert.equal(f.check('pointerLock'), true)
  assert.equal(f.prompts.length, 0)
  f.revoke()
  assert.equal(await f.request('fullscreen'), false)
  assert.equal(f.check('pointerLock'), false)
})

test('重置权限后可以重新询问，保留其它账号选择并丢弃旧弹窗结果', async () => {
  const f = fixture()
  const denied = f.request('geolocation')
  f.prompts.at(-1).resolve({ response: 1 })
  assert.equal(await denied, false)
  const other = f.request('geolocation', {}, 'b')
  f.prompts.at(-1).resolve({ response: 0 })
  assert.equal(await other, true)
  const pending = f.request('notifications'), oldPrompt = f.prompts.at(-1)
  f.forget('a')
  assert.equal(f.check('geolocation', {}, 'b'), true)
  const next = f.request('notifications'), newPrompt = f.prompts.at(-1)
  assert.notEqual(newPrompt, oldPrompt)
  oldPrompt.resolve({ response: 0 })
  assert.equal(await pending, false)
  assert.equal(f.check('notifications'), false)
  newPrompt.resolve({ response: 0 })
  assert.equal(await next, true)
  const retry = f.request('geolocation')
  f.prompts.at(-1).resolve({ response: 0 })
  assert.equal(await retry, true)
})
