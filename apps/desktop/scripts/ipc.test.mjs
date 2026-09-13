import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function fixture() {
  const handlers = new Map()
  const webContents = { mainFrame: {} }
  // 同一窗口里的子视图：fromWebContents 也返回该窗口，但 sender 不是窗口自己的 webContents
  const childView = { mainFrame: {} }
  const window = { webContents }
  const electron = { ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, BrowserWindow: { fromWebContents: contents => (contents === webContents || contents === childView ? window : null) } }
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(name => name === 'electron' ? electron : require(name), module.exports, module)
  return { ipc: module.exports, handlers, window, childView, event: { sender: webContents, senderFrame: webContents.mainFrame } }
}

test('handlers run only for the main frame of our own window and only with validated arguments', () => {
  const f = fixture()
  const calls = []
  f.ipc.handle('demo', args => [f.ipc.text(args[0], 'invalid_demo', 8)], (event, value) => {
    calls.push(value)
    assert.equal(f.ipc.trustedWindow(event), f.window)
    return value.toUpperCase()
  })
  const handler = f.handlers.get('demo')
  assert.equal(handler(f.event, 'ok'), 'OK')
  assert.throws(() => handler({ ...f.event, senderFrame: {} }, 'ok'), /invalid_sender/, 'sub-frames of the main window are rejected')
  assert.throws(() => handler({ sender: f.childView, senderFrame: f.childView.mainFrame }, 'ok'), /invalid_sender/, 'child views owned by the window are rejected')
  assert.throws(() => handler({ sender: { mainFrame: {} }, senderFrame: {} }, 'ok'), /invalid_sender/, 'unknown webContents are rejected')
  assert.throws(() => handler(f.event, 'nine-chars'), /invalid_demo/)
  assert.throws(() => handler(f.event, 42), /invalid_demo/)
  assert.throws(() => handler(f.event), /invalid_demo/)
  assert.deepEqual(calls, ['ok'], 'rejected calls never reach the handler')
})

test('argument helpers reject wrong types, empty text, out-of-range integers and non-objects', () => {
  const { ipc } = fixture()
  assert.deepEqual(ipc.none([1, 2]), [])
  assert.equal(ipc.text('value', 'bad'), 'value')
  for (const value of ['', 7, null, undefined, {}]) assert.throws(() => ipc.text(value, 'bad'), /bad/)
  assert.equal(ipc.flag(false, 'bad'), false)
  for (const value of ['true', 1, null]) assert.throws(() => ipc.flag(value, 'bad'), /bad/)
  assert.equal(ipc.integer(3, 'bad', 0, 10), 3)
  for (const value of [-1, 11, 1.5, '3', Number.NaN, Number.MAX_SAFE_INTEGER + 2]) assert.throws(() => ipc.integer(value, 'bad', 0, 10), /bad/)
  assert.deepEqual(ipc.record({ a: 1 }, 'bad'), { a: 1 })
  for (const value of [null, [], 'x', 1]) assert.throws(() => ipc.record(value, 'bad'), /bad/)
})
