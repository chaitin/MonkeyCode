import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 每个窗口最多保留 MAX_PREVIEWS_PER_OWNER 个预览视图；超出时淘汰最早创建且没在显示的那个。

const require = createRequire(import.meta.url)
const ts = require('typescript')
// 快捷键转发在 hotkeys.test.mjs 里单测，这里只要一个不转发的替身
const hotkeys = { forwardHotkey: () => false }
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

function fixture() {
  const views = []
  class WebContentsView {
    constructor(options) {
      this.options = options
      this.visible = null
      this.bounds = null
      this.destroyed = false
      this.listeners = {}
      this.focused = 0
      views.push(this)
      const view = this
      this.webContents = {
        isDestroyed: () => view.destroyed,
        isFocused: () => view.activeFocus === true,
        setWindowOpenHandler() {},
        on: (name, listener) => { view.listeners[name] = listener },
        loadURL: async () => {},
        focus: () => {
          view.focused++
          view.activeFocus = true
          if (view.owner) view.owner.webContents.focused = false
        },
        close: () => { view.destroyed = true },
        capturePage: async () => ({ isEmpty: () => false, toJPEG: () => Buffer.from('jpeg') }),
      }
    }
    setVisible(value) { this.visible = value }
    setBounds(value) { this.bounds = value }
    setBorderRadius(value) { this.radius = value }
  }
  // 离屏渲染改用隐藏的 BrowserWindow：记进同一份 views 列表，尺寸来自构造参数，render 结束后 destroy
  class BrowserWindow {
    constructor(options) {
      this.options = options
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height }
      this.destroyed = false
      views.push(this)
      const window = this
      const protocol = {
        attached: false,
        isAttached: () => protocol.attached,
        attach: () => { protocol.attached = true },
        detach: () => { protocol.attached = false },
        sendCommand: async (name, params) => { window.captureCommand = { name, params }; return { data: Buffer.from('png').toString('base64') } },
      }
      this.webContents = {
        isDestroyed: () => window.destroyed,
        setWindowOpenHandler() {},
        on() {},
        executeJavaScript: async () => true,
        debugger: protocol,
        invalidate() {},
        capturePage: async () => ({
          isEmpty: () => false,
          getSize: () => ({ width: 2, height: 2 }),
          toBitmap: () => Buffer.from([245, 245, 245, 255, 30, 30, 30, 255, 245, 245, 245, 255, 245, 245, 245, 255]),
          toJPEG: () => Buffer.from('jpeg'),
          toPNG: () => Buffer.from('png'),
        }),
      }
    }
    async loadURL() {}
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true }
  }
  const partitions = new Map()
  const session = {
    fromPartition: name => {
      if (!partitions.has(name)) partitions.set(name, { protocol: { handle() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, clearStorageData: async () => {}, clearCache: async () => {}, closeAllConnections: async () => {} })
      return partitions.get(name)
    },
  }
  const nativeImage = { createFromBuffer: () => ({
    isEmpty: () => false,
    getSize: () => ({ width: 2, height: 2 }),
    toBitmap: () => Buffer.from([245, 245, 245, 255, 30, 30, 30, 255, 245, 245, 245, 255, 245, 245, 245, 255]),
    toPNG: () => Buffer.from('png'),
  }) }
  const module = loadModule(join(desktop, 'html-preview-host.ts'), { electron: { BrowserWindow, WebContentsView, nativeImage, session }, './hotkeys': hotkeys, './preview-page-turn': loadModule(join(desktop, 'preview-page-turn.ts')), './html-preview': loadModule(join(desktop, 'html-preview.ts')) })
  const owner = id => {
    const added = [], removed = [], sent = [], listeners = {}
    const webContents = {
      focused: true,
      getZoomFactor: () => 1,
      send: (...args) => sent.push(args),
      isFocused() { return this.focused },
      focus() { if (window.focused) this.focused = true; window.focusCalls++ },
    }
    const window = {
      id, added, removed, sent, focused: true, focusCalls: 0, webContents,
      contentView: { addChildView(view) { added.push(view); view.owner = window }, removeChildView: view => removed.push(view) },
      isDestroyed: () => false,
      isFocused() { return this.focused },
      on(name, listener) { (listeners[name] ??= []).push(listener) },
      setFocused(value) {
        this.focused = value
        this.webContents.focused = value
        for (const listener of listeners[value ? 'focus' : 'blur'] ?? []) listener()
      },
      getContentSize: () => [1200, 800],
    }
    return window
  }
  return { host: new module.HtmlPreviewHost(), views, owner, limit: module.MAX_PREVIEWS_PER_OWNER }
}
const scope = { accountId: 'account-a', sessionId: 'session-a' }
const alive = views => views.filter(view => !view.destroyed).length

