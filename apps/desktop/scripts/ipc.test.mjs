/**
 * [INPUT]: 依赖真实 IPC 模块、窗口及主 frame 生命周期替身。
 * [OUTPUT]: 验证可信发送方、参数校验、两代共用的 frame 存活及异步来源绑定。空 URL 页面按渲染进程崩溃状态参与广播。
 * [POS]: 主进程 IPC 边界回归；失效 frame 不进入状态广播。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function fixture() {
  const handlers = new Map()
  const webContents = { mainFrame: { url: '', processId: 1, routingId: 1 }, isDestroyed: () => false, isCrashed: () => false }
  // 同一窗口里的子视图：fromWebContents 也返回该窗口，但 sender 不是窗口自己的 webContents
  const childView = { mainFrame: {} }
  const window = { webContents, isDestroyed: () => false }
  const electron = { ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, BrowserWindow: { fromWebContents: contents => (contents === webContents || contents === childView ? window : null), getAllWindows: () => [window] } }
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

test('没有 frame.isDestroyed 的 Electron 22 窗口仍可广播；空 URL 也是有效 frame', () => {
  const f = fixture()
  assert.equal(f.window.webContents.mainFrame.isDestroyed, undefined)
  for (const url of ['', 'app://monkeyai/login']) {
    f.window.webContents.mainFrame.url = url
    assert.equal(f.ipc.rendererAlive(f.window), true)
    assert.deepEqual(f.ipc.liveWindows(), [f.window])
  }
  f.window.webContents.mainFrame.url = ''
  f.window.webContents.isCrashed = () => true
  assert.equal(f.ipc.rendererAlive(f.window), false)
  assert.deepEqual(f.ipc.liveWindows(), [])
})

test('已销毁的窗口和 WebContents 不读取主 frame', () => {
  const f = fixture()
  let reads = 0
  Object.defineProperty(f.window.webContents, 'mainFrame', { get() { reads++; throw new Error('must not read frame') } })
  f.window.isDestroyed = () => true
  assert.equal(f.ipc.rendererAlive(f.window), false)
  assert.equal(reads, 0)
  f.window.isDestroyed = () => false
  f.window.webContents.isDestroyed = () => true
  assert.equal(f.ipc.rendererAlive(f.window), false)
  assert.equal(reads, 0)
})

test('崩溃或切换期间失效的主 frame 被排除，恢复后重新加入广播', () => {
  const f = fixture()
  f.window.webContents.mainFrame = { get url() { throw new Error('Render frame was disposed before WebFrameMain could be accessed') } }
  assert.equal(f.ipc.rendererAlive(f.window), false)
  assert.deepEqual(f.ipc.liveWindows(), [])
  f.window.webContents.mainFrame = { url: 'app://monkeyai' }
  assert.equal(f.ipc.rendererAlive(f.window), true)
  assert.deepEqual(f.ipc.liveWindows(), [f.window])
})

test('异步回执绑定原 frame 及编号；地址或对象复用都不能复活旧请求', () => {
  const f = fixture(), contents = f.window.webContents, original = f.ipc.captureMainFrame(contents)
  assert.equal(f.ipc.mainFrameAlive(contents, original), true)
  contents.mainFrame.routingId++
  assert.equal(f.ipc.mainFrameAlive(contents, original), false)
  const reloaded = f.ipc.captureMainFrame(contents)
  contents.mainFrame.processId++
  assert.equal(f.ipc.mainFrameAlive(contents, reloaded), false)
  const replacement = f.ipc.captureMainFrame(contents)
  contents.mainFrame = { ...contents.mainFrame }
  assert.equal(f.ipc.mainFrameAlive(contents, replacement), false)
  assert.equal(f.ipc.mainFrameAlive(contents, f.ipc.captureMainFrame(contents)), true)
  Object.defineProperty(contents, 'mainFrame', { get() { throw new Error('frame unavailable') } })
  assert.equal(f.ipc.mainFrameAlive(contents, original), false)
  assert.equal(f.ipc.rendererAlive(f.window), false)
})
