/**
 * [INPUT]: 依赖浏览器宿主、下载事件与支持原生圆角的视图替身。
 * [OUTPUT]: 用 POSIX 和 Windows 路径验证重名避让、下载目录、在途路径预留；十语通知按完成时的偏好显示，并保留混排文件名。
 * [POS]: 宿主与界面边界的行为回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { modernPlatformFixture } from './modern-platform-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

// 内嵌浏览器里的下载不弹保存对话框：直接进下载目录、同名加序号、完成后通知并可定位文件，失败也提示。

const require = createRequire(import.meta.url)
const ts = require('typescript')
// 快捷键转发在 hotkeys.test.mjs 里单测，这里只要一个不转发的替身
const hotkeys = { forwardHotkey: () => false }
// DPAPI 解密在 Windows 上才会走到，替身挡住：进程边界由 dpapi.test.mjs 单独验证
const dpapi = { decryptDpapi: () => Promise.reject(new Error('DPAPI 解密不在这个测试里')) }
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

function fixture({ locale = 'zh-CN', pathApi, downloads }) {
  class WebContentsView {
    constructor() {
      this.webContents = { isDestroyed: () => false, isFocused: () => false, setWindowOpenHandler() {}, on() {}, loadURL: async () => {}, close() {}, capturePage: async () => ({ isEmpty: () => true }) }
    }
    setVisible() {}
    setBounds() {}
    setBorderRadius() {}
  }
  const sessions = new Map()
  const session = {
    fromPartition: (name) => {
      if (!sessions.has(name)) {
        const emitter = new EventEmitter()
        Object.assign(emitter, { webRequest: { onBeforeRequest() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, clearStorageData: async () => {}, clearCache: async () => {}, closeAllConnections: async () => {} })
        sessions.set(name, emitter)
      }
      return sessions.get(name)
    },
  }
  const platform = modernPlatformFixture({ WebContentsView, session })
  const module = loadModule(join(desktop, 'browser-host.ts'), { './browser/annotation-markers': { markBrowserAnnotations() {} }, './browser/annotations': { cancelBrowserAnnotation() {} }, './browser/embedded-downloads': loadModule(join(desktop, 'browser/embedded-downloads.ts')), '../platform': platform, 'node:path': pathApi, electron: { WebContentsView, session }, '@monkeyai/host-bridge': bridge, './hotkeys': hotkeys, './ui-scale': { followUiScale() {} }, './preview-page-turn': loadModule(join(desktop, 'preview-page-turn.ts')), './chrome-login': loadModule(join(desktop, 'chrome-login.ts')), './dpapi': dpapi, './browser/popups': loadModule(join(desktop, 'browser/popups.ts'), { '@monkeyai/host-bridge': bridge }), './browser/permissions': { installBrowserPermissions() {}, forgetBrowserPermissions() {} }, './prefs': { readPrefs: () => ({}) }, './locale': loadModule(join(desktop, 'locale.ts')) })
  const existing = new Set()
  const notifications = []
  const revealed = []
  const host = new module.BrowserHost({
    downloadsDir: () => downloads,
    fileExists: (path) => existing.has(path),
    notify: (title, body, onClick) => notifications.push({ title, body, onClick }),
    reveal: (path) => revealed.push(path),
    locale: () => locale,
  })
  const owner = { id: 1, contentView: { addChildView() {}, removeChildView() {} }, isDestroyed: () => false, isFocused: () => true, on() {}, webContents: { getZoomFactor: () => 1, send() {}, focus() {}, isFocused: () => true }, getContentSize: () => [1200, 800] }
  platform.registerWindow(owner)
  const download = (partition, filename) => {
    const item = new EventEmitter()
    item.savePath = null
    item.getFilename = () => filename
    item.setSavePath = (path) => { item.savePath = path; existing.add(path) }
    sessions.get(partition).emit('will-download', {}, item, {})
    return item
  }
  return { module, host, owner, sessions, notifications, revealed, download, existing, setLocale(value) { locale = value } }
}

for (const { name, pathApi, directory, downloads } of [
  { name: 'posix', pathApi: posix, directory: '/dl', downloads: '/downloads' },
  { name: 'win32', pathApi: win32, directory: 'C:\\dl', downloads: 'C:\\downloads' },
]) {
  test(`${name}: unique download paths add a counter for existing names and strip path separators`, () => {
    const { module } = fixture({ pathApi, downloads })
    const taken = new Set(['report.pdf', 'report (1).pdf', 'notes'].map(name => pathApi.join(directory, name)))
    const exists = (path) => taken.has(path)
    assert.equal(module.uniqueDownloadPath(directory, 'report.pdf', exists), pathApi.join(directory, 'report (2).pdf'))
    assert.equal(module.uniqueDownloadPath(directory, 'fresh.zip', exists), pathApi.join(directory, 'fresh.zip'))
    assert.equal(module.uniqueDownloadPath(directory, 'notes', exists), pathApi.join(directory, 'notes (1)'))
    assert.equal(module.uniqueDownloadPath(directory, '../../etc/passwd', exists), pathApi.join(directory, '.._.._etc_passwd'))
    assert.equal(module.uniqueDownloadPath(directory, '..\\..\\etc\\passwd', exists), pathApi.join(directory, '.._.._etc_passwd'))
    assert.equal(module.uniqueDownloadPath(directory, '', exists), pathApi.join(directory, 'download'))
  })

  test(`${name}: browser downloads save into the downloads directory, notify on completion and reveal the file on click`, () => {
    const f = fixture({ pathApi, downloads })
    f.host.navigate(f.owner, { accountId: 'acc', sessionId: 's1' }, 'https://example.com/')
    const partition = 'persist:monkeyai-browser-acc'
    assert.equal(f.sessions.get(partition).listenerCount('will-download'), 1)
    const first = f.download(partition, 'report.pdf')
    assert.equal(first.savePath, pathApi.join(downloads, 'report.pdf'))
    first.emit('done', {}, 'completed')
    assert.equal(f.notifications.length, 1)
    assert.deepEqual([f.notifications[0].title, f.notifications[0].body], ['下载完成', 'report.pdf'])
    f.notifications[0].onClick()
    assert.deepEqual(f.revealed, [pathApi.join(downloads, 'report.pdf')])
    // 同名文件加序号，不覆盖
    const second = f.download(partition, 'report.pdf')
    assert.equal(second.savePath, pathApi.join(downloads, 'report (1).pdf'))
    second.emit('done', {}, 'interrupted')
    assert.deepEqual([f.notifications[1].title, f.notifications[1].body, f.notifications[1].onClick], ['下载失败', 'report (1).pdf', undefined])
    // 用户自己取消的不提示
    f.download(partition, 'skip.bin').emit('done', {}, 'cancelled')
    assert.equal(f.notifications.length, 2)
  })

  test(`${name}: simultaneous downloads reserve distinct paths before files exist`, () => {
    const f = fixture({ pathApi, downloads })
    f.host.navigate(f.owner, { accountId: 'acc', sessionId: 's1' }, 'https://example.com/')
    const partition = 'persist:monkeyai-browser-acc'
    const first = f.download(partition, 'report.pdf')
    f.existing.delete(first.savePath)
    const second = f.download(partition, 'report.pdf')
    assert.equal(second.savePath, pathApi.join(downloads, 'report (1).pdf'))
    first.emit('done', {}, 'cancelled')
    const third = f.download(partition, 'report.pdf')
    assert.equal(third.savePath, pathApi.join(downloads, 'report.pdf'))
  })

  test(`${name}: the download handler is installed once per partition and follows the locale`, () => {
    const f = fixture({ locale: 'en-US', pathApi, downloads })
    f.host.navigate(f.owner, { accountId: 'acc', sessionId: 's1' }, 'https://example.com/')
    f.host.navigate(f.owner, { accountId: 'acc', sessionId: 's2' }, 'https://example.org/')
    f.host.navigate(f.owner, { accountId: 'other', sessionId: 's3' }, 'https://example.net/')
    assert.equal(f.sessions.get('persist:monkeyai-browser-acc').listenerCount('will-download'), 1)
    assert.equal(f.sessions.get('persist:monkeyai-browser-other').listenerCount('will-download'), 1)
    const partition = 'persist:monkeyai-browser-other'
    for (const [locale, complete, interrupted] of [
      ['ar', 'اكتمل التنزيل', 'تعذّر تنزيل الملف'],
      ['de-DE', 'Download abgeschlossen', 'Download fehlgeschlagen'],
      ['en-US', 'Download complete', 'Download failed'],
      ['es-419', 'Descarga completada', 'No se pudo descargar el archivo'],
      ['fr-FR', 'Téléchargement terminé', 'Échec du téléchargement'],
      ['ja-JP', 'ダウンロードが完了しました', 'ダウンロードできませんでした'],
      ['ko-KR', '다운로드 완료', '다운로드 실패'],
      ['ru-RU', 'Скачивание завершено', 'Не удалось скачать файл'],
      ['zh-CN', '下载完成', '下载失败'],
      ['zh-TW', '下載完成', '下載失敗'],
    ]) {
      const filename = 'تقرير-' + locale + '.pdf'
      const first = f.download(partition, filename)
      const second = f.download(partition, filename)
      f.setLocale(locale)
      first.emit('done', {}, 'completed')
      second.emit('done', {}, 'interrupted')
      const [success, failure] = f.notifications.splice(0)
      assert.equal(success.title, complete)
      assert.equal(success.body, filename)
      success.onClick()
      assert.equal(f.revealed.at(-1), first.savePath)
      assert.equal(failure.title, interrupted)
      assert.equal(failure.body, pathApi.basename(second.savePath))
      assert.equal(failure.onClick, undefined)
    }
  })
}
