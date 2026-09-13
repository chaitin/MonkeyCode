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
  let focused = false, minimized = false, visible = true, supported = true
  const calls = [], created = [], handlers = new Map(), app = new EventEmitter()
  class Notification extends EventEmitter {
    static isSupported() { return supported }
    constructor(options) { super(); this.options = options; created.push(this) }
    show() { calls.push('show-notification') }
    close() { calls.push('close-notification'); this.emit('close') }
  }
  const webContents = { mainFrame: {}, send: (...args) => calls.push(args) }
  const window = {
    webContents, isDestroyed: () => false, isVisible: () => visible, isFocused: () => focused, isMinimized: () => minimized,
    restore: () => { minimized = false; calls.push('restore') }, show: () => { visible = true; calls.push('show-window') }, focus: () => { focused = true; calls.push('focus') },
  }
  const electron = { app, Notification, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, BrowserWindow: { fromWebContents: contents => (contents === webContents ? window : null) } }
  const ipc = { exports: {} }
  new Function('require', 'exports', 'module', ipcCode)(name => name === 'electron' ? electron : require(name), ipc.exports, ipc)
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => name === 'electron' ? electron : name === './ipc' ? ipc.exports : { currentAccount: () => account }, module.exports, module)
  module.exports.setupSessionNotifications(() => window)
  const event = { sender: webContents, senderFrame: webContents.mainFrame }
  return {
    created, calls, app, event,
    show: (data = payload, sender = event) => handlers.get('session-notification:show')(sender, data),
    dismiss: (data = payload, sender = event) => handlers.get('session-notification:dismiss')(sender, data),
    setWindow: (f, m = false, v = true) => { focused = f; minimized = m; visible = v },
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
