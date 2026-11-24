import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BROWSER_TOOL_NAMES, BROWSER_PROTOCOL_VERSION } from '@monkeyai/protocol/browser'
import { BrowserService } from '../src/main/browser/service.ts'
import { BrowserOperationStore } from '../src/main/browser/operations.ts'

// 三边原生标签编号、网页标题、网址完全相同，正文来自不同登录环境。
test('同一消息精确读取两边的订单数量；失效、断连、跨会话和暂停均不串页', async t => {
  const root = mkdtempSync(join(tmpdir(), 'browser-mentions-'))
  const page = { title: '订单后台', url: 'https://orders.test/', documentVersion: 'v1' }
  const pages = new Map(['builtin-browser', 'chrome', 'edge'].map(id => [id, { ...page }]))
  const dispatched = [], numbers = { 'builtin-browser': 12, chrome: 48, edge: 71 }
  const list = id => pages.has(id) ? [{ ...pages.get(id), tabId: 17, active: false, windowId: 1 }] : []
  async function request(id, req) {
    if (req.kind === 'list') return { data: list(id) }
    dispatched.push([id, req.kind]); const page = pages.get(id)
    if (req.kind === 'open') return { page, createdTab: { grantId: req.grant.id, tabId: 18 } }
    return { page, data: req.kind === 'execute' ? { text: String(numbers[id]) } : null }
  }
  const bridge = Object.assign(new EventEmitter(), { request, welcome() {} })
  const inner = Object.assign(new EventEmitter(), { connectionId: 'builtin-browser', tools: BROWSER_TOOL_NAMES, list: () => list('builtin-browser'), open: async () => ({ ...page, tabId: 18 }), request: (_scope, req) => request('builtin-browser', req) })
  const store = new BrowserOperationStore(root)
  const service = new BrowserService(bridge, () => store, undefined, undefined, inner)
  await service.start(); const descriptor = service.activateRuntime('acct')
  t.after(async () => { await service.close(); rmSync(root, { force: true, recursive: true }) })
  const register = (sessionId, enabled = true) => service.register({ sessionId, enabled, mode: 'auto', supportsImages: true, tools: BROWSER_TOOL_NAMES })
  register('one'); register('two')
  for (const id of ['chrome', 'edge']) bridge.emit('event', id, { kind: 'hello', installationId: 'install-' + id, browser: id, version: '1', protocol: BROWSER_PROTOCOL_VERSION, tools: BROWSER_TOOL_NAMES })
  let serial = 0
  async function call(name, args, sessionId = 'one') {
    const response = await fetch(descriptor.endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + descriptor.bearer, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++serial, method: 'tools/call', params: { name, arguments: args, _meta: { session_id: sessionId, tool_call_id: 'step-' + serial } } }) })
    return (await response.json()).result.structuredContent
  }
  const scope = { accountId: 'acct', sessionId: 'one' }, rows = await service.mentionCandidates(scope)
  assert.equal(rows.length, 6); assert.deepEqual(dispatched, [], '候选不得授权或切换焦点')
  const choose = (kind, label) => rows.find(r => r.kind === kind && (r.builtin ? 'builtin-browser' : r.browser) === label).reference
  const read = (ref, sessionId) => call('browser_read', { tabId: ref }, sessionId)
  const a = choose('tab', 'chrome'), b = choose('tab', 'builtin-browser'), c = choose('browser', 'chrome')
  assert.notEqual(a, b); assert.equal((await read(a, 'two')).error.code, 'browser_mention_unavailable')
  assert.deepEqual((await Promise.all([read(a), read(b)])).map(r => r.data.text), ['48', '12'])
  assert.equal(store.readConnection('one'), undefined)
  assert.deepEqual((await call('browser_tabs', { reference: c })).data.map(t => t.connectionId), ['chrome'])
  const exact = await call('browser_open_tab', { reference: c, url: page.url }); assert.equal(exact.data.tab.connectionId, 'chrome'); assert.equal(store.readConnection('one'), undefined)
  const owned = service.state(scope).tabs.find(t => t.connectionId === 'builtin-browser')
  await service.control(scope, owned.id, 'pause'); assert.equal((await read(b)).error.code, 'paused')
  const executed = () => dispatched.filter(r => r[1] === 'execute').length
  pages.get('chrome').url += 'other'; const count = executed(); assert.equal((await read(a)).error.code, 'browser_mention_unavailable')
  pages.delete('chrome'); assert.equal((await read(a)).error.code, 'browser_mention_unavailable'); assert.equal(executed(), count)
  bridge.emit('disconnected', 'chrome'); assert.equal((await call('browser_open_tab', { reference: c, url: page.url })).error.code, 'browser_mention_unavailable'); assert.ok(!dispatched.some(r => r[0] === 'edge'))
  register('one', false); await assert.rejects(service.mentionCandidates(scope), /browser_tools_disabled/)
})
