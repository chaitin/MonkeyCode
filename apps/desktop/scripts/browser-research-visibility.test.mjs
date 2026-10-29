/**
 * [INPUT]: 依赖内置浏览器研究入口和窗口替身。
 * [OUTPUT]: 验证 Agent 无面板控制入口，搜索/读取跟随用户状态，中途关闭后持续后台且结束不自动收起。
 * [POS]: 后台执行与前台展示的边界回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { browserUrl } from '@monkeyai/host-bridge'
import * as browserProtocol from '@monkeyai/protocol/browser'

const require = createRequire(import.meta.url)
const ts = require('typescript')

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : createRequire(path)(id), module.exports, module)
  return module.exports
}

function fixture(access) {
  const sent = []
  const listeners = {}
  let url = 'about:blank'
  const contents = {
    id: 77,
    on: (name, listener) => { (listeners[name] ??= []).push(listener) },
    removeListener: (name, listener) => { listeners[name] = (listeners[name] ?? []).filter(item => item !== listener) },
    isDestroyed: () => false,
    getURL: () => url,
    executeJavaScript: async () => {
      host.afterRead?.()
      return { title: 'Example', url, text: 'body', pageUrl: url, hits: [] }
    },
  }
  const calls = []
  const host = {
    ready: async () => {},
    hides: 0,
    calls,
    contents: (_owner, scope) => { calls.push(['contents', scope.tabId ?? 'main']); return contents },
    hide(_owner, scope) { this.hides++; calls.push(['hide', scope.tabId ?? 'main']) },
    navigate(_owner, scope, next) {
      calls.push(['navigate', scope.tabId ?? 'main', next])
      url = browserUrl(next)
      for (const listener of listeners['did-finish-load'] ?? []) listener()
    },
  }
  const owner = {
    isDestroyed: () => false,
    webContents: { send: (...args) => sent.push(args) },
  }
  const research = loadModule(fileURLToPath(new URL('../src/main/browser/research.ts', import.meta.url)), {
    '../ipc': { applicationWorkspace: () => owner, workspaceOwner: () => owner },
    electron: { BrowserWindow: { getAllWindows: () => [] } },
    '@monkeyai/protocol/browser': browserProtocol,
  })
  research.bindEmbeddedBrowser(host)
  const scope = { accountId: 'account-a', sessionId: 'session-a' }
  return { research, host, owner, sent, scope, listenerCount: () => Object.values(listeners).reduce((count, items) => count + items.length, 0), service: new research.BrowserResearch(() => owner, access) }
}

const navigatedTabs = f => f.host.calls.filter(call => call[0] === 'navigate').map(call => call[1])

test('page access is checked before presenting, navigating or reading a paused built-in page', async () => {
  const checked = []
  const f = fixture(async (scope, tabId, tool) => { checked.push([scope, tabId, tool]); throw new Error('paused') })
  f.research.reportEmbeddedBrowserVisibility(f.scope, true)
  await assert.rejects(f.service.open(f.scope, 'https://example.com/source', new AbortController().signal), /paused/)
  await assert.rejects(f.service.search(f.scope, ['one', 'two', 'three'], new AbortController().signal), /paused/)
  assert.deepEqual(checked.map(item => item.slice(1)), [[77, 'browser_builtin_open'], [77, 'browser_research']])
  assert.ok(checked.every(item => item[0] === f.scope))
  assert.deepEqual(navigatedTabs(f), [])
  assert.deepEqual(f.sent, [])
})

test('each research query reacquires the actual page access and cannot continue after user pause', async () => {
  let paused = false, accessCount = 0
  const f = fixture(async (_scope, _tabId, _tool, signal, run) => {
    accessCount++
    if (paused) throw new Error('paused')
    return run(signal)
  })
  f.research.reportEmbeddedBrowserVisibility(f.scope, true)
  f.host.afterRead = () => { paused = true }
  await assert.rejects(f.service.search(f.scope, ['one', 'two', 'three'], new AbortController().signal), /paused/)
  assert.equal(accessCount, 2)
  assert.deepEqual(navigatedTabs(f), ['main'])
  assert.equal(f.sent.length, 1)
})

test('searching and reading keep a closed browser hidden without a panel control entry point', async () => {
  const f = fixture()
  const signal = new AbortController().signal
  const page = await f.service.open(f.scope, 'https://example.com/source', signal)
  const results = await f.service.search(f.scope, ['one', 'two', 'three'], signal)
  assert.equal(page.text, 'body')
  assert.equal(results.length, 3)
  assert.equal(f.service.setVisibility, undefined)
  assert.equal(f.service.visibility(f.scope).visible, false)
  assert.equal(f.sent.length, 0)
  assert.deepEqual(navigatedTabs(f), Array(4).fill('agent-background'))
  assert.equal(f.host.hides, 4)
})

test('单条查询可选择百度、Bing 或 Google，长查询不被截成 200 字', async () => {
  for (const [engine, hostname, parameter] of [['baidu', 'www.baidu.com', 'wd'], ['bing', 'www.bing.com', 'q'], ['google', 'www.google.com', 'q']]) {
    const f = fixture(), query = '完整查询'.repeat(1024)
    const results = await f.service.search(f.scope, [query], new AbortController().signal, engine)
    assert.equal(results.length, 1)
    const url = new URL(results[0].searchUrl)
    assert.equal(url.hostname, hostname)
    assert.equal(url.searchParams.get(parameter), query)
  }
})

test('导航同步失败会撤掉加载监听，不留下计时器或迟到拒绝', async () => {
  const f = fixture()
  f.host.navigate = () => { throw new Error('browser_unavailable') }
  await assert.rejects(f.service.search(f.scope, ['valid query'], new AbortController().signal), /browser_unavailable/)
  assert.equal(f.listenerCount(), 0)
})

test('only the client can open the browser and keep subsequent reads foreground', async () => {
  const f = fixture()
  f.research.reportEmbeddedBrowserVisibility(f.scope, true)
  await f.service.open(f.scope, 'https://example.com/source', new AbortController().signal)
  await f.service.open(f.scope, 'https://example.com/next', new AbortController().signal)
  assert.deepEqual(navigatedTabs(f), ['main', 'main'])
  assert.equal(f.host.hides, 0)
  assert.ok(f.sent.every(item => item[0] === 'workspace:browser:research'))
  assert.equal(f.service.visibility(f.scope).visible, true)
})

test('default calls follow manual open and close without affecting another session', async () => {
  const f = fixture()
  const signal = new AbortController().signal
  f.research.reportEmbeddedBrowserVisibility(f.scope, true)
  await f.service.open(f.scope, 'https://example.com/foreground', signal)
  await f.service.open({ ...f.scope, sessionId: 'other' }, 'https://example.com/other', signal)
  f.research.reportEmbeddedBrowserVisibility(f.scope, false)
  await f.service.open(f.scope, 'https://example.com/background', signal)
  assert.deepEqual(navigatedTabs(f), ['main', 'agent-background', 'agent-background'])
})

test('search queries follow manual visibility changes during the same call', async () => {
  const f = fixture()
  let reads = 0
  f.host.afterRead = () => f.research.reportEmbeddedBrowserVisibility(f.scope, ++reads === 1)
  await f.service.search(f.scope, ['one', 'two', 'three'], new AbortController().signal)
  assert.deepEqual(navigatedTabs(f), ['agent-background', 'main', 'agent-background'])
  assert.equal(f.sent.some(item => item[1]?.phase === 'done'), false)
})

test('closing the browser during search keeps every remaining query in the background', async () => {
  const f = fixture()
  f.research.reportEmbeddedBrowserVisibility(f.scope, true)
  f.host.afterRead = () => f.research.reportEmbeddedBrowserVisibility(f.scope, false)
  const results = await f.service.search(f.scope, ['one', 'two', 'three'], new AbortController().signal)
  assert.equal(results.length, 3, 'closing the panel does not cancel research')
  assert.deepEqual(navigatedTabs(f), ['main', 'agent-background', 'agent-background'])
  assert.equal(f.sent.length, 1, 'no more foreground notifications after the user closes it')
})

test('subsequent page reads cannot override a manual close', async () => {
  const f = fixture()
  f.research.reportEmbeddedBrowserVisibility(f.scope, true)
  await f.service.open(f.scope, 'https://example.com/first', new AbortController().signal)
  f.research.reportEmbeddedBrowserVisibility(f.scope, false)
  f.sent.length = 0
  await f.service.open(f.scope, 'https://example.com/second', new AbortController().signal)
  assert.equal(f.sent.length, 0)
  assert.equal(f.service.visibility(f.scope).visible, false)
  assert.deepEqual(navigatedTabs(f), ['main', 'agent-background'])
})

test('a foreground search stays open on success and failure', async () => {
  for (const fail of [false, true]) {
    const f = fixture()
    f.research.reportEmbeddedBrowserVisibility(f.scope, true)
    if (fail) f.host.afterRead = () => { throw new Error('read failed') }
    const search = f.service.search(f.scope, ['one', 'two', 'three'], new AbortController().signal)
    if (fail) await assert.rejects(search, /read failed/)
    else await search
    assert.equal(f.service.visibility(f.scope).visible, true)
    assert.equal(f.sent.some(item => item[0] === 'workspace:browser:visibility' || item[1]?.phase === 'done'), false)
  }
})
