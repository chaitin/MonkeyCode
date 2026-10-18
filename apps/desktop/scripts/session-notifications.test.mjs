/**
 * [INPUT]: 依赖真实通知和 IPC 模块、多个窗口与系统通知替身。
 * [OUTPUT]: 验证窗口归属、重复标识隔离、账号变化和页面生命周期。
 * [POS]: Desktop 系统通知的多设备路由回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const code = compile('../src/main/session-notifications.ts')
const ipcCode = compile('../src/main/ipc.ts')
const payload = { id: 'notice-1', sessionId: 'session-1', accountId: 'alice', serverUrl: 'https://example.test', kind: 'success', title: 'Task completed', body: 'Example session' }
function fixture() {
  let account = { id: 'alice', server: { url: 'https://example.test' } }
  let supported = true
  const calls = [], created = [], handlers = new Map(), app = new EventEmitter()
  class Notification extends EventEmitter {
    static isSupported() { return supported }
    constructor(options) { super(); this.options = options; created.push(this) }
    show() { calls.push('show-notification') }
    close() { calls.push('close-notification'); this.emit('close') }
  }
  const owners = new Map()
  const makeWindow = (out = []) => {
    const state = { focused: false, minimized: false, visible: true, destroyed: false }
    const webContents = Object.assign(new EventEmitter(), { mainFrame: {}, send: (...args) => out.push(args) })
    const window = Object.assign(new EventEmitter(), {
      id: owners.size + 1, webContents,
      isDestroyed: () => state.destroyed, isVisible: () => state.visible, isFocused: () => state.focused, isMinimized: () => state.minimized,
      restore: () => { state.minimized = false; out.push('restore') }, show: () => { state.visible = true; out.push('show-window') }, focus: () => { state.focused = true; out.push('focus') },
    })
    owners.set(webContents, window)
    return { window, calls: out, event: { sender: webContents, senderFrame: webContents.mainFrame }, state,
      close: () => { state.destroyed = true; window.emit('closed') },
      reload: () => { webContents.mainFrame = {}; webContents.emit('did-start-navigation', {}, 'app://monkeyai/', false, true) },
    }
  }
  const local = makeWindow(calls)
  const electron = { app, Notification, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, BrowserWindow: { fromWebContents: contents => owners.get(contents) } }
  const ipc = { exports: {} }
  new Function('require', 'exports', 'module', ipcCode)(name => name === 'electron' ? electron : require(name), ipc.exports, ipc)
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => name === 'electron' ? electron : name === './ipc' ? ipc.exports : { currentAccount: () => account }, module.exports, module)
  module.exports.setupSessionNotifications()
  const event = local.event
  return {
    created, calls, app, event, local, makeWindow,
    show: (data = payload, sender = event) => handlers.get('session-notification:show')(sender, data),
    dismiss: (data = payload, sender = event) => handlers.get('session-notification:dismiss')(sender, data),
    setWindow: (f, m = false, v = true) => { Object.assign(local.state, { focused: f, minimized: m, visible: v }) },
    setAccount: value => { account = value },
    unsupported: () => { supported = false },
  }
}

test('native reminders appear only in background and clicking restores the exact conversation', () => {
  const f = fixture()
  f.setWindow(true)
  assert.equal(f.show(), false)
  f.setWindow(false, true)
  assert.equal(f.show(), true)
  assert.equal(f.created.length, 1)
  f.created[0].emit('click')
  assert.deepEqual(f.calls.slice(1, 4), ['restore', 'show-window', 'focus'])
  assert.deepEqual(f.calls[4], ['session-notification:click', { id: payload.id, sessionId: payload.sessionId, accountId: payload.accountId, serverUrl: payload.serverUrl }])
  f.unsupported()
  f.setWindow(false)
  assert.equal(f.show(), false)
})

test('new reminders replace the same session and dismissed or old-account clicks cannot navigate', () => {
  const f = fixture()
  f.show({ ...payload, kind: 'request' })
  f.show({ ...payload, id: 'notice-2' })
  assert.equal(f.calls.filter(value => value === 'close-notification').length, 1)
  f.created[0].emit('click')
  assert.equal(f.calls.some(Array.isArray), false)
  f.setAccount({ id: 'bob', server: { url: payload.serverUrl } })
  f.created[1].emit('click')
  assert.equal(f.calls.some(Array.isArray), false, 'must not navigate a notification into another account')
  assert.equal(f.show(), false)
  f.setAccount({ id: 'alice', server: { url: 'https://changed.test' } })
  assert.equal(f.show(), false, 'server URL is part of the scope')
})

test('IPC rejects other frames and invalid targets; request dismissal and quit close only owned reminders', () => {
  const f = fixture()
  assert.throws(() => f.show(payload, { ...f.event, senderFrame: {} }), /invalid_sender/)
  assert.throws(() => f.show(payload, { sender: { mainFrame: {} }, senderFrame: {} }), /invalid_sender/)
  assert.equal(f.show({ ...payload, sessionId: '../bad' }), false)
  assert.equal(f.show({ ...payload, title: {} }), false)
  assert.equal(f.show({ ...payload, kind: 'unknown' }), false)
  f.show()
  f.dismiss({ ...payload, accountId: 'bob' })
  assert.equal(f.calls.includes('close-notification'), false)
  f.dismiss()
  assert.equal(f.calls.includes('close-notification'), true)
  f.created[0].emit('click')
  assert.equal(f.calls.some(Array.isArray), false)
  f.show({ ...payload, id: 'next' })
  f.app.emit('before-quit')
  assert.equal(f.calls.filter(value => value === 'close-notification').length, 2)
})


test('same notification and session IDs in different device windows remain independent', () => {
  const f = fixture(), remote = f.makeWindow()
  assert.equal(f.show(), true)
  assert.equal(f.show(payload, remote.event), true)
  assert.equal(f.calls.filter(value => value === 'close-notification').length, 0)
  f.dismiss(payload)
  assert.equal(f.calls.filter(value => value === 'close-notification').length, 1)
  f.created[1].emit('click')
  assert.deepEqual(remote.calls.slice(0, 2), ['show-window', 'focus'])
  assert.equal(remote.calls[2][0], 'session-notification:click')
  assert.equal(f.calls.some(Array.isArray), false, 'remote notice must not navigate the local window')
})

test('background status and stale clicks are checked against the originating window', () => {
  const f = fixture(), remote = f.makeWindow()
  f.setWindow(true)
  assert.equal(f.show(payload, remote.event), true, 'a focused local window does not hide a remote reminder')
  remote.reload()
  f.created[0].emit('click')
  assert.equal(remote.calls.some(Array.isArray), false, 'a new renderer cannot consume an old notice')
  const next = f.makeWindow()
  assert.equal(f.show(payload, next.event), true)
  next.close()
  f.created[1].emit('click')
  assert.equal(next.calls.some(Array.isArray), false)
})

test('clicking a replaced notification cannot dismiss its replacement', () => {
  const f = fixture()
  f.show()
  f.show()
  f.created[0].emit('click')
  assert.equal(f.calls.filter(value => value === 'close-notification').length, 1)
  f.created[1].emit('click')
  assert.equal(f.calls.filter(Array.isArray).length, 1)
})
