/**
 * [INPUT]: 依赖内置浏览器研究入口和窗口替身。
 * [OUTPUT]: 验证 Agent 只有在窗口已聚焦或用户已打开浏览器时才展开前台页面。
 * [POS]: 后台执行与前台展示的边界回归；依赖由测试替身注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')

function loadModule(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'exports', 'module', code)(id => id in dependencies ? dependencies[id] : createRequire(path)(id), module.exports, module)
  return module.exports
}

function fixture() {
  const sent = []
  const listeners = {}
  let url = 'about:blank'
  const contents = {
    on: (name, listener) => { (listeners[name] ??= []).push(listener) },
    removeListener: (name, listener) => { listeners[name] = (listeners[name] ?? []).filter(item => item !== listener) },
    isDestroyed: () => false,
    getURL: () => url,
    executeJavaScript: async () => ({ title: 'Example', url, text: 'body' }),
  }
  const calls = []
  const host = {
    hides: 0,
    calls,
    contents: (_owner, scope) => { calls.push(['contents', scope.tabId ?? 'main']); return contents },
    hide(_owner, scope) { this.hides++; calls.push(['hide', scope.tabId ?? 'main']) },
    navigate(_owner, scope, next) {
      calls.push(['navigate', scope.tabId ?? 'main', next])
      url = next
      for (const listener of listeners['did-finish-load'] ?? []) listener()
    },
  }
  const owner = {
    focused: false,
    isFocused: () => owner.focused,
    isDestroyed: () => false,
    webContents: { send: (...args) => sent.push(args) },
  }
  const research = loadModule(fileURLToPath(new URL('../src/main/browser/research.ts', import.meta.url)), {
    electron: { BrowserWindow: { getAllWindows: () => [] } },
    '@monkeyai/protocol/browser': { browserOrigin: value => new URL(value).origin },
  })
  research.bindEmbeddedBrowser(host)
  const scope = { accountId: 'account-a', sessionId: 'session-a' }
  return { research, host, owner, sent, scope, service: new research.BrowserResearch(() => owner) }
}

test('an unfocused MonkeyAI window keeps agent browsing in the background', async () => {
  const f = fixture()
  const page = await f.service.open(f.scope, 'https://example.com/source', new AbortController().signal, true)
  assert.equal(page.text, 'body')
  assert.equal(f.sent.length, 0, 'agent execution must not open the browser while MonkeyAI is unfocused')
  assert.equal(f.host.calls.some(call => call[0] === 'navigate' && call[1] === 'agent-background'), true)
  assert.equal(f.host.hides > 0, true, 'the native view stays hidden so showing it cannot take focus')
  assert.deepEqual(f.service.setVisibility(f.scope, true), { visible: false })
})

test('a focused MonkeyAI window lets the agent open the browser', async () => {
  const f = fixture()
  f.owner.focused = true
  await f.service.open(f.scope, 'https://example.com/source', new AbortController().signal, true)
  assert.equal(f.sent[0][0], 'workspace:browser:research')
  assert.equal(f.sent[0][1].phase, 'show')
  assert.equal(f.host.hides, 0)
})

test('an explicit background search stays hidden even while MonkeyAI is focused', async () => {
  const f = fixture()
  f.owner.focused = true
  await f.service.open(f.scope, 'https://example.com/source', new AbortController().signal, false)
  assert.equal(f.sent.some(item => item[1]?.phase === 'show'), false)
  assert.deepEqual(f.host.calls.filter(call => call[0] === 'navigate'), [['navigate', 'agent-background', 'https://example.com/source']])
})

test('a browser opened by the user stays in the foreground without a focus guard', async () => {
  const f = fixture()
  f.research.reportEmbeddedBrowserVisibility(f.scope, true, 'user')
  await f.service.open(f.scope, 'https://example.com/source', new AbortController().signal, true)
  assert.equal(f.sent.at(-1)[0], 'workspace:browser:research')
  assert.equal(f.sent.at(-1)[1].phase, 'show')
  assert.equal(f.host.hides, 0, 'a user-opened browser is not hidden when MonkeyAI loses focus')
})

test('the renderer echo of an agent reveal is not treated as a user opening the browser', async () => {
  const f = fixture()
  f.owner.focused = true
  await f.service.open(f.scope, 'https://example.com/source', new AbortController().signal, true)
  f.research.reportEmbeddedBrowserVisibility(f.scope, true, 'user')
  f.owner.focused = false
  f.sent.length = 0
  f.host.hides = 0
  await f.service.open(f.scope, 'https://example.com/next', new AbortController().signal, true)
  assert.equal(f.sent.some(item => item[1]?.phase === 'show'), false)
  assert.equal(f.host.calls.some(call => call[0] === 'navigate' && call[1] === 'agent-background'), true)
})
