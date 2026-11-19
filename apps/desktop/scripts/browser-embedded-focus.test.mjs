/**
 * [INPUT]: 依赖内置浏览器适配器及原生窗口/CDP 替身。
 * [OUTPUT]: 验证焦点补偿只处理自动化扰动，不覆盖用户输入或窗口切换。
 * [POS]: CDP 异步命令期间的焦点竞态回归。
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
const path = fileURLToPath(new URL('../src/main/browser/embedded.ts', import.meta.url))
const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const page = { url: 'https://example.test/', title: 'Focus test', documentVersion: 'document1' }
class Controller {
  constructor(cdp, grant) { this.cdp = cdp; this.tabId = grant.tabId }
  async initialize() { return page }
  renew() {}
  stop() {}
  async execute() { await this.cdp.send(this.tabId, 'Input.dispatchMouseEvent'); return { page } }
}
const module = { exports: {} }
new Function('require', 'exports', 'module', code)(id => {
  if (id === '@monkeyai/protocol/browser') return protocol
  if (id === '../../../../browser-extension/src/page.ts') return { BrowserPageController: Controller }
  if (id === './research.ts') return { embeddedBrowserPages: () => [] }
  if (id === './debugger-session') return createRequire(path)('./debugger-session.ts')
  return require(id)
}, module.exports, module)

async function fixture(t) {
  let active = true, hostFocused = true, browserFocused = false, focusCalls = 0, attached = false
  const owner = Object.assign(new EventEmitter(), {
    id: 1, isDestroyed: () => false, isFocused: () => active,
    webContents: { isFocused: () => hostFocused, focus() { focusCalls++; hostFocused = true; browserFocused = false } },
  })
  let command = async () => ({})
  const contents = Object.assign(new EventEmitter(), {
    id: 7, isDestroyed: () => false, isFocused: () => browserFocused,
    getURL: () => page.url, getTitle: () => page.title,
    getBackgroundThrottling: () => true, setBackgroundThrottling() {},
    debugger: Object.assign(new EventEmitter(), { isAttached: () => attached, attach() { attached = true }, detach() { attached = false }, sendCommand: (...args) => command(...args) }),
  })
  const scope = { accountId: 'a', sessionId: 's' }
  const embedded = new module.exports.EmbeddedBrowser(() => [{ owner, contents, tabId: 'main', active: true, downloads: { revoke() {} } }])
  await embedded.request(scope, { kind: 'grant', grant: { id: 'grant', tabId: 7, revision: 1, expiresAt: Date.now() + 60_000 } })
  t.after(() => embedded.request(scope, { kind: 'revoke', grantId: 'grant' }))
  const start = () => {
    let complete
    command = () => new Promise(resolve => { complete = resolve })
    const result = embedded.request(scope, { kind: 'execute', operationId: 'op', grantId: 'grant', revision: 1, tool: 'browser_click', args: {}, deadline: Date.now() + 10_000 })
    return { result, complete: () => complete({}) }
  }
  return { owner, contents, start, focused: () => hostFocused, calls: () => focusCalls,
    nativeBrowserFocus() { hostFocused = false; browserFocused = true },
    staleDetachedFocus() { browserFocused = true },
    blur() { active = false; owner.emit('blur') }, returnToWindow() { active = true },
  }
}

test('an automatic CDP focus disturbance is restored once, but an already focused chat is never refocused', async t => {
  const f = await fixture(t)
  const action = f.start()
  f.nativeBrowserFocus()
  action.complete()
  await action.result
  assert.equal(f.focused(), true)
  assert.equal(f.calls(), 1)
  const next = f.start()
  f.staleDetachedFocus()
  next.complete()
  await next.result
  assert.equal(f.calls(), 1, 'detached logical focus does not justify repeated focus calls')
})

for (const [event, type] of [['before-mouse-event', 'mouseDown'], ['before-input-event', 'keyDown']]) {
  test('a user ' + type + ' during a pending command cancels its stale focus restoration', async t => {
    const f = await fixture(t)
    const action = f.start()
    f.contents.emit(event, {}, { type })
    f.nativeBrowserFocus()
    action.complete()
    await action.result
    assert.equal(f.focused(), false)
    assert.equal(f.calls(), 0, 'the user chose the browser; automation must not take focus back')
  })
}

test('a pending command never activates an inactive window or reclaims focus after leaving and returning', async t => {
  const f = await fixture(t)
  const action = f.start()
  f.nativeBrowserFocus()
  f.blur()
  action.complete()
  await action.result
  assert.equal(f.calls(), 0)
  f.returnToWindow()
  const next = f.start()
  next.complete()
  await next.result
  assert.equal(f.calls(), 0)
})

test('leaving and returning within the same pending command still cancels its original focus intent', async t => {
  const f = await fixture(t)
  const action = f.start()
  f.blur()
  f.returnToWindow()
  f.nativeBrowserFocus()
  action.complete()
  await action.result
  assert.equal(f.calls(), 0)
  assert.equal(f.focused(), false)
})
