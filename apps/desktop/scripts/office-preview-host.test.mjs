/**
 * [INPUT]: 依赖 Office 预览宿主源码、Electron 视图替身与文件传输替身；界面缩放控制器在独立测试与真实内核烟测覆盖。
 * [OUTPUT]: 验证缓存和上传、视图隔离、撤销、当前预览热切语言、主题与数量上限。覆盖知识库内存原件预览和窗口重载回收。
 * [POS]: 桌面 Office 预览的宿主边界回归；子进程监督由独立测试覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable, Writable } from 'node:stream'
import { createRequire } from 'node:module'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// office 预览视图与 create 流程：stat 指纹 → 大小检测 → 源字节缓存 → 拉取 → ensureOfficePreview → 后台上传 → 登记视图。
// 视图安全姿势与 html-preview-host 同款：独立分区、拒绝权限、跨 origin 导航拦截。

const require = createRequire(import.meta.url)
const ts = require('typescript')
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))
const tick = () => new Promise(resolve => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 4; i++) await tick() }

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : require(id), module.exports, module)
  return module.exports
}

function httpMock() {
  const gets = [], posts = [], deletes = []
  class Req extends Writable {
    constructor() { super(); this.chunks = [] }
    _write(chunk, _enc, cb) { this.chunks.push(Buffer.from(chunk)); cb() }
  }
  const client = {
    get(url, cb) {
      gets.push(String(url))
      const request = new Req()
      const response = Readable.from([Buffer.from('source-bytes')])
      response.statusCode = 200
      queueMicrotask(() => cb(response))
      return request
    },
    request(url, options, cb) {
      const request = new Req()
      if (options.method === 'POST') posts.push({ url: String(url), options, request })
      if (options.method === 'DELETE') deletes.push(String(url))
      const response = Readable.from([])
      queueMicrotask(() => { if (cb) cb(response); if (options.method === 'DELETE') request.emit('close') })
      return request
    },
  }
  return { client, gets, posts, deletes }
}

function fixture() {
  const views = []
  let locale = 'ja-JP'
  const prefsListeners = new Set()
  const changeLocale = tag => {
    locale = tag
    for (const listener of prefsListeners) listener({ locale }, { locale })
  }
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
      this.emulated = []
      this.scripts = []
      this.loads = []
      this.webContents = {
        isDestroyed: () => view.destroyed,
        isFocused: () => view.activeFocus === true,
        setWindowOpenHandler: handler => { view.windowOpen = handler },
        on: (name, listener) => { view.listeners[name] = listener },
        once: (name, listener) => { view.listeners[name] = listener },
        loadURL: async url => { view.url = url; view.loads.push(url); view.listeners['did-finish-load']?.() },
        getURL: () => view.url || '',
        executeJavaScript: async code => { view.scripts.push(code) },
        focus: () => {
          view.focused++
          view.activeFocus = true
          if (view.owner) view.owner.webContents.focused = false
        },
        close: () => { view.destroyed = true; view.listeners.destroyed?.() },
        capturePage: async () => ({ isEmpty: () => false, toJPEG: () => Buffer.from('jpeg') }),
        debugger: {
          isAttached: () => false,
          attach() {},
          sendCommand: async (method, params) => { view.emulated.push({ method, params }) },
        },
      }
    }
    setVisible(value) { this.visible = value }
    setBounds(value) { this.bounds = value }
    setBorderRadius(value) { this.radius = value }
  }
  const partitions = new Map()
  const session = {
    fromPartition: name => {
      if (!partitions.has(name)) partitions.set(name, { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, clearStorageData: async () => {}, clearCache: async () => {}, closeAllConnections: async () => {} })
      return partitions.get(name)
    },
  }
  const dir = mkdtempSync(join(tmpdir(), 'office-host-'))
  const runtimeCalls = []
  const stat = { current: { path: '/a.docx', exists: true, size: 1024, mtimeMs: 111 } }
  const link = { url: 'http://127.0.0.1:9000/files/grant/a.docx' }
  const runtimeRequest = async (method, params) => {
    runtimeCalls.push({ method, params })
    if (method === '_monkeyai/workspace/stat') return stat.current
    if (method === '_monkeyai/workspace/link') return link
    throw new Error('unexpected method ' + method)
  }
  const endpoint = { baseUrl: 'http://127.0.0.1:54321', token: 'tok' }
  const cache = loadModule(join(desktop, 'office-preview-cache.ts'))
  const http = httpMock()
  const platform = modernPlatformFixture({ WebContentsView, session })
  const module = loadModule(join(desktop, 'office-preview-host.ts'), {
    '../platform': platform,
    electron: { WebContentsView, session, nativeTheme: { shouldUseDarkColors: false, on: () => {} }, app: { getPath: () => dir } },
    './runtime': { runtimeRequest },
    './office-preview-server': { ensureOfficePreview: async () => endpoint, officePreviewEndpoint: () => endpoint },
    './office-preview-cache': cache,
    './hotkeys': { forwardHotkey: () => false },
    './ui-scale': { followUiScale() {} },
    './prefs': {
      readPrefs: () => ({ locale }),
      onPrefsChanged: listener => { prefsListeners.add(listener); return () => prefsListeners.delete(listener) },
    },
    'node:http': http.client,
    'node:https': http.client,
  })
  const owner = () => {
    const added = [], removed = []
    const webContents = Object.assign(new EventEmitter(), {
      focused: true,
      getZoomFactor: () => 1,
      isFocused() { return this.focused },
      focus() { if (window.focused) this.focused = true; window.focusCalls++ },
    })
    const window = Object.assign(new EventEmitter(), {
      id: 1, added, removed, focused: true, focusCalls: 0, webContents,
      contentView: { addChildView(view) { added.push(view); view.owner = window }, removeChildView: view => removed.push(view) },
      isDestroyed: () => false,
      isFocused() { return this.focused },
      setFocused(value) {
        this.focused = value
        this.webContents.focused = value
        this.emit(value ? 'focus' : 'blur')
      },
      getContentSize: () => [1200, 800],
    })
    return platform.registerWindow(window)
  }
  const srcFile = () => { const path = join(dir, 'cached.bin'); writeFileSync(path, 'cached-bytes'); return path }
  return { module, views, owner, runtimeCalls, stat, link, endpoint, http, cache, dir, srcFile, partitions, changeLocale, prefsListeners }
}

const scope = { accountId: 'account-a', sessionId: 'session-a' }

test('the standalone viewer ships complete copy for every desktop locale', async () => {
  const { DESKTOP_LOCALES } = require('@monkeyai/host-bridge')
  const resource = readFileSync(new URL('../../../vendor/docserver/office-preview-server/static/preview-locale.js', import.meta.url), 'utf8')
  const { previewMessages } = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(resource))
  assert.deepEqual(Object.keys(previewMessages).sort(), DESKTOP_LOCALES.map(item => item.value).sort())
  const keys = Object.keys(previewMessages['en-US']).sort()
  for (const copy of Object.values(previewMessages)) {
    assert.deepEqual(Object.keys(copy).sort(), keys)
    for (const key of keys) {
      assert.ok(copy[key].trim())
      assert.deepEqual(copy[key].match(/{\w+}/g)?.sort() ?? [], previewMessages['en-US'][key].match(/{\w+}/g)?.sort() ?? [])
    }
  }
})

test('desktop language reaches only the active preview document without another download or conversion', async () => {
  const f = fixture(), host = new f.module.OfficePreviewHost(), owner = f.owner()
  const { url } = await host.create(owner, scope, '/a.docx')
  const [view] = f.views
  assert.deepEqual(view.loads, [url + '#ja-JP'])
  f.changeLocale('ar')
  assert.match(view.scripts.at(-1), /detail: "ar"/)
  const count = view.scripts.length
  view.url = url.replace('?', '/doc?')
  f.changeLocale('ko-KR')
  assert.equal(view.scripts.length, count)
  view.url = url
  view.listeners['did-finish-load']()
  assert.match(view.scripts.at(-1), /detail: "ko-KR"/)
  assert.equal(view.loads.length, 1)
  assert.equal(f.http.gets.length, 1)
  assert.equal(f.http.posts.length, 1)
  host.revoke(owner, url)
  assert.equal(f.prefsListeners.size, 0)
})

test('remote Office sources use device-scoped cache entries and never call the local runtime', async () => {
  const f = fixture(), host = new f.module.OfficePreviewHost(), owner = f.owner()
  const device = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003' }
  const other = { ...device, machineId: '20000000-0000-4000-8000-000000000003' }
  const downloads = []
  const source = name => ({ size: 12, fingerprint: 'same-size-and-time', assertCurrent() {}, download: async path => { downloads.push(name); writeFileSync(path, name) } })
  const first = await host.create(owner, { ...scope, device }, 'report.docx', source('first-device'))
  await host.create(owner, { ...scope, device }, 'report.docx', source('first-device'))
  await host.create(owner, { ...scope, device: other }, 'report.docx', source('second-device'))
  assert.deepEqual(downloads, ['first-device', 'second-device'])
  assert.deepEqual(f.runtimeCalls, [])
  assert.equal(f.http.gets.length, 0)
  host.release(scope.accountId, scope.sessionId, undefined, true)
  assert.equal(f.views[0].destroyed, false, 'local session deletion must not close a remote preview')
  host.revoke(owner, first.url)
  host.release()
})

test('a remote scope without a trusted source cannot fall back to local files', async () => {
  const f = fixture(), host = new f.module.OfficePreviewHost()
  const device = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003' }
  await assert.rejects(host.create(f.owner(), { ...scope, device }, 'report.docx'), /remote_files_unavailable/)
  assert.deepEqual(f.runtimeCalls, [])
})

test('a target change after source download cannot create a view or a reusable cache entry', async () => {
  const f = fixture(), host = new f.module.OfficePreviewHost()
  const device = { serverId: '10000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000002', machineId: '10000000-0000-4000-8000-000000000003' }
  let current = true
  const source = { size: 5, fingerprint: 'snapshot', assertCurrent() { if (!current) throw new Error('device_target_changed') }, download: async path => { writeFileSync(path, 'bytes'); current = false } }
  await assert.rejects(host.create(f.owner(), { ...scope, device }, 'report.docx', source), /device_target_changed/)
  assert.equal(f.views.length, 0)
  assert.equal(f.cache.cacheGet(f.cache.officeCacheKey({ ...scope, device }, 'report.docx'), 'snapshot'), null)
})

test('a cache miss pulls the linked /files URL, caches it, uploads it, and returns the preview URL', async () => {
  const f = fixture()
  const host = new f.module.OfficePreviewHost()
  const result = await host.create(f.owner(), scope, '/a.docx')
  assert.deepEqual(f.runtimeCalls.map(call => call.method), ['_monkeyai/workspace/stat', '_monkeyai/workspace/link'])
  assert.deepEqual(f.runtimeCalls[0].params, { sessionId: 'session-a', path: '/a.docx' })
  assert.equal(f.http.gets.length, 1)
  assert.match(result.url, /^http:\/\/127\.0\.0\.1:54321\/p\/[a-f0-9]{32}\?t=tok$/)
  assert.match(result.id, /^[a-f0-9]{32}$/)
  await settle()
  assert.equal(f.http.posts.length, 1, 'the source is uploaded in the background')
  assert.equal(f.http.posts[0].options.headers['x-filename'], 'a.docx')
  assert.equal(f.http.posts[0].options.headers['content-length'], '12', 'size is sent so the server can report upload progress')
})

test('a fresh cache hit skips the runtime /files link and the download', async () => {
  const f = fixture()
  const temp = f.srcFile()
  f.cache.cachePut(f.cache.officeCacheKey(scope, '/a.docx'), '1024:111', temp)
  const host = new f.module.OfficePreviewHost()
  await host.create(f.owner(), scope, '/a.docx')
  assert.deepEqual(f.runtimeCalls.map(call => call.method), ['_monkeyai/workspace/stat'])
  assert.equal(f.http.gets.length, 0)
  await settle()
  assert.equal(f.http.posts.length, 1)
})

test('rejects files over the 200 MiB cap before touching the cache or the server', async () => {
  const f = fixture()
  f.stat.current = { path: '/big.docx', exists: true, size: 200 * 1024 * 1024 + 1, mtimeMs: 1 }
  const host = new f.module.OfficePreviewHost()
  await assert.rejects(host.create(f.owner(), scope, '/big.docx'), error => error.message === 'preview_too_large')
  assert.deepEqual(f.runtimeCalls.map(call => call.method), ['_monkeyai/workspace/stat'])
  assert.equal(f.http.gets.length, 0)
  assert.equal(f.views.length, 0)
})

test('rejects a file that does not exist', async () => {
  const f = fixture()
  f.stat.current = { path: '/gone.docx', exists: false, size: 0, mtimeMs: 0 }
  const host = new f.module.OfficePreviewHost()
  await assert.rejects(host.create(f.owner(), scope, '/gone.docx'), error => error.message === 'invalid_path')
  assert.equal(f.views.length, 0)
})

test('the preview view is isolated, denies windows, and only navigates to the preview server origin', async () => {
  const f = fixture()
  f.cache.cachePut(f.cache.officeCacheKey(scope, '/a.docx'), '1024:111', f.srcFile())
  const host = new f.module.OfficePreviewHost()
  const { url } = await host.create(f.owner(), scope, '/a.docx')
  const view = f.views[0]
  assert.equal(view.options.webPreferences.sandbox, true)
  assert.equal(view.options.webPreferences.contextIsolation, true)
  assert.equal(view.options.webPreferences.nodeIntegration, false)
  assert.equal(view.options.webPreferences.partition, 'persist:monkeyai-office-account-a')
  assert.deepEqual(view.windowOpen({ url: 'https://evil.example' }), { action: 'deny' })

  const navigate = target => { let prevented = false; view.listeners['will-navigate']({ preventDefault: () => { prevented = true } }, target); return prevented }
  assert.equal(navigate('https://evil.example/'), true, 'cross-origin navigation is blocked')
  assert.equal(navigate(url), false, 'the preview page itself is allowed')

  const frame = target => { let prevented = false; view.listeners['will-frame-navigate']({ url: target, preventDefault: () => { prevented = true } }); return prevented }
  assert.equal(frame('http://127.0.0.1:9999/x'), true)
  assert.equal(frame('http://127.0.0.1:54321/p/x/doc?t=tok'), false)
})

test('revoke closes the view and best-effort releases the server session', async () => {
  const f = fixture()
  f.cache.cachePut(f.cache.officeCacheKey(scope, '/a.docx'), '1024:111', f.srcFile())
  const owner = f.owner()
  const host = new f.module.OfficePreviewHost()
  const { url } = await host.create(owner, scope, '/a.docx')
  assert.equal(owner.added.length, 1)
  host.revoke(owner, url)
  assert.equal(owner.removed.length, 1)
  assert.equal(f.views[0].destroyed, true)
  await settle()
  assert.equal(f.http.deletes.length, 1)
  assert.match(f.http.deletes[0], /\/p\/[a-f0-9]{32}\?t=tok$/)
})

test('revoke aborts the in-flight upload instead of leaving an orphaned POST', async () => {
  const f = fixture()
  f.cache.cachePut(f.cache.officeCacheKey(scope, '/a.docx'), '1024:111', f.srcFile())
  const owner = f.owner()
  const host = new f.module.OfficePreviewHost()
  const { url } = await host.create(owner, scope, '/a.docx')
  assert.equal(f.http.posts.length, 1)
  assert.equal(f.http.posts[0].request.destroyed, false)
  host.revoke(owner, url)
  assert.equal(f.http.posts[0].request.destroyed, true, 'the in-flight POST is destroyed on revoke')
  await settle()
  assert.equal(f.http.deletes.length, 1, 'the session is still released')
})

test('the preview view gets the current color scheme without taking keyboard focus when shown', async () => {
  const f = fixture()
  f.cache.cachePut(f.cache.officeCacheKey(scope, '/a.docx'), '1024:111', f.srcFile())
  const owner = f.owner()
  const host = new f.module.OfficePreviewHost()
  const { url } = await host.create(owner, scope, '/a.docx')
  host.show(owner, url, { x: 0, y: 0, width: 400, height: 300 })
  assert.equal(f.views[0].focused, 0, 'showing a preview must not take keyboard focus')
  const call = f.views[0].emulated.find(entry => entry.method === 'Emulation.setEmulatedMedia')
  assert.ok(call, 'Emulation.setEmulatedMedia was sent on create')
  assert.deepEqual(call.params.features, [{ name: 'prefers-color-scheme', value: 'light' }])
})

test('a visible Office preview keeps rendering without activating MonkeyAI', async () => {
  const f = fixture()
  f.cache.cachePut(f.cache.officeCacheKey(scope, '/a.docx'), '1024:111', f.srcFile())
  const owner = f.owner(), host = new f.module.OfficePreviewHost()
  const { url } = await host.create(owner, scope, '/a.docx')
  owner.setFocused(false)
  host.show(owner, url, { x: 0, y: 0, width: 400, height: 300 })
  assert.equal(f.views[0].visible, true)
  assert.equal(owner.focusCalls, 0)
})

test('a window keeps at most the per-owner limit and evicts the oldest hidden view', async () => {
  const f = fixture()
  const owner = f.owner()
  const host = new f.module.OfficePreviewHost()
  const limit = f.module.MAX_OFFICE_PREVIEWS_PER_OWNER
  for (let i = 0; i < limit; i++) f.cache.cachePut(f.cache.officeCacheKey(scope, `/f${i}.docx`), '1:1', f.srcFile())
  for (let i = 0; i < limit; i++) await host.create(owner, scope, `/f${i}.docx`)
  assert.equal(f.views.length, limit)
  await host.create(owner, scope, '/extra.docx')
  assert.equal(f.views.length, limit + 1)
  assert.equal(f.views[0].destroyed, true, 'the oldest hidden preview is evicted')
})

test('知识库原件从内存送入转换器，窗口重载释放视图', async () => {
  const f = fixture(), owner = f.owner(), host = new f.module.OfficePreviewHost()
  const bytes = Buffer.from('original file')
  const { url } = await host.openSource(owner, { accountId: scope.accountId }, 'document.docx', bytes, () => {})
  await settle()
  assert.deepEqual(f.runtimeCalls, [])
  assert.equal(f.http.posts.length, 1)
  assert.deepEqual(Buffer.concat(f.http.posts[0].request.chunks), bytes)
  owner.webContents.emit('did-navigate')
  assert.deepEqual(f.http.deletes, [url])
  assert.equal(f.views[0].destroyed, true)
})