test('interactive HTML keeps game keys; an explicit slide preview forwards page turns without breaking the key cycle', async () => {
  const f = fixture(), window = f.owner(1)
  const url = await f.host.create(window, scope, '/snake.html', '<canvas></canvas>')
  const area = { x: 0, y: 0, width: 400, height: 300 }
  const input = (key, extra = {}) => {
    let prevented = false
    f.views[0].listeners['before-input-event']({ preventDefault: () => { prevented = true } }, { type: 'keyDown', key, ...extra })
    return prevented
  }
  f.host.show(window, url, area)
  assert.equal(f.views[0].focused, 0, 'showing a preview must not take keyboard focus')
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'Enter', 'w', 'a', 's', 'd'])
    assert.equal(input(key), false, `${key} must reach the game`)
  assert.deepEqual(window.sent, [])

  f.host.show(window, url, area, true)
  for (const [key, delta] of [['ArrowRight', 1], ['ArrowLeft', -1], [' ', 1]]) {
    assert.equal(input(key), false)
    assert.deepEqual(window.sent.at(-1), ['workspace:html-preview:turn', delta])
  }
  assert.equal(input('ArrowRight', { meta: true }), false)
  assert.equal(input('ArrowRight', { type: 'keyUp' }), false)
  f.host.show(window, url, area)
  assert.equal(input(' '), false, 'returning to an interactive preview resets page turns')
})

test('a visible HTML preview keeps rendering without activating MonkeyAI', async () => {
  const f = fixture(), window = f.owner(1)
  const url = await f.host.create(window, scope, '/preview.html', '<p>preview</p>')
  window.setFocused(false)
  f.host.show(window, url, { x: 0, y: 0, width: 400, height: 300 })
  assert.equal(f.views[0].visible, true)
  assert.equal(window.focusCalls, 0)
})

test('a window keeps at most the limit of previews and evicts the oldest hidden one first', async () => {
  const f = fixture()
  const window = f.owner(1)
  const urls = []
  for (let i = 0; i < f.limit; i++) urls.push(await f.host.create(window, scope, `/project/page-${i}.html`, '<p>page</p>'))
  assert.equal(alive(f.views), f.limit)
  f.host.show(window, urls[1], { x: 0, y: 0, width: 400, height: 300 })
  urls.push(await f.host.create(window, scope, '/project/extra.html', '<p>extra</p>'))
  assert.equal(alive(f.views), f.limit)
  assert.equal(f.views[0].destroyed, true, 'the oldest hidden preview is gone')
  assert.equal(f.views[1].destroyed, false, 'the preview on screen survives')
  assert.deepEqual(window.removed, [f.views[0]])
  assert.throws(() => f.host.show(window, urls[0], { x: 0, y: 0, width: 10, height: 10 }), /html_preview_unavailable/)
  urls.push(await f.host.create(window, scope, '/project/more.html', '<p>more</p>'))
  assert.equal(f.views[2].destroyed, true, 'eviction skips the visible preview and takes the next oldest')
  assert.equal(f.views[1].destroyed, false)
  f.host.hide(window, urls[1])
  await f.host.create(window, scope, '/project/last.html', '<p>last</p>')
  assert.equal(f.views[1].destroyed, true, 'once hidden the old preview becomes the eviction candidate')
  assert.equal(alive(f.views), f.limit)
})

test('offscreen rendering accepts a large inlined image and captures without waiting for a throttled animation frame', async () => {
  const f = fixture()
  const window = f.owner(1)
  const html = `<img src="data:image/png;base64,${'A'.repeat(3 * 1024 * 1024)}">`
  const dataUrl = await f.host.render(window, scope, '/project/poster.html', html, 1080, 1080)
  assert.equal(dataUrl, 'data:image/png;base64,' + Buffer.from('png').toString('base64'))
  assert.deepEqual(f.views[0].bounds, { x: 0, y: 0, width: 1080, height: 1080 })
  assert.deepEqual(f.views[0].captureCommand, {
    name: 'Page.captureScreenshot',
    params: { format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { x: 0, y: 0, width: 1080, height: 1080, scale: 2 } },
  })
  assert.equal(f.views[0].destroyed, true)
})

test('limits apply per window and revoking an evicted preview is harmless', async () => {
  const f = fixture()
  const first = f.owner(1), second = f.owner(2)
  const urls = []
  for (let i = 0; i < f.limit; i++) urls.push(await f.host.create(first, scope, `/project/a-${i}.html`, '<p>a</p>'))
  for (let i = 0; i < f.limit; i++) await f.host.create(second, scope, `/project/b-${i}.html`, '<p>b</p>')
  assert.equal(alive(f.views), f.limit * 2, 'each window has its own budget')
  await f.host.create(first, scope, '/project/a-extra.html', '<p>a</p>')
  assert.equal(alive(f.views), f.limit * 2)
  assert.equal(f.views[0].destroyed, true)
  assert.equal(f.views[f.limit].destroyed, false, 'the other window is untouched')
  f.host.revoke(first, urls[0])
  f.host.revoke(second, urls[1])
  assert.equal(alive(f.views), f.limit * 2, 'revoking an evicted or foreign preview changes nothing')
  f.host.release(undefined, undefined, 1)
  assert.equal(alive(f.views), f.limit)
})
