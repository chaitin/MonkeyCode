/**
 * [INPUT]: 依赖 app-links、Electron 生命周期替身与安装包协议配置。
 * [OUTPUT]: 验证系统唤起、冷启动、开发版隔离及跨语言链接契约。
 * [POS]: 外部链接边界回归；不改写本机的协议注册。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../src/main/app-links.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function fixture({ packaged = true, registered = true, ready = true, platform = 'darwin' } = {}) {
  const app = new EventEmitter()
  const registrations = [], logs = [], shown = []
  Object.assign(app, {
    isPackaged: packaged,
    isReady: () => ready,
    getAppPath: () => '/workspace/desktop',
    setAsDefaultProtocolClient: (...args) => { registrations.push(args); return registered },
    isDefaultProtocolClient: scheme => registered && scheme === (packaged ? 'monkeyai' : 'monkeyai-dev'),
  })
  const module = { exports: {} }
  const dependencies = { electron: { app }, './logging': { writeLog: (...args) => logs.push(args) } }
  new Function('require', 'exports', 'module', 'process', code)(id => dependencies[id], module.exports, module, { platform, execPath: '/bin/electron' })
  module.exports.setupAppLinks(() => shown.push('show'))
  const open = url => {
    let prevented = false
    app.emit('open-url', { preventDefault: () => { prevented = true } }, url)
    assert.equal(prevented, true)
  }
  return { api: module.exports, registrations, logs, shown, open, makeReady: () => { ready = true } }
}

test('安装版注册协议，已运行的应用只响应固定的打开窗口链接', () => {
  const f = fixture()
  assert.deepEqual(f.registrations, [['monkeyai']])
  assert.equal(f.api.desktopReturnURL(), 'monkeyai://open')
  f.open(f.api.DESKTOP_OPEN_URL)
  f.open(f.api.DESKTOP_OPEN_URL + '/')
  assert.equal(f.shown.length, 2)
  for (const url of ['monkeyai://open?code=secret', 'monkeyai://open#token', 'monkeyai://open/session', 'monkeyai://user@open', 'monkeyai://other', 'https://open', 'invalid']) f.open(url)
  assert.equal(f.shown.length, 2, '未知链接不得导航或唤起窗口')
})

test('冷启动在 ready 之前接收链接，不提前创建窗口；启动后可再次唤起', () => {
  const f = fixture({ ready: false })
  f.open(f.api.DESKTOP_OPEN_URL)
  assert.deepEqual(f.shown, [])
  f.makeReady()
  f.open(f.api.DESKTOP_OPEN_URL)
  assert.deepEqual(f.shown, ['show'])
})

test('开发版注册独立协议，只唤起开发窗口；注册失败时不提供失效入口', () => {
  const development = fixture({ packaged: false })
  assert.deepEqual(development.registrations, [['monkeyai-dev']])
  assert.equal(development.api.desktopReturnURL(), 'monkeyai-dev://open')
  development.open(development.api.DESKTOP_OPEN_URL)
  assert.deepEqual(development.shown, [])
  development.open(development.api.DEVELOPMENT_OPEN_URL)
  assert.deepEqual(development.shown, ['show'])
  const unavailable = fixture({ registered: false })
  assert.equal(unavailable.api.desktopReturnURL(), undefined)
  assert.equal(unavailable.logs[0][0], 'warn')
})

test('Windows 开发协议带工程路径；Linux 缺少开发启动器时不复用安装版', () => {
  const windows = fixture({ packaged: false, platform: 'win32' })
  assert.deepEqual(windows.registrations, [['monkeyai-dev', '/bin/electron', ['/workspace/desktop']]])
  assert.equal(windows.api.desktopReturnURL(), windows.api.DEVELOPMENT_OPEN_URL)
  const linux = fixture({ packaged: false, platform: 'linux' })
  assert.deepEqual(linux.registrations, [])
  assert.equal(linux.api.desktopReturnURL(), undefined)
})

test('Go 回调页、主进程与安装包声明同一个协议', () => {
  const { api } = fixture()
  const yaml = require('js-yaml')
  const config = yaml.load(readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8'))
  const scheme = new URL(api.DESKTOP_OPEN_URL).protocol.slice(0, -1)
  assert.ok(config.protocols.some(protocol => protocol.schemes.includes(scheme)))
  const page = readFileSync(new URL('../../runtime/internal/identity/login_page.go', import.meta.url), 'utf8')
  assert.equal(page.match(/const desktopOpenURL = "([^"]+)"/)[1], api.DESKTOP_OPEN_URL)
  assert.equal(page.match(/const developmentOpenURL = "([^"]+)"/)[1], api.DEVELOPMENT_OPEN_URL)
  const development = readFileSync(new URL('./dev-app.mjs', import.meta.url), 'utf8')
  assert.ok(development.includes("CFBundleURLSchemes: ['" + new URL(api.DEVELOPMENT_OPEN_URL).protocol.slice(0, -1) + "']"))
})
