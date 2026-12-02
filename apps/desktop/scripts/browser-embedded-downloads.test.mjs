/**
 * [INPUT]: 依赖内置下载跟踪器、页面适配器与原生下载替身。
 * [OUTPUT]: 验证下载状态、文件路径、取消、授权隔离及迟到事件清理。
 * [POS]: 内置浏览器下载工具的边界与派发回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as protocol from '@monkeyai/protocol/browser'

const require = createRequire(import.meta.url)
const ts = require('typescript')
function load(name, dependencies = {}) {
  const path = fileURLToPath(new URL('../src/main/browser/' + name + '.ts', import.meta.url))
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id === '@monkeyai/protocol/browser' ? protocol : id in dependencies ? dependencies[id] : id === './debugger-session' ? load('debugger-session') : require(id), module.exports, module)
  return module.exports
}
const { EmbeddedDownloads } = load('embedded-downloads')
const url = 'https://example.test/file'

function fixture() {
  const files = new Set(), requests = [], events = [], saved = []
  const downloads = new EmbeddedDownloads(path => files.has(path))
  const contents = Object.assign(new EventEmitter(), { id: 7, isDestroyed: () => false, downloadURL: input => requests.push(input) })
  const signal = new AbortController()
  const item = (chain = [url]) => Object.assign(new EventEmitter(), {
    state: 'progressing', bytes: 0, total: 100, path: '', cancels: 0,
    getURLChain: () => chain, getFilename: () => 'server.bin',
    getState() { return this.state }, getReceivedBytes() { return this.bytes }, getTotalBytes() { return this.total },
    getSavePath() { return this.path },
    cancel() { this.cancels++; this.state = 'cancelled'; this.emit('done', {}, 'cancelled') },
    finish(state = 'completed') { this.state = state; this.bytes = 100; if (state === 'completed') files.add(this.path); this.emit('done', {}, state) },
  })
  const accept = (download, source = contents) => downloads.accept(download, source, filename => { download.path = '/downloads/' + filename; saved.push(filename) })
  const start = (grant = 'grant', source = contents, input = url, filename) => downloads.start(grant, source, input, filename, signal.signal, value => events.push(value))
  return { files, requests, events, saved, downloads, contents, signal, item, accept, start }
}

test('downloads report real progress and expose a local path only after a complete, existing file', async () => {
  const f = fixture()
  const pending = f.start('grant', f.contents, url + '#fragment', 'report.pdf')
  const item = f.item()
  assert.equal(f.accept(item), true)
  const result = await pending
  assert.deepEqual(f.requests, [url])
  assert.equal(result.state, 'in_progress')
  assert.equal(result.name, 'report.pdf')
  assert.equal(result.path, undefined)
  item.bytes = 37
  item.emit('updated', {}, 'progressing')
  assert.equal(f.events.at(-1).receivedBytes, 37)
  assert.equal(f.downloads.list('grant')[0].receivedBytes, 37)
  item.finish()
  assert.equal(f.events.at(-1).state, 'complete')
  assert.equal(f.downloads.list('grant')[0].path, '/downloads/report.pdf')
  f.files.clear()
  assert.equal(f.downloads.list('grant')[0].path, undefined)
  f.downloads.cancel('grant', result.id)
  assert.equal(item.cancels, 0, 'cancelling a completed task must not touch its file')
})

test('queries and cancellation cannot access another grant or native user download', async () => {
  const f = fixture()
  const pending = f.start()
  const user = f.item(['https://example.test/user-download'])
  assert.equal(f.accept(user), false)
  assert.equal(user.cancels, 0)
  const otherPage = f.item()
  assert.equal(f.accept(otherPage, new EventEmitter()), false)
  const item = f.item()
  f.accept(item)
  const result = await pending
  assert.deepEqual(f.downloads.list('another-grant'), [])
  assert.throws(() => f.downloads.cancel('another-grant', result.id), /download_not_owned/)
  assert.throws(() => f.downloads.cancel('grant', 'unknown-id'), /download_not_owned/)
  const cancelled = f.downloads.cancel('grant', result.id)
  assert.equal(cancelled.state, 'interrupted')
  assert.equal(cancelled.error, 'cancelled')
  assert.equal(cancelled.path, undefined)
  assert.equal(item.cancels, 1)
})

test('failed downloads never expose a usable path', async () => {
  const f = fixture()
  const pending = f.start()
  const item = f.item()
  f.accept(item)
  await pending
  item.finish('interrupted')
  const [result] = f.downloads.list('grant')
  assert.equal(result.state, 'interrupted')
  assert.equal(result.error, 'download_interrupted')
  assert.equal(result.path, undefined)
})

test('revocation cancels only owned unfinished downloads and preserves completed files', async () => {
  const f = fixture()
  const completed = f.start(), first = f.item()
  f.accept(first); await completed; first.finish()
  const active = f.start(), second = f.item()
  f.accept(second); await active
  const other = f.start('other'), third = f.item()
  f.accept(third); await other
  f.downloads.revoke('grant')
  assert.equal(first.cancels, 0)
  assert.equal(second.cancels, 1)
  assert.equal(third.cancels, 0)
  assert.equal(f.files.has(first.path), true)
  assert.deepEqual(f.downloads.list('grant'), [])
  assert.equal(f.downloads.list('other').length, 1)
})

for (const action of ['abort', 'revoke']) {
  test(action + ' before the native event cancels its late download instead of attaching it to a new grant', async () => {
    const f = fixture()
    const pending = f.start()
    if (action === 'abort') f.signal.abort()
    else f.downloads.revoke('grant')
    await assert.rejects(pending, /cancelled/)
    const nextSignal = new AbortController()
    await assert.rejects(f.downloads.start('new-grant', f.contents, url, undefined, nextSignal.signal, () => {}), /tab_busy/)
    const unrelated = f.item(['https://example.test/user-download'])
    assert.equal(f.accept(unrelated), false)
    const late = f.item()
    assert.equal(f.accept(late), true)
    assert.equal(late.cancels, 1)
    assert.deepEqual(f.saved, [])
    assert.deepEqual(f.downloads.list('new-grant'), [])
  })
}

test('non-HTTP URLs and redirected non-HTTP downloads are refused', async () => {
  const f = fixture()
  await assert.rejects(f.start('grant', f.contents, 'file:///etc/passwd'), /invalid_browser_url/)
  assert.deepEqual(f.requests, [])
  const pending = f.start()
  const item = f.item([url, 'file:///etc/passwd'])
  assert.equal(f.accept(item), true)
  await assert.rejects(pending, /download_origin_not_granted/)
  assert.equal(item.cancels, 1)
  assert.deepEqual(f.saved, [])
})

test('pre-cancelled starts dispatch nothing, and a destroyed page releases pending starts', async () => {
  const f = fixture()
  f.signal.abort()
  await assert.rejects(f.start(), /cancelled/)
  assert.deepEqual(f.requests, [])
  const g = fixture()
  const pending = g.start()
  g.contents.emit('destroyed')
  await assert.rejects(pending, /cancelled/)
  assert.deepEqual(g.downloads.list('grant'), [])
})

test('synchronous dispatch and save failures leave no successful task', async () => {
  const f = fixture()
  f.contents.downloadURL = () => { throw new Error('native failure') }
  await assert.rejects(f.start(), /download_failed/)
  assert.deepEqual(f.downloads.list('grant'), [])
  const g = fixture()
  const pending = g.start(), item = g.item()
  g.downloads.accept(item, g.contents, () => { throw new Error('disk full') })
  await assert.rejects(pending, /download_failed/)
  assert.equal(item.cancels, 1)
  assert.equal(g.downloads.list('grant')[0].path, undefined)
})

const page = { url: 'https://example.test/', title: 'Downloads', documentVersion: 'document1' }
class Controller {
  constructor(_cdp, grant) { this.tabId = grant.tabId }
  async initialize() { return page }
  renew() {}
  stop() {}
  async prepareCommand() { if (Controller.beforePrepare) await Controller.beforePrepare; return page }
}
const { EmbeddedBrowser, EMBEDDED_TOOLS } = load('embedded', {
  '../../../../browser-extension/src/page.ts': { BrowserPageController: Controller },
  './research.ts': { embeddedBrowserPages: () => [] },
})

test('the embedded adapter advertises and dispatches all three download tools with scope guards', async () => {
  for (const name of ['browser_download', 'browser_list_downloads', 'browser_cancel_download']) assert.ok(EMBEDDED_TOOLS.includes(name))
  const f = fixture()
  let attached = false
  Object.assign(f.contents, {
    getURL: () => page.url, getTitle: () => page.title,
    getBackgroundThrottling: () => true, setBackgroundThrottling() {},
    debugger: Object.assign(new EventEmitter(), { isAttached: () => attached, attach() { attached = true }, detach() { attached = false }, async sendCommand() { return {} } }),
  })
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false, isFocused: () => false, webContents: { isFocused: () => false } })
  const scope = { accountId: 'account', sessionId: 'conversation' }
  const browser = new EmbeddedBrowser(() => [{ owner, contents: f.contents, downloads: f.downloads }])
  const grant = { id: 'grant', tabId: 7, revision: 1, expiresAt: 0 }
  await browser.request(scope, { kind: 'grant', grant })
  const call = (tool, args = {}, identity = scope) => browser.request(identity, { kind: 'execute', tool, args, operationId: 'op', grantId: 'grant', revision: 1, deadline: Date.now() + 10_000 })
  const pending = call('browser_download', { url, filename: 'tool.pdf' })
  await Promise.resolve()
  const item = f.item()
  assert.equal(f.accept(item), true)
  const result = await pending
  assert.equal(result.data.name, 'tool.pdf')
  assert.equal((await call('browser_list_downloads')).data[0].id, result.data.id)
  await assert.rejects(call('browser_list_downloads', {}, { ...scope, sessionId: 'other' }), /tab_not_granted/)
  await assert.rejects(call('browser_cancel_download', { downloadId: result.data.id }, { ...scope, accountId: 'other' }), /tab_not_granted/)
  assert.equal((await call('browser_cancel_download', { downloadId: result.data.id })).data.state, 'interrupted')
  let resume
  Controller.beforePrepare = new Promise(resolve => { resume = resolve })
  const blocked = call('browser_download', { url: 'https://example.test/after-revoke' })
  await Promise.resolve()
  await browser.request(scope, { kind: 'revoke', grantId: 'grant' })
  resume()
  await assert.rejects(blocked, /tab_not_granted/)
  delete Controller.beforePrepare
  assert.equal(f.requests.length, 1, 'a revoked command cannot create a new download after its page check returns')
  assert.deepEqual(f.downloads.list('grant'), [])
})
