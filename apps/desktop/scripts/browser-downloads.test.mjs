/**
 * [INPUT]: 依赖浏览器宿主与下载事件替身。
 * [OUTPUT]: 验证下载目录、完成通知与语言切换。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 内嵌浏览器里的下载不弹保存对话框：直接进下载目录、同名加序号、完成后通知并可定位文件，失败也提示。

const require = createRequire(import.meta.url)
const ts = require('typescript')
// 快捷键转发在 hotkeys.test.mjs 里单测，这里只要一个不转发的替身
const hotkeys = { forwardHotkey: () => false }
const desktop = fileURLToPath(new URL('../src/main/', import.meta.url))

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : createRequire(path)(id), module.exports, module)
  return module.exports
}

const bridge = loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/index.ts', import.meta.url)), {
  './browser-url.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/browser-url.ts', import.meta.url))), './hotkeys.ts': loadModule(fileURLToPath(new URL('../../../packages/host-bridge/src/hotkeys.ts', import.meta.url))),
})

function fixture(locale = 'zh-CN') {
  class WebContentsView {
    constructor() {
      this.webContents = { isDestroyed: () => false, setWindowOpenHandler() {}, on() {}, loadURL: async () => {}, close() {}, capturePage: async () => ({ isEmpty: () => true }) }
    }
    setVisible() {}
    setBounds() {}
  }
  const sessions = new Map()
  const session = {
    fromPartition: (name) => {
      if (!sessions.has(name)) {
        const emitter = new EventEmitter()
        Object.assign(emitter, { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, clearStorageData: async () => {}, clearCache: async () => {}, closeAllConnections: async () => {} })
        sessions.set(name, emitter)
      }
      return sessions.get(name)
    },
  }
  const module = loadModule(join(desktop, 'browser-host.ts'), { electron: { WebContentsView, session }, '@monkeyai/host-bridge': bridge, './hotkeys': hotkeys, './preview-page-turn': loadModule(join(desktop, 'preview-page-turn.ts')), './chrome-login': loadModule(join(desktop, 'chrome-login.ts')), './prefs': { readPrefs: () => ({}) }, './locale': loadModule(join(desktop, 'locale.ts')) })
  const existing = new Set()
  const notifications = []
  const revealed = []
  const host = new module.BrowserHost({
    downloadsDir: () => '/downloads',
    fileExists: (path) => existing.has(path),
    notify: (title, body, onClick) => notifications.push({ title, body, onClick }),
    reveal: (path) => revealed.push(path),
    locale: () => locale,
  })
  const owner = { id: 1, contentView: { addChildView() {}, removeChildView() {} }, isDestroyed: () => false, webContents: { getZoomFactor: () => 1, send() {}, focus() {} }, getContentSize: () => [1200, 800] }
  const download = (partition, filename) => {
    const item = new EventEmitter()
    item.savePath = null
    item.getFilename = () => filename
    item.setSavePath = (path) => { item.savePath = path; existing.add(path) }
    sessions.get(partition).emit('will-download', {}, item, {})
    return item
  }
  return { module, host, owner, sessions, notifications, revealed, download, existing }
}

test('unique download paths add a counter for existing names and strip path separators', () => {
  const { module } = fixture()
  const taken = new Set(['/dl/report.pdf', '/dl/report (1).pdf', '/dl/notes'])
  const exists = (path) => taken.has(path)
  assert.equal(module.uniqueDownloadPath('/dl', 'report.pdf', exists), '/dl/report (2).pdf')
  assert.equal(module.uniqueDownloadPath('/dl', 'fresh.zip', exists), '/dl/fresh.zip')
  assert.equal(module.uniqueDownloadPath('/dl', 'notes', exists), '/dl/notes (1)')
  assert.equal(module.uniqueDownloadPath('/dl', '../../etc/passwd', exists), '/dl/.._.._etc_passwd')
  assert.equal(module.uniqueDownloadPath('/dl', '', exists), '/dl/download')
})

test('browser downloads save into the downloads directory, notify on completion and reveal the file on click', () => {
  const f = fixture()
  f.host.navigate(f.owner, { accountId: 'acc', sessionId: 's1' }, 'https://example.com/')
  const partition = 'persist:monkeyai-browser-acc'
  assert.equal(f.sessions.get(partition).listenerCount('will-download'), 1)
  const first = f.download(partition, 'report.pdf')
  assert.equal(first.savePath, '/downloads/report.pdf')
  first.emit('done', {}, 'completed')
  assert.equal(f.notifications.length, 1)
  assert.deepEqual([f.notifications[0].title, f.notifications[0].body], ['下载完成', 'report.pdf'])
  f.notifications[0].onClick()
  assert.deepEqual(f.revealed, ['/downloads/report.pdf'])
  // 同名文件加序号，不覆盖
  const second = f.download(partition, 'report.pdf')
  assert.equal(second.savePath, '/downloads/report (1).pdf')
  second.emit('done', {}, 'interrupted')
  assert.deepEqual([f.notifications[1].title, f.notifications[1].body, f.notifications[1].onClick], ['下载失败', 'report (1).pdf', undefined])
  // 用户自己取消的不提示
  f.download(partition, 'skip.bin').emit('done', {}, 'cancelled')
  assert.equal(f.notifications.length, 2)
})

test('the download handler is installed once per partition and follows the locale', () => {
  const f = fixture('en-US')
  f.host.navigate(f.owner, { accountId: 'acc', sessionId: 's1' }, 'https://example.com/')
  f.host.navigate(f.owner, { accountId: 'acc', sessionId: 's2' }, 'https://example.org/')
  f.host.navigate(f.owner, { accountId: 'other', sessionId: 's3' }, 'https://example.net/')
  assert.equal(f.sessions.get('persist:monkeyai-browser-acc').listenerCount('will-download'), 1)
  assert.equal(f.sessions.get('persist:monkeyai-browser-other').listenerCount('will-download'), 1)
  f.download('persist:monkeyai-browser-other', 'file.txt').emit('done', {}, 'completed')
  assert.equal(f.notifications[0].title, 'Download complete')
})
