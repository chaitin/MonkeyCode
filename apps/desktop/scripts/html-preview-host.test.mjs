/**
 * [INPUT]: 依赖宿主源码、现代平台与原生视图替身；界面缩放控制器在独立测试与真实内核烟测覆盖。
 * [OUTPUT]: 验证宿主生命周期、隔离、交互与截图分阶段诊断。
 * [POS]: 主进程宿主回归；平台调用经过真实现代适配器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 覆盖预览生命周期、输出尺寸和格式；不透明图用 JPEG，任何透明度保留 PNG，回退路径遵循同一规则。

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

function fixture({ deviceScaleFactor = 1, failCommand, alpha = 255, stallFrames = false, failLoad = false, failFonts = false, stallCommand, stallCapture = false, stallFonts = false, failConstruction = false, onLog } = {}) {
  const logs = []
  const views = []
  const resizes = []
  const jpegQualities = []
  const image = (width, height) => ({
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    toBitmap: () => Buffer.from([245, 245, 245, 255, 30, 30, 30, 255, 245, 245, 245, 255, 245, 245, 245, alpha]),
    toPNG: () => Buffer.from(JSON.stringify({ width, height })),
    toJPEG: quality => { jpegQualities.push(quality); return Buffer.from(JSON.stringify({ width, height })) },
    resize: options => { resizes.push({ from: { width, height }, ...options }); return image(options.width, options.height) },
  })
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
      if (failConstruction) throw new Error('window construction failed')
      this.options = options
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height }
      this.destroyed = false
      views.push(this)
      const window = this
      this.id = views.length
      this.listeners = {}
      window.webListeners = {}
      window.deviceScaleFactor = deviceScaleFactor
      window.commands = []
      window.fallbackCaptures = 0
      const protocol = {
        attached: false,
        isAttached: () => protocol.attached,
        attach: () => { protocol.attached = true },
        detach: () => { protocol.attached = false },
        sendCommand: async (name, params) => {
          window.commands.push({ name, params })
          if (name === stallCommand) return new Promise(() => {})
          if (name === failCommand) throw new Error('capture command failed')
          if (name === 'Emulation.setDeviceMetricsOverride') {
            window.deviceScaleFactor = params.deviceScaleFactor
            return {}
          }
          if (name === 'Emulation.setDefaultBackgroundColorOverride') return {}
          assert.equal(name, 'Page.captureScreenshot')
          window.captureCommand = { name, params }
          return { data: image(params.clip.width * params.clip.scale * window.deviceScaleFactor, params.clip.height * params.clip.scale * window.deviceScaleFactor).toPNG().toString('base64') }
        },
      }
      this.webContents = {
        isDestroyed: () => window.destroyed,
        setWindowOpenHandler() {},
        id: views.length,
        getOSProcessId: () => 12345,
        on: (name, listener) => { window.webListeners[name] = listener },
        // stallFrames 模拟隐藏窗口不进合成器：rAF 永不触发
        executeJavaScript: async script => stallFrames && String(script).includes('requestAnimationFrame') ? new Promise(() => {}) : true,
        debugger: protocol,
        invalidate() {},
        capturePage: async () => {
          window.fallbackCaptures++
          if (stallCapture) return new Promise(() => {})
          return image(options.width * deviceScaleFactor, options.height * deviceScaleFactor)
        },
      }
    }
    async loadURL() {
      if (failLoad) throw new Error('load failed with private page content')
      this.webListeners['did-finish-load']?.()
    }
    on(name, listener) { this.listeners[name] = listener }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true; this.listeners.closed?.(); this.webListeners.destroyed?.() }
  }
  const partitions = new Map()
  const session = {
    fromPartition: name => {
      if (!partitions.has(name)) partitions.set(name, { protocol: { handle() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, clearStorageData: async () => {}, clearCache: async () => {}, closeAllConnections: async () => {} })
      return partitions.get(name)
    },
  }
  const nativeImage = { createFromBuffer: buffer => {
    const { width, height } = JSON.parse(buffer.toString())
    return image(width, height)
  } }
  const platform = modernPlatformFixture({ BrowserWindow, WebContentsView, nativeImage, session })
  const module = loadModule(join(desktop, 'html-preview-host.ts'), { '@monkeyai/capability-kit': { ...loadModule(join(desktop, '../../../../packages/capability-kit/src/preview-trace.ts')), ...loadModule(join(desktop, '../../../../packages/capability-kit/src/preview-task.ts')) }, '../platform': platform, electron: platform.electron, './poster-fonts': { preparePosterFonts: async () => { if (stallFonts) return new Promise(() => {}); if (failFonts) throw new Error('private font text') } }, './poster-font-assets': { loadPosterFontCss: () => '', POSTER_FONT_FAMILIES: [] }, './hotkeys': hotkeys, './ui-scale': { followUiScale() {} }, './preview-page-turn': loadModule(join(desktop, 'preview-page-turn.ts')), './html-preview': loadModule(join(desktop, 'html-preview.ts')), './preview-image': loadModule(join(desktop, 'preview-image.ts')) })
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
    return platform.registerWindow(window)
  }
  return { host: new module.HtmlPreviewHost(line => { const event = JSON.parse(line.slice('[preview-trace] '.length)); logs.push(event); onLog?.(event) }), logs, views, resume() { stallCommand = undefined; stallCapture = false; stallFonts = false }, owner, resizes, jpegQualities, limit: module.MAX_PREVIEWS_PER_OWNER }
}

test('display previews and exports of the same file use different sessions so interface zoom cannot change output size', async () => {
  const f = fixture(), owner = f.owner(1), scope = { accountId: 'account', sessionId: 'session' }
  await f.host.create(owner, scope, 'poster.html', '<p>Poster</p>')
  const result = await f.host.render(owner.id, scope, 'poster.html', '<p>Poster</p>', 800, 600)
  assert.equal(f.views[0].options.webPreferences.partition, 'persist:monkeyai-preview-account')
  assert.equal(f.views[1].options.webPreferences.partition, 'monkeyai-preview-render-account')
  assert.deepEqual(JSON.parse(Buffer.from(result.split(',')[1], 'base64').toString()), { width: 800, height: 600 })
})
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
  assert.deepEqual(JSON.parse(Buffer.from(dataUrl.split(',')[1], 'base64').toString()), { width: 1080, height: 1080 })
  assert.deepEqual(f.views[0].bounds, { x: 0, y: 0, width: 1080, height: 1080 })
  assert.deepEqual(f.views[0].captureCommand, {
    name: 'Page.captureScreenshot',
    params: { format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { x: 0, y: 0, width: 1080, height: 1080, scale: 1 } },
  })
  assert.match(dataUrl, /^data:image\/jpeg;base64,/)
  assert.equal(f.views[0].destroyed, true)
})

test('a hidden window whose animation frames never fire still renders instead of hanging', async () => {
  // Windows Server + Electron 22 上隐藏窗口不进合成器，requestAnimationFrame 永不触发；
  // 没有上限时 render 会一直等，外层 30s 看门狗报「timeout: render」。
  const f = fixture({ stallFrames: true })
  const dataUrl = await f.host.render(1, scope, '/project/stalled.html', '<h1>stalled</h1>', 320, 240)
  assert.match(dataUrl, /^data:image\/jpeg;base64,/)
  assert.deepEqual(JSON.parse(Buffer.from(dataUrl.split(',')[1], 'base64').toString()), { width: 320, height: 240 })
  assert.equal(f.views[0].destroyed, true)
})

for (const deviceScaleFactor of [1, 2]) {
  for (const failCommand of [undefined, 'Page.captureScreenshot', 'Emulation.setDeviceMetricsOverride', 'Emulation.setDefaultBackgroundColorOverride']) {
    for (const alpha of [255, 128, 0]) {
      test(`offscreen image preserves size and alpha ${alpha} at DPR ${deviceScaleFactor} with ${failCommand ?? 'normal capture'}`, async () => {
        const f = fixture({ deviceScaleFactor, failCommand, alpha })
        const dataUrl = await f.host.render(1, scope, '/project/poster.html', '<h1>poster</h1>', 1080, 1920)
        const size = JSON.parse(Buffer.from(dataUrl.split(',')[1], 'base64').toString())
        assert.deepEqual(size, { width: 1080, height: 1920 })
        assert.ok(dataUrl.startsWith(`data:image/${alpha === 255 ? 'jpeg' : 'png'};base64,`))
        assert.deepEqual(f.jpegQualities, alpha === 255 ? [95] : [])
        assert.equal(f.views[0].options.transparent, true)
        assert.equal(f.views[0].options.backgroundColor, '#00000000')
        assert.deepEqual(f.views[0].commands[0], {
          name: 'Emulation.setDeviceMetricsOverride',
          params: { width: 1080, height: 1920, deviceScaleFactor: 1, mobile: false },
        })
        assert.equal(f.views[0].fallbackCaptures, failCommand ? 1 : 0)
        assert.deepEqual(f.resizes, failCommand ? [{ from: { width: 1080 * deviceScaleFactor, height: 1920 * deviceScaleFactor }, width: 1080, height: 1920, quality: 'best' }] : [])
        assert.equal(f.views[0].webContents.debugger.isAttached(), false)
        assert.equal(f.views[0].destroyed, true)
      })
    }
  }
}

test('render diagnostics identify capture, fallback, process events and cleanup without page contents', async () => {
  const f = fixture({ failCommand: 'Page.captureScreenshot' })
  const id = '00000000-0000-4000-8000-000000000001'
  await f.host.render(1, scope, 'private-path.html', '<p>private-page</p>', 320, 240, id)
  const statuses = stage => f.logs.filter(event => event.stage === stage).map(event => event.status)
  assert.deepEqual(statuses('capture-screenshot'), ['start', 'error'])
  assert.deepEqual(statuses('capture-page'), ['start', 'done'])
  assert.deepEqual(statuses('window-cleanup'), ['start', 'done'])
  assert.ok(f.logs.every(event => event.request_id === id))
  assert.equal(f.logs.find(event => event.stage === 'page-load' && event.status === 'metadata').renderer_pid, 12345)
  f.views[0].listeners.unresponsive()
  f.views[0].listeners.responsive()
  f.views[0].webListeners['render-process-gone']({}, { reason: 'crashed', exitCode: 9 })
  assert.deepEqual(statuses('window').slice(-2), ['unresponsive', 'responsive'])
  assert.ok(f.logs.some(event => event.stage === 'renderer' && event.reason === 'crashed' && event.exit_code === 9))
  assert.ok(!JSON.stringify(f.logs).includes('private-'))
})

for (const failure of ['load', 'fonts']) {
  test('render failure in ' + failure + ' records the failing stage and window cleanup', async () => {
    const f = fixture({ failLoad: failure === 'load', failFonts: failure === 'fonts' })
    await assert.rejects(f.host.render(1, scope, 'private.html', '<body data-monkeyai-poster-preview>private</body>', 320, 240))
    const stage = failure === 'load' ? 'page-load' : 'poster-fonts'
    assert.ok(f.logs.some(event => event.stage === stage && event.status === 'error'))
    assert.ok(f.logs.some(event => event.stage === 'window-cleanup' && event.status === 'done'))
    assert.ok(f.views[0].destroyed)
    assert.ok(!JSON.stringify(f.logs).includes('private'))
  })
}

for (const stage of ['Page.captureScreenshot', 'Emulation.setDeviceMetricsOverride', 'capturePage', 'fonts']) {
  test('a hung ' + stage + ' expires, destroys its window and allows the next screenshot', async t => {
    const timeout = globalThis.setTimeout
    t.mock.method(globalThis, 'setTimeout', (run, delay, ...args) => timeout(run, delay === 50_000 ? 25 : delay, ...args))
    const f = fixture({
      stallCommand: stage.startsWith('Page.') || stage.startsWith('Emulation.') ? stage : undefined,
      failCommand: stage === 'capturePage' ? 'Page.captureScreenshot' : undefined,
      stallCapture: stage === 'capturePage', stallFonts: stage === 'fonts',
    })
    const html = stage === 'fonts' ? '<body data-monkeyai-poster-preview>poster</body>' : '<p>preview</p>'
    await assert.rejects(f.host.render(1, scope, 'page.html', html, 320, 240), /canvas_preview_timeout/)
    assert.equal(f.views[0].destroyed, true)
    assert.equal(f.host.renders.size, 0)
    assert.ok(f.logs.some(event => event.stage === 'window-cleanup' && event.status === 'done'))
    f.resume()
    const next = await f.host.render(1, scope, 'next.html', '<p>next</p>', 320, 240)
    assert.match(next, /^data:image/)
    assert.equal(f.views[1].destroyed, true)
  })
}

for (const action of ['abort', 'release', 'account-switch', 'crash', 'closed']) {
  test('a screenshot ends immediately on ' + action, { timeout: 2_000 }, async () => {
    const entered = Promise.withResolvers()
    const f = fixture({ stallCommand: 'Page.captureScreenshot', onLog: event => { if (event.stage === 'capture-screenshot' && event.status === 'start') entered.resolve() } })
    const controller = new AbortController()
    const render = f.host.render(1, scope, 'page.html', '<p>preview</p>', 320, 240, 'request', controller.signal)
    const failed = assert.rejects(render)
    await entered.promise
    if (action === 'abort') controller.abort(new Error('caller cancelled'))
    if (action === 'release') f.host.release(scope.accountId, scope.sessionId)
    if (action === 'account-switch') f.host.retainAccount('another-account')
    if (action === 'crash') f.views[0].webListeners['render-process-gone']({}, { reason: 'crashed', exitCode: 1 })
    if (action === 'closed') f.views[0].destroy()
    await failed
    assert.equal(f.views[0].destroyed, true)
    assert.equal(f.host.renders.size, 0)
    assert.equal(f.views[0].fallbackCaptures, 0, 'cancelled work must not start fallback capture')
  })
}

test('window construction failure revokes its temporary document', async t => {
  const f = fixture({ failConstruction: true })
  const revoke = t.mock.method(f.host.documents, 'revoke')
  await assert.rejects(f.host.render(1, scope, 'page.html', '<p>preview</p>', 320, 240), /construction failed/)
  assert.equal(revoke.mock.callCount(), 1)
  assert.equal(f.host.renders.size, 0)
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
