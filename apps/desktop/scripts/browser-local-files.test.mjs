/**
 * [INPUT]: 真实文件、会话文件请求守卫及浏览器 MCP 服务。
 * [OUTPUT]: 验证工作目录和临时目录准入、子资源边界、符号链接、目录穿越及内置/扩展分流。
 * [POS]: 本地文件预览的安全与工具回归；仅写入本测试创建的目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { browserUrl } from '@monkeyai/host-bridge'
import { browserOrigin, parseBrowserTool, BROWSER_TOOL_NAMES, BROWSER_PROTOCOL_VERSION } from '@monkeyai/protocol/browser'
import { browserLocalFile, installBrowserLocalFiles } from '../src/main/browser/local-files.ts'
import { BrowserService } from '../src/main/browser/service.ts'
import { BrowserOperationStore } from '../src/main/browser/operations.ts'

function files(t) {
  const root = mkdtempSync(join(process.cwd(), '.browser-local-test-'))
  const temporary = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'monkeyai-local-test-'))
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(temporary, { recursive: true, force: true }) })
  const workspace = join(root, 'work'), outside = join(root, 'work-other')
  mkdirSync(workspace); mkdirSync(outside)
  const page = join(workspace, '中文 page.html'), asset = join(workspace, 'style.css'), secret = join(outside, 'secret.html'), temp = join(temporary, 'preview.html')
  for (const file of [page, asset, secret, temp]) writeFileSync(file, '<h1>本地预览</h1>')
  return { root, workspace, outside, page, asset, secret, temp, temporary }
}

test('工作目录、中文空格路径和临时目录文件可预览，保留查询与锚点', async t => {
  const f = files(t)
  for (const file of [f.page, f.asset, f.temp]) {
    const url = pathToFileURL(file).href + '?v=1#preview'
    assert.equal(browserUrl(url), url)
    assert.equal(await browserLocalFile(url, f.workspace), realpathSync.native(file))
  }
})

test('拒绝相邻目录、路径穿越、目录列表、不存在文件和非本机文件 URL', async t => {
  const f = files(t)
  const traversal = pathToFileURL(f.workspace).href + '/%2e%2e/work-other/secret.html'
  for (const url of [pathToFileURL(f.secret).href, traversal, pathToFileURL(f.workspace).href, pathToFileURL(join(f.workspace, 'missing.html')).href,
    'file://remote.test/share/a.html', 'file:////remote.test/share/a.html', 'file:///tmp/a%2Fb.html', 'file:///tmp/a%00.html', 'data:text/html,test']) {
    await assert.rejects(browserLocalFile(url, f.workspace), undefined, url)
  }
})

test('工作目录和临时目录的越界符号链接不能读取，合法链接可用', async t => {
  const f = files(t)
  const safe = join(f.workspace, 'safe.html'), escaped = join(f.workspace, 'escape.html'), tempEscape = join(f.temporary, 'escape.html')
  try { symlinkSync(f.page, safe); symlinkSync(f.secret, escaped); symlinkSync(f.secret, tempEscape) }
  catch (error) { if (process.platform === 'win32' && error.code === 'EPERM') { t.skip('当前 Windows 用户无符号链接权限'); return } throw error }
  assert.equal(await browserLocalFile(pathToFileURL(safe).href, f.workspace), realpathSync.native(f.page))
  await assert.rejects(browserLocalFile(pathToFileURL(escaped).href, f.workspace))
  await assert.rejects(browserLocalFile(pathToFileURL(tempEscape).href, f.workspace))
})

test('请求守卫覆盖文档和全部资源，拒绝未知页面与异步核验期间失效的会话', async t => {
  const f = files(t), scope = { accountId: 'a', sessionId: 's' }
  let listener, current = scope, release, pending, workspace = f.workspace
  const isolated = { webRequest: { onBeforeRequest(filter, run) { assert.deepEqual(filter.urls, ['file:///*']); listener = run } } }
  installBrowserLocalFiles(isolated, id => id === 7 ? current : undefined, async value => { assert.equal(value, scope); if (pending) await pending; return workspace })
  const request = (file, resourceType = 'mainFrame', webContentsId = 7) => new Promise(resolve => listener({ url: pathToFileURL(file).href, resourceType, webContentsId }, resolve))
  for (const type of ['mainFrame', 'subFrame', 'stylesheet', 'script', 'image', 'xhr']) {
    assert.deepEqual(await request(f.asset, type), { cancel: false })
    assert.deepEqual(await request(f.secret, type), { cancel: true })
  }
  assert.deepEqual(await request(f.page, 'image', 99), { cancel: true })
  workspace = f.outside
  assert.deepEqual(await request(f.page), { cancel: true }, '更换工作目录后不能沿用旧目录授权')
  assert.deepEqual(await request(f.secret), { cancel: false })
  workspace = f.workspace
  pending = new Promise(resolve => { release = resolve })
  const loading = request(f.page)
  current = undefined
  release()
  assert.deepEqual(await loading, { cancel: true })
})

test('协议默认仍拒绝文件，内置入口显式准入且下载协议不放宽', () => {
  const url = 'file:///tmp/preview.html'
  assert.throws(() => browserOrigin(url))
  assert.throws(() => parseBrowserTool('browser_open_tab', { url }))
  assert.equal(parseBrowserTool('browser_open_tab', { url }, true).args.url, url)
  assert.equal(parseBrowserTool('browser_navigate', { tabId: 'tab', url }, true).args.url, url)
  assert.throws(() => parseBrowserTool('browser_download', { tabId: 'tab', url }, true))
})

test('工具默认将本地文件送到内置浏览器，允许快照回执但拒绝显式外部浏览器', async t => {
  const f = files(t), url = pathToFileURL(f.page).href
  const scope = { accountId: 'account1', sessionId: 'session1' }, page = { url, title: '本地预览', documentVersion: 'document1' }
  const bridge = Object.assign(new EventEmitter(), { welcome() {}, async request() { throw new Error('本地文件不得交给扩展') } })
  const opened = []
  const embedded = Object.assign(new EventEmitter(), {
    connectionId: 'builtin-browser', tools: BROWSER_TOOL_NAMES,
    async list() { return [] },
    async open(value, target) { opened.push([value, target]); return { tabId: 6 + opened.length, url, title: page.title, active: false, windowId: 1 } },
    async request(_scope, request) { return request.kind === 'execute' ? { page, data: { snapshotId: 'snapshot1', nodes: [], truncated: false } } : { page } },
  })
  const store = new BrowserOperationStore(join(f.root, 'store'))
  store.writeConnection(scope.sessionId, { kind: 'external', installationId: 'previous-browser' })
  const service = new BrowserService(bridge, () => store, undefined, undefined, embedded)
  await service.start(); service.activateRuntime(scope.accountId)
  service.register({ sessionId: scope.sessionId, mode: 'auto', enabled: true, supportsImages: true, tools: BROWSER_TOOL_NAMES })
  t.after(() => service.close())
  let sequence = 0
  const call = async (name, args) => (await service.call(name, args, { session_id: scope.sessionId, tool_call_id: 'call-' + ++sequence }, new AbortController().signal)).structuredContent
  const openedTab = await call('browser_open_tab', { url })
  assert.equal(openedTab.outcome, 'succeeded')
  assert.equal(openedTab.page.url, url)
  assert.equal(opened.length, 1)
  assert.equal((await call('browser_open_tab', { url: 'FILE:' + url.slice(5) })).outcome, 'succeeded')
  assert.equal((await call('browser_snapshot', { tabId: openedTab.tabId })).outcome, 'succeeded')
  assert.equal((await call('browser_open_tab', { url, browser: 'external' })).error.code, 'invalid_browser_url')
  assert.equal(opened.length, 2)
})

test('外部浏览器已授权标签也不能通过导航入口取得本地文件', async t => {
  const f = files(t), page = { url: 'https://example.test/', title: '外部网页', documentVersion: 'document1' }
  const scope = { accountId: 'account1', sessionId: 'session1' }
  let executions = 0
  const bridge = Object.assign(new EventEmitter(), {
    welcome() {},
    async request(_connection, request) {
      if (request.kind === 'list') return { data: [{ tabId: 7, ...page, active: true, windowId: 1 }] }
      if (request.kind === 'execute') executions++
      return { page, data: { snapshotId: 'snapshot1', nodes: [], truncated: false } }
    },
  })
  const store = new BrowserOperationStore(join(f.root, 'store'))
  const service = new BrowserService(bridge, () => store)
  await service.start(); service.activateRuntime(scope.accountId)
  service.register({ sessionId: scope.sessionId, mode: 'auto', enabled: true, supportsImages: true, tools: BROWSER_TOOL_NAMES })
  bridge.emit('event', 'external', { kind: 'hello', protocol: BROWSER_PROTOCOL_VERSION, tools: BROWSER_TOOL_NAMES, installationId: 'installation1', browser: 'Chrome', version: '1' })
  t.after(() => service.close())
  let sequence = 0
  const call = async (name, args) => (await service.call(name, args, { session_id: scope.sessionId, tool_call_id: 'external-' + ++sequence }, new AbortController().signal)).structuredContent
  const tab = (await call('browser_tabs', {})).data[0]
  assert.equal((await call('browser_snapshot', { tabId: tab.id })).outcome, 'succeeded')
  const before = executions
  assert.equal((await call('browser_navigate', { tabId: tab.id, url: pathToFileURL(f.page).href })).error.code, 'invalid_browser_url')
  assert.equal(executions, before, '拒绝必须发生在向扩展派发命令之前')
})
