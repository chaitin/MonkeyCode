/**
 * [INPUT]: 依赖真实工作台协调器、现代平台、页面宿主、IPC 和 Electron 视图替身。
 * [OUTPUT]: 验证单窗口切换、含裁切层的原生预览复用、页面移动、普通激活与设置返回、通知定位及账号清理的隔离。
 * [POS]: 工作台显示与原生权限边界回归；复用实际协调代码，不重建业务实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url), ts = require('typescript')
const target = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003', name: 'Windows', transport: 'relay' }
const other = { ...target, machineId: '10000000-0000-4000-8000-000000000004', name: 'Linux' }

function fixture() {
  const windows = [], pages = [], handlers = new Map()
  let platform
  class Contents extends EventEmitter {
    mainFrame = { url: 'app://monkeyai' }
    sent = []
    dead = false
    title = 'MonkeyAI'
    draft = ''
    focusCount = 0
    getTitle() { return this.title }
    isDestroyed() { return this.dead }
    send(...value) { this.sent.push(value) }
    focus() { this.focused = true; this.focusCount++; this.emit('focus') }
    close() { this.dead = true; this.emit('destroyed') }
  }
  class View {
    children = []; visible = false
    addChildView(view) { this.children.push(view) }
    removeChildView(view) { this.children = this.children.filter(child => child !== view) }
    setBounds(value) { this.bounds = value }
    setVisible(value) { this.visible = value }
  }
  class Window extends EventEmitter {
    webContents = new Contents(); contentView = new View(); dead = false; focused = false; size = [1000, 700]
    constructor() { super(); this.id = windows.length + 1; windows.push(this); platform.registerWindow(this) }
    isDestroyed() { return this.dead }
    isVisible() { return true }
    isFocused() { return this.focused }
    isMinimized() { return false }
    getContentSize() { return this.size }
    setTitle(value) { this.title = value }
    show() {}
    restore() {}
    focus() { for (const window of windows) window.focused = window === this }
    destroy() { if (!this.dead) { this.dead = true; this.emit('closed') } }
  }
  const electron = {
    View, WebContentsView: class extends View { webContents = new Contents() }, ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: {
      getAllWindows: () => windows.filter(window => !window.dead),
      fromWebContents: contents => windows.find(window => window.webContents === contents) ?? windows[0],
    },
  }
  platform = modernPlatformFixture(electron)
  const modules = new Map()
  function load(name) {
    if (modules.has(name)) return modules.get(name)
    const file = new URL(`../src/main/${name}.ts`, import.meta.url)
    const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
    const module = { exports: {} }
    new Function('require', 'exports', 'module', code)(id => id === 'electron' ? electron : id === '../platform' ? platform : id.startsWith('./') ? load(id.slice(2)) : require(id), module.exports, module)
    modules.set(name, module.exports)
    return module.exports
  }
  const { DeviceWorkbench } = load('device-workbench'), { DeviceWorkbenches } = load('device-workbenches'), ipc = load('ipc')
  const main = new Window()
  let manager
  const local = new DeviceWorkbench(main, {}, value => manager.activate(value), undefined, true)
  manager = new DeviceWorkbenches({
    local: () => local,
    window: () => new Window(),
    page: (window, device) => {
      const workbench = new DeviceWorkbench(window, {}, value => manager.activate(value), device.name)
      pages.push(workbench)
      return workbench
    },
  })
  manager.activate(local)
  const event = owner => ({ sender: owner.webContents, senderFrame: owner.webContents.mainFrame })
  const container = owner => owner.nativeWindow().contentView.children.find(view => view.children[0]?.webContents === owner.webContents)
  return { main, local, manager, pages, windows, ipc, event, Contents, View, container, platform: platform.desktopPlatform() }
}

test('switching devices reuses the exact page and its native preview container', () => {
  const f = fixture()
  f.manager.open(target, false)
  const win = f.pages[0], frame = win.webContents.mainFrame, nativePreview = f.platform.createView(win.id, 'preview')
  win.webContents.draft = 'unfinished input'
  nativePreview.setVisible(true)
  f.manager.open(other, false)
  assert.equal(win.isFocused(), false)
  assert.equal(f.local.isFocused(), false)
  f.manager.open(target, false)
  assert.equal(f.pages.length, 2)
  assert.equal(f.windows.length, 1)
  assert.equal(win.webContents.mainFrame, frame)
  assert.equal(win.webContents.draft, 'unfinished input')
  const containsPreview = view => view.webContents === nativePreview.webContents || view.children?.some(containsPreview)
  assert.ok(containsPreview(f.container(win)))
  assert.equal(win.isFocused(), true)
  assert.equal(f.pages[1].isFocused(), false)
  assert.notEqual(win.id, f.pages[1].id)
  assert.notEqual(f.local.id, -1, 'the existing offscreen render owner remains reserved')
  assert.equal(f.ipc.trustedWorkspace(f.event(win)), win)
  assert.equal(f.ipc.trustedWindow(f.event(win)), f.main)
})

test('the application page belongs inside its visible container instead of underneath an empty full-window layer', () => {
  const f = fixture()
  assert.notEqual(f.local.webContents, f.main.webContents)
  assert.equal(f.container(f.local).children[0].webContents, f.local.webContents)
  assert.equal(f.ipc.applicationWorkspace(), f.local)
  f.manager.open(target, false)
  assert.equal(f.container(f.local).visible, false)
  assert.equal(f.container(f.local).children[0].visible, false)
  assert.equal(f.ipc.applicationWorkspace(), f.local, 'local browser capabilities keep their application owner')
  f.manager.openSettings(f.pages[0].webContents, 'appearance')
  assert.equal(f.container(f.local).children[0].visible, true)
  assert.equal(f.ipc.trustedWorkspace(f.event(f.local)), f.local)
})

test('opening a separate window and bringing it back moves the page without closing its frame', () => {
  const f = fixture()
  f.manager.open(target, false)
  const win = f.pages[0], frame = win.webContents.mainFrame
  f.manager.open(target, true)
  const popup = f.windows[1]
  assert.equal(f.ipc.trustedWindow(f.event(win)), popup)
  assert.equal(win.webContents.mainFrame, frame)
  assert.equal(f.local.isVisible(), true)
  f.manager.open(target, true)
  assert.equal(f.windows.length, 2)
  f.manager.open(target, false)
  assert.equal(popup.dead, true)
  assert.equal(win.isDestroyed(), false)
  assert.equal(f.ipc.trustedWindow(f.event(win)), f.main)
  assert.equal(win.webContents.mainFrame, frame)
  assert.equal(f.pages.length, 1)
})

test('account settings return to the originating device, while an explicit selection supersedes that return', () => {
  const f = fixture()
  f.manager.open(target, false)
  const win = f.pages[0]
  assert.deepEqual(win.webContents.sent.at(-1), ['devices:activated', 'workbench'])
  f.manager.openSettings(win.webContents, 'skills')
  assert.equal(f.local.isFocused(), true)
  assert.deepEqual(f.local.webContents.sent.at(-1), ['settings:open', 'skills'])
  f.manager.closeSettings(f.local.webContents)
  assert.equal(win.isFocused(), true)
  assert.deepEqual(win.webContents.sent.at(-1), ['devices:activated', 'settings'])
  f.manager.openSettings(win.webContents, 'devices')
  f.manager.open(other, false)
  assert.deepEqual(f.pages[1].webContents.sent.at(-1), ['devices:activated', 'settings'])
  f.manager.closeSettings(f.local.webContents)
  assert.equal(f.pages[1].isFocused(), true)
  assert.equal(win.isFocused(), false)
})

test('a background notification can activate only its original workbench', () => {
  const f = fixture()
  f.manager.open(target, false)
  const win = f.pages[0]
  f.manager.open(other, false)
  win.show()
  assert.equal(win.isFocused(), true)
  assert.equal(f.pages[1].isFocused(), false)
  assert.equal(f.main.title, 'Windows · MonkeyAI')
})

test('account cleanup closes every remote page and revokes its native entry without touching the local page', () => {
  const f = fixture()
  f.manager.open(target, false)
  f.manager.open(other, true)
  const events = f.pages.map(f.event)
  f.manager.clear()
  assert.equal(f.pages.every(value => value.isDestroyed()), true)
  assert.equal(f.local.isDestroyed(), false)
  assert.equal(f.local.isFocused(), true)
  for (const event of events) assert.throws(() => f.ipc.trustedWorkspace(event), /invalid_sender/)
  assert.equal(f.windows[1].dead, true)
})

test('sharing the native window does not give preview pages or child frames access to IPC', () => {
  const f = fixture()
  f.manager.open(target, false)
  const win = f.pages[0], untrusted = new f.Contents()
  assert.throws(() => f.ipc.trustedWindow({ ...f.event(win), senderFrame: {} }), /invalid_sender/)
  assert.throws(() => f.ipc.trustedWindow({ sender: untrusted, senderFrame: untrusted.mainFrame }), /invalid_sender/)
  assert.ok(f.ipc.liveWindows().includes(win))
})

test('closing a workbench releases only that device page and allows reopening it', () => {
  const f = fixture()
  f.manager.open(target, false)
  f.manager.open(other, false)
  const win = f.pages[0], linux = f.pages[1]
  f.manager.close(win.webContents)
  assert.equal(win.isDestroyed(), true)
  assert.equal(linux.isFocused(), true)
  assert.equal(f.manager.has(target), false)
  f.manager.close(linux.webContents)
  assert.equal(f.local.isFocused(), true)
  f.manager.open(target, false)
  assert.equal(f.pages.length, 3)
  assert.equal(f.pages[2].isDestroyed(), false)
})

test('closing a dialog in the hidden application page cannot steal the visible device keyboard focus', () => {
  const f = fixture()
  f.manager.open(target, false)
  const win = f.pages[0], before = win.webContents.focusCount
  f.local.webContents.focus()
  assert.equal(win.webContents.focusCount, before + 1)
  assert.equal(win.isFocused(), true)
})
