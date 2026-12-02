/**
 * [INPUT]: 依赖浏览器服务、文件系统与 Node 测试替身。
 * [OUTPUT]: 验证浏览器生命周期、父子授权继承、独立回执与产物、浏览器选择续接、错误恢复、路径上传、下载工具及操作去重。
 * [POS]: 桌面浏览器边界回归；仅使用临时目录和测试页面。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, appendFileSync, existsSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { BrowserService } from '../src/main/browser/service.ts'
import { BrowserOperationStore } from '../src/main/browser/operations.ts'
import { BROWSER_TOOL_NAMES, BROWSER_LEGACY_TOOLS, BROWSER_PROTOCOL_VERSION, BrowserControlError } from '@monkeyai/protocol/browser'

const page = { url: 'https://example.com/', title: 'Example', documentVersion: 'document1' }
class Bridge extends EventEmitter {
  executions = []
  requests = []
  rawTabId = 100
  tabs = []
  action = async () => ({ page, data: { inputDispatched: true } })
  opened = async request => ({ page, createdTab: { tabId: ++this.rawTabId, grantId: request.grant.id } })
  welcome() {}
  async request(connectionId, request, options) {
    this.requests.push(request)
    if (request.kind === 'execute') { this.executions.push(request); return this.action(request, options) }
    if (request.kind === 'open') return this.opened(request, options)
    if (request.kind === 'list') return { data: this.tabs }
    return { page }
  }
}
class Embedded extends EventEmitter {
  connectionId = 'builtin-browser'
  tools = [...BROWSER_LEGACY_TOOLS]
  calls = []
  active = true
  action = async request => ({ page, data: request.tool === 'browser_snapshot' ? { snapshotId: 'snapshot1', nodes: [{ ref: 'e1', role: 'button', name: 'Run', depth: 0 }], truncated: false, omitted: 0 } : { inputDispatched: true } })
  list(scope) { return scope.sessionId === 'session1' && scope.accountId === 'account1' ? [{ tabId: 77, ...page, active: this.active, windowId: 1 }] : [] }
  async request(scope, request) {
    this.calls.push({ scope, request })
    return request.kind === 'execute' ? this.action(request) : { page }
  }
}
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
async function fixture(t, hello = {}, builtin = {}) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-browser-test-'))
  const bridge = new Bridge(), stores = new Map()
  const storeFor = account => { if (!stores.has(account)) stores.set(account, new BrowserOperationStore(join(root, account))); return stores.get(account) }
  const service = new BrowserService(bridge, storeFor, builtin.research, builtin.open, builtin.control)
  await service.start()
  const descriptor = service.activateRuntime('account1')
  const register = (sessionId = 'session1', extra = {}) => service.register({ sessionId, mode: 'auto', enabled: true, supportsImages: true, tools: BROWSER_TOOL_NAMES, ...extra })
  register()
  bridge.emit('event', 'connection1', { kind: 'hello', protocol: BROWSER_PROTOCOL_VERSION, tools: BROWSER_TOOL_NAMES, installationId: 'install1', browser: 'Chrome', version: '1', ...hello })
  bridge.tabs = [{ tabId: 1, url: page.url, title: page.title, active: true, windowId: 1 }]
  let requestId = 0, listed = 0
  const call = async (name, args, toolCallId, sessionId = 'session1', headers = {}, lineage = {}) => {
    const meta = { ...lineage, session_id: sessionId, ...(toolCallId === undefined ? {} : { tool_call_id: toolCallId }) }
    const response = await fetch(descriptor.endpoint, { method: 'POST', headers: { Authorization: `Bearer ${descriptor.bearer}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: ++requestId, method: 'tools/call', params: { name, arguments: args, _meta: meta } } ) })
    if (response.status !== 200) return { status: response.status, body: await response.text() }
    const envelope = await response.json()
    assert.ok(envelope.result, JSON.stringify(envelope))
    return envelope.result.structuredContent
  }
  // A tab is listed, then taken on first use. Nothing is shared by hand any more.
  const grant = async (sessionId = 'session1') => {
    const tabs = (await call('browser_tabs', {}, 'list-' + ++listed, sessionId)).data
    return tabs.find(item => item.revision === 0)
  }
  const live = (sessionId = 'session1') => service.state({ accountId: 'account1', sessionId }).tabs
  /** Take the tab the way the agent does: one ordinary tool call on it. */
  const attach = async (tab, sessionId = 'session1') => {
    await call('browser_snapshot', { tabId: tab.id }, 'attach-' + ++listed, sessionId)
    return live(sessionId).find(item => item.id === tab.id)
  }
  t.after(async () => { await service.close(); rmSync(root, { recursive: true, force: true }) })
  return { root, bridge, service, descriptor, register, grant, attach, call, live, store: storeFor('account1'), scope: { accountId: 'account1', sessionId: 'session1' } }
}

test('built-in pages use the existing MCP lifecycle without an extension or foreground controls', async t => {
  const embedded = new Embedded()
  const f = await fixture(t, {}, { control: embedded })
  f.bridge.emit('disconnected', 'connection1')
  f.register('session2')
  const tabs = (await f.call('browser_tabs', {}, 'builtin-list')).data
  assert.equal(tabs.length, 1)
  const tab = tabs[0]
  assert.equal(tab.connectionId, 'builtin-browser')
  assert.equal(tab.active, true)
  assert.equal(tab.tools.includes('browser_focus_tab'), false)
  assert.equal((await f.call('browser_tabs', {}, 'other-list', 'session2')).data.length, 0)
  assert.equal((await f.call('browser_snapshot', { tabId: tab.id }, 'other-snapshot', 'session2')).error.code, 'tab_not_granted')
  const snapshot = await f.call('browser_snapshot', { tabId: tab.id }, 'builtin-snapshot')
  assert.equal(snapshot.outcome, 'succeeded')
  assert.equal(snapshot.data.snapshotId, 'snapshot1')
  const args = { tabId: tab.id, snapshotId: 'snapshot1', ref: 'e1' }
  assert.equal((await f.call('browser_click', args, 'builtin-click')).outcome, 'succeeded')
  assert.equal((await f.call('browser_click', args, 'builtin-click')).outcome, 'succeeded')
  assert.equal(embedded.calls.filter(call => call.request.tool === 'browser_click').length, 1, 'durable replay must not click twice')
  embedded.active = false
  assert.equal((await f.call('browser_tabs', {}, 'closed-panel-list')).data[0].active, false)
  await f.service.control(f.scope, tab.id, 'pause')
  assert.equal((await f.call('browser_click', args, 'paused-click')).error.code, 'paused')
  await f.service.control(f.scope, tab.id, 'resume')
  assert.equal((await f.call('browser_click', args, 'resumed-click')).outcome, 'succeeded')
  f.register('session1', { tools: ['browser_tabs', 'browser_snapshot'] })
  assert.equal((await f.call('browser_click', args, 'disabled-click')).error.code, 'browser_tools_disabled')
  f.register()
  assert.equal((await f.call('browser_download', { tabId: tab.id, url: page.url }, 'unsupported')).error.code, 'unsupported_capability')
  embedded.emit('event', f.scope, { kind: 'tab', grantId: tab.id, reason: 'browser_disconnected' })
  assert.equal((await f.call('browser_snapshot', { tabId: tab.id }, 'closed-page')).error.code, 'browser_disconnected')
  assert.equal(f.bridge.executions.length, 0, 'built-in calls never dispatch to the native extension')
})

test('旧扩展的长文在第一页提示更新，短文仍可读取', async t => {
  const f = await fixture(t)
  const tab = await f.grant()
  let truncated = true
  f.bridge.action = async () => ({ page, data: { title: page.title, url: page.url, text: 'abc', offset: 0, total: truncated ? 6 : 3, truncated, ...(truncated ? { nextOffset: 3 } : {}) } })
  const long = await f.call('browser_read', { tabId: tab.id }, 'legacy-long')
  assert.equal(long.error.code, 'browser_extension_update_required')
  assert.match(long.error.recovery, /更新浏览器扩展/)
  assert.equal(long.data, undefined)
  truncated = false
  const short = await f.call('browser_read', { tabId: tab.id }, 'legacy-short')
  assert.equal(short.data.text, 'abc')
})

test('truncated page continues on the exact built-in tab without reopening or listing first', async t => {
  const embedded = new Embedded()
  embedded.tools.push('browser_read')
  embedded.list = () => [76, 77].map(tabId => ({ tabId, ...page, active: tabId === 76, windowId: 1 }))
  let textVersion = 'article-A'
  embedded.action = async request => ({ page, data: { offset: request.args.offset, textVersion, text: 'continued' } })
  const f = await fixture(t, {}, { control: embedded, open: async () => ({ ...page, rawTabId: 77, textVersion, text: 'first', truncated: true, nextOffset: 5 }) })
  const { data } = await f.call('browser_builtin_open', { url: page.url }, 'open-long')
  assert.ok(data.tabId)
  assert.equal(data.rawTabId, undefined)
  f.register('other-session')
  const args = { tabId: data.tabId, offset: data.nextOffset, textVersion: data.textVersion }
  const denied = await f.call('browser_read', args, 'foreign', 'other-session')
  assert.equal(denied.error.code, 'tab_not_granted')
  assert.match(denied.error.recovery, /restart from the original URL/)
  assert.equal((await f.call('browser_read', args, 'continue')).data.offset, 5)
  assert.equal(embedded.calls.find(call => call.request.kind === 'grant').request.grant.tabId, 77)
  textVersion = 'article-B'
  const stale = await f.call('browser_read', args, 'changed')
  assert.equal(stale.error.code, 'page_text_changed')
  assert.equal(stale.data, undefined)
  embedded.action = async () => { throw new BrowserControlError('tab_not_granted') }
  const closedDuringRead = await f.call('browser_read', args, 'closed-during-read')
  assert.equal(closedDuringRead.error.code, 'tab_not_granted')
  assert.equal(closedDuringRead.error.recovery, denied.error.recovery)
  assert.equal((await f.call('browser_read', { tabId: args.tabId, offset: 5 }, 'missing-version')).error.code, 'text_version_required')
  embedded.list = () => []
  assert.equal((await f.call('browser_builtin_open', { url: page.url }, 'missing-tab')).error.code, 'page_text_changed')
})

for (const closeTab of [true, false]) test('外部浏览器续读中断：' + (closeTab ? '关闭标签页提示重新读取' : '主动停止不建议重试'), async t => {
  const f = await fixture(t), tab = await f.grant(), started = deferred()
  f.bridge.action = (_request, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new BrowserControlError('cancelled')), { once: true })
    started.resolve()
  })
  const reading = f.call('browser_read', { tabId: tab.id, offset: 5, textVersion: 'article-A' }, 'reading')
  await started.promise
  if (closeTab) f.bridge.emit('event', 'connection1', { kind: 'tab', grantId: tab.id, reason: 'tab_closed' })
  else f.register('session1', { stopped: true })
  const result = await reading
  assert.equal(result.outcome, closeTab ? 'failed' : 'cancelled')
  assert.equal(result.error.code, closeTab ? 'page_text_changed' : 'cancelled')
  assert.equal(result.error.recovery.includes('restart from the original URL'), closeTab)
  assert.equal(result.data, undefined)
})

test('built-in download tools pass MCP capability checks and keep receipts, progress and cancellation scoped', async t => {
  const embedded = new Embedded()
  embedded.tools.push('browser_download', 'browser_list_downloads', 'browser_cancel_download')
  const download = { id: 'download1', name: 'report.pdf', state: 'in_progress', receivedBytes: 0, totalBytes: 100 }
  embedded.action = async request => {
    if (request.tool === 'browser_download') return { page, data: { ...download } }
    if (request.tool === 'browser_list_downloads') return { page, data: [{ ...download }, { ...download, id: 'download2' }] }
    if (request.tool === 'browser_cancel_download') { download.state = 'interrupted'; download.error = 'cancelled'; return { page, data: { ...download } } }
    return { page, data: {} }
  }
  const f = await fixture(t, {}, { control: embedded })
  f.bridge.emit('disconnected', 'connection1')
  const [tab] = (await f.call('browser_tabs', {}, 'list-downloads')).data
  assert.ok(tab.tools.includes('browser_download'))
  const args = { tabId: tab.id, url: page.url, filename: 'report.pdf' }
  assert.equal((await f.call('browser_download', args, 'download')).outcome, 'succeeded')
  await f.call('browser_download', args, 'download')
  assert.equal(embedded.calls.filter(call => call.request.tool === 'browser_download').length, 1)
  assert.equal((await f.call('browser_list_downloads', { tabId: tab.id }, 'progress')).data[0].state, 'in_progress')
  const status = id => f.call('browser_list_downloads', { tabId: tab.id, downloadId: id }, 'status-' + id)
  assert.deepEqual((await status('download2')).data.map(item => item.id), ['download2'])
  assert.deepEqual((await status('missing')).data, [])
  assert.equal(f.live()[0].downloads.length, 2)
  embedded.emit('event', f.scope, { kind: 'download', grantId: tab.id, download: { ...download, receivedBytes: 50 } })
  assert.equal(f.live()[0].downloads[0].receivedBytes, 50)
  f.register('other-session')
  assert.equal((await f.call('browser_cancel_download', { tabId: tab.id, downloadId: download.id }, 'other-cancel', 'other-session')).error.code, 'tab_not_granted')
  assert.equal((await f.call('browser_cancel_download', { tabId: tab.id, downloadId: download.id }, 'cancel')).data.error, 'cancelled')
  f.register('session1', { tools: ['browser_tabs', 'browser_snapshot'] })
  assert.equal((await f.call('browser_download', args, 'disabled-download')).error.code, 'browser_tools_disabled')
  assert.equal(f.bridge.executions.length, 0)
})

test('built-in host navigation and research cannot bypass pause, takeover, unknown outcomes or revocation', async t => {
  const navigated = [], embedded = new Embedded()
  let f
  f = await fixture(t, {}, {
    control: embedded,
    open: (scope, url, signal) => f.service.withBuiltinPage(scope, 77, 'browser_builtin_open', signal, async () => { navigated.push(url); return { url, title: 'Page', text: 'body' } }),
    research: (scope, queries, signal) => f.service.withBuiltinPage(scope, 77, 'browser_research', signal, async () => { navigated.push(...queries); return [] }),
  })
  f.bridge.emit('disconnected', 'connection1')
  const tab = (await f.call('browser_tabs', {}, 'list')).data[0]
  await f.attach(tab)
  let seq = 0
  const hostCalls = () => Promise.all([
    f.call('browser_builtin_open', { url: page.url }, 'open-' + ++seq),
    f.call('browser_research', { queries: ['one', 'two', 'three'] }, 'search-' + ++seq),
  ])
  for (const [action, code] of [['pause', 'paused'], ['takeOver', 'user_control']]) {
    await f.service.control(f.scope, tab.id, action)
    assert.ok((await hostCalls()).every(result => result.error.code === code))
    assert.equal(navigated.length, 0)
  }
  await f.service.control(f.scope, tab.id, 'resume')
  assert.ok((await hostCalls()).every(result => result.outcome === 'succeeded'))
  assert.equal(navigated.length, 4)
  embedded.action = async () => { throw new BrowserControlError('browser_disconnected', '', true) }
  await f.call('browser_click', { tabId: tab.id, snapshotId: 'snapshot1', ref: 'e1' }, 'unknown-click')
  assert.ok((await hostCalls()).every(result => result.error.code === 'outcome_unknown'))
  assert.equal(navigated.length, 4)
  const unknown = f.live()[0]
  await f.service.control(f.scope, tab.id, 'resolveUnknown', unknown.unknownOperationId, unknown.revision)
  await f.service.control(f.scope, tab.id, 'revoke')
  assert.ok((await hostCalls()).every(result => result.error.code === 'browser_disconnected'))
  assert.equal(navigated.length, 4)
})

test('built-in host reads share the interaction queue and pause cancels an in-flight research wait', async t => {
  const embedded = new Embedded(), entered = deferred(), clickStarted = deferred(), releaseClick = deferred(), researchStarted = deferred()
  const events = []
  let f
  f = await fixture(t, {}, {
    control: embedded,
    open: (scope, url, signal) => {
      entered.resolve()
      return f.service.withBuiltinPage(scope, 77, 'browser_builtin_open', signal, async () => { events.push('open'); return { url, title: 'Page', text: 'body' } })
    },
    research: (scope, _queries, signal) => f.service.withBuiltinPage(scope, 77, 'browser_research', signal, async current => {
      researchStarted.resolve()
      return new Promise((_, reject) => current.addEventListener('abort', () => reject(new BrowserControlError('cancelled')), { once: true }))
    }),
  })
  f.bridge.emit('disconnected', 'connection1')
  const tab = (await f.call('browser_tabs', {}, 'list')).data[0]
  await f.attach(tab)
  embedded.action = async () => { events.push('click-start'); clickStarted.resolve(); await releaseClick.promise; events.push('click-end'); return { page, data: { inputDispatched: true } } }
  const click = f.call('browser_click', { tabId: tab.id, snapshotId: 'snapshot1', ref: 'e1' }, 'click')
  await clickStarted.promise
  const open = f.call('browser_builtin_open', { url: page.url }, 'open')
  await entered.promise
  assert.deepEqual(events, ['click-start'])
  releaseClick.resolve()
  assert.equal((await click).outcome, 'succeeded')
  assert.equal((await open).outcome, 'succeeded')
  assert.deepEqual(events, ['click-start', 'click-end', 'open'])
  const search = f.call('browser_research', { queries: ['one', 'two', 'three'] }, 'search')
  await researchStarted.promise
  await f.service.control(f.scope, tab.id, 'pause')
  assert.equal((await search).outcome, 'cancelled')
  assert.equal(f.live()[0].state, 'paused')
})

test('pausing a visible built-in page does not block an independent hidden research page', async t => {
  const embedded = new Embedded(), f = await fixture(t, {}, { control: embedded })
  f.bridge.emit('disconnected', 'connection1')
  const tab = (await f.call('browser_tabs', {}, 'list')).data[0]
  await f.attach(tab)
  await f.service.control(f.scope, tab.id, 'pause')
  let ran = false
  await f.service.withBuiltinPage(f.scope, 88, 'browser_research', new AbortController().signal, async () => { ran = true })
  assert.equal(ran, true)
})

test('MCP rejects missing authentication, webpage origins and forged tool identities', async t => {
  const f = await fixture(t)
  assert.equal((await f.call('browser_tabs', {}, 'call1', 'session1', { Authorization: 'Bearer invalid' })).status, 401)
  assert.equal((await f.call('browser_tabs', {}, 'call2', 'session1', { Origin: 'https://evil.test' })).status, 403)
  const forged = await f.call('browser_tabs', { sessionId: 'session1' }, 'call3')
  assert.equal(forged.error.code, 'invalid_browser_arguments')
  assert.equal((await f.call('browser_tabs', {}, 'call4', 'unknown')).error.code, 'session_not_registered')
  // An engine that cannot name its own call cannot be deduplicated, so nothing runs.
  const tab = await f.grant()
  assert.equal((await f.call('browser_click', { tabId: tab.id, snapshotId: 's', ref: 'e1' }, undefined)).error.code, 'invalid_browser_identity')
  assert.equal(f.bridge.executions.length, 0)
})

test('MCP does not expose or accept built-in browser panel controls', async t => {
  const f = await fixture(t)
  const response = await fetch(f.descriptor.endpoint, { method: 'POST', headers: { Authorization: `Bearer ${f.descriptor.bearer}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })
  const { result } = await response.json()
  for (const name of ['browser_builtin_set_visibility', 'browser_builtin_get_visibility']) {
    assert.equal(result.tools.some(tool => tool.name === name), false)
    assert.equal((await f.call(name, {}, name)).error.code, 'unsupported_capability')
  }
  for (const name of ['browser_research', 'browser_builtin_open']) {
    assert.equal(Object.hasOwn(result.tools.find(tool => tool.name === name).inputSchema.properties, 'visible'), false)
  }
  assert.equal(f.bridge.requests.length, 0)
})

test('MCP searches and reads pages without accepting visibility arguments', async t => {
  const received = []
  const f = await fixture(t, {}, {
    research: async (...args) => { received.push(['search', args.length, args[3]]); return [] },
    open: async (...args) => { received.push(['open', args.length]); return { url: args[1], title: 'Example', text: 'body' } },
  })
  assert.equal((await f.call('browser_research', { queries: ['one'], engine: 'bing' }, 'search')).outcome, 'succeeded')
  assert.equal((await f.call('browser_builtin_open', { url: 'https://example.com/source' }, 'open')).outcome, 'succeeded')
  for (const visible of [false, true]) {
    assert.equal((await f.call('browser_research', { queries: ['one', 'two', 'three'], visible }, `search-${visible}`)).error.code, 'invalid_browser_arguments')
    assert.equal((await f.call('browser_builtin_open', { url: 'https://example.com/source', visible }, `open-${visible}`)).error.code, 'invalid_browser_arguments')
  }
  assert.deepEqual(received, [['search', 4, 'bing'], ['open', 3]])
})

test('a tab belongs to one conversation at a time, and another cannot reach it', async t => {
  const f = await fixture(t), tab = await f.grant()
  f.register('session2')
  assert.equal((await f.call('browser_click', { tabId: tab.id, snapshotId: 's', ref: 'e1' }, 'call1')).outcome, 'succeeded')
  assert.equal((await f.call('browser_snapshot', { tabId: tab.id }, 'call2', 'session2')).error.code, 'tab_not_granted')
  assert.equal(await f.grant('session2'), undefined, 'a tab another conversation drives is not even listed')
})

test('an engine-linked child borrows the parent tab but retains its own receipts and artifacts', async t => {
  const f = await fixture(t), tab = await f.attach(await f.grant())
  const child = (name, args, callId, sessionId = 'child1') => f.call(name, args, callId, sessionId, {}, { parent_session_id: 'session1' })
  assert.ok((await child('browser_tabs', {}, 'list')).data.some(item => item.id === tab.id))
  f.bridge.action = async () => ({ page, data: { snapshotId: 'child-snapshot', nodes: [] } })
  const result = await child('browser_snapshot', { tabId: tab.id }, 'shared-id')
  assert.equal(result.outcome, 'succeeded')
  assert.equal(f.service.operation({ ...f.scope, sessionId: 'child1' }, 'shared-id').sessionId, 'child1')
  assert.equal(f.service.operation(f.scope, 'shared-id'), null)
  const artifact = f.service.artifact({ ...f.scope, sessionId: 'child1' }, result.artifacts[0].id)
  assert.equal(JSON.parse(Buffer.from(artifact.data, 'base64').toString()).snapshotId, 'child-snapshot')
  assert.throws(() => f.service.artifact(f.scope, result.artifacts[0].id), /artifact_expired/)
  const before = f.bridge.executions.length
  assert.deepEqual((await child('browser_snapshot', { tabId: tab.id }, 'shared-id')).data, result.data)
  assert.equal(f.bridge.executions.length, before, 'a child retry replays its own receipt')
  assert.equal((await child('browser_snapshot', { tabId: tab.id }, 'shared-id', 'child2')).outcome, 'succeeded')
  assert.equal((await f.call('browser_snapshot', { tabId: tab.id }, 'shared-id')).outcome, 'succeeded')
  assert.equal(f.bridge.executions.length, before + 2, 'siblings and the parent do not share call-ID namespaces')
})

test('child access cannot bypass registration, parent permissions, pause or disconnection', async t => {
  const f = await fixture(t), tab = await f.attach(await f.grant())
  let next = 0
  const child = (parent = 'session1', sessionId = 'child1') => f.call('browser_snapshot', { tabId: tab.id }, 'child-' + ++next, sessionId, {}, { parent_session_id: parent })
  assert.equal((await child('unknown')).error.code, 'session_not_registered')
  f.register('session2')
  assert.equal((await child('session2')).error.code, 'tab_not_granted')
  assert.equal((await child('session1', 'session2')).error.code, 'tab_not_granted', 'a registered unrelated session cannot borrow an asserted parent')
  f.register('child1', { enabled: false })
  assert.equal((await child()).error.code, 'tab_not_granted', 'an explicitly registered child keeps its own tab scope')
  assert.equal((await f.call('browser_tabs', {}, 'disabled-child-list', 'child1', {}, { parent_session_id: 'session1' })).error.code, 'browser_tools_disabled', 'an explicit child policy is not bypassed')
  f.service.revokeSession('child1')
  f.register('session1', { tools: ['browser_tabs'] })
  assert.equal((await child()).error.code, 'browser_tools_disabled')
  f.register('session1', { mode: 'plan' })
  assert.equal((await child()).outcome, 'succeeded', 'plan mode still permits observation')
  assert.equal((await f.call('browser_click', { tabId: tab.id, snapshotId: 's', ref: 'e1' }, 'plan-child', 'child1', {}, { parent_session_id: 'session1' })).error.code, 'browser_tools_disabled')
  f.register('session1', { supportsImages: false })
  assert.equal((await f.call('browser_screenshot', { tabId: tab.id }, 'vision-child', 'child1', {}, { parent_session_id: 'session1' })).error.code, 'model_vision_unavailable')
  f.register()
  await f.service.control(f.scope, tab.id, 'pause')
  assert.equal((await child()).error.code, 'paused')
  await f.service.control(f.scope, tab.id, 'takeOver')
  assert.equal((await child()).error.code, 'user_control')
  await f.service.control(f.scope, tab.id, 'resume')
  f.register('session1', { stopped: true })
  assert.equal((await child()).error.code, 'cancelled')
  f.register()
  f.bridge.emit('disconnected', 'connection1')
  assert.equal((await child()).error.code, 'browser_disconnected')
  f.register('session1', { enabled: false })
  assert.equal((await child()).error.code, 'browser_tools_disabled')
  f.service.revokeSession('session1')
  assert.equal((await child()).error.code, 'session_not_registered')
})

test('parent and child operations share the same per-tab execution queue', async t => {
  const f = await fixture(t), tab = await f.attach(await f.grant())
  let started, release, active = 0, maximum = 0
  const entered = new Promise(resolve => { started = resolve })
  f.bridge.action = async () => {
    maximum = Math.max(maximum, ++active)
    if (active === 1 && !release) { started(); await new Promise(resolve => { release = resolve }) }
    active--
    return { page, data: {} }
  }
  const parent = f.call('browser_snapshot', { tabId: tab.id }, 'parent-call')
  await entered
  const child = f.call('browser_snapshot', { tabId: tab.id }, 'child-call', 'child1', {}, { parent_session_id: 'session1' })
  const deadline = Date.now() + 5000
  while (f.service.executing.size !== 2) {
    assert.ok(Date.now() < deadline, 'both calls must reach the host queue')
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(maximum, 1, 'the child remains queued while the parent is active')
  release()
  assert.ok((await Promise.all([parent, child])).every(result => result.outcome === 'succeeded'))
  assert.equal(maximum, 1)
})

test('browser lineage must come from engine metadata, not tool arguments or headers', async t => {
  const f = await fixture(t)
  assert.equal((await f.call('browser_tabs', { parent_session_id: 'session1' }, 'args', 'child1')).error.code, 'invalid_browser_arguments')
  assert.equal((await f.call('browser_tabs', {}, 'headers', 'child1', { 'X-MAI-Parent-Session-ID': 'session1' })).error.code, 'session_not_registered')
  for (const parent of [null, '', {}, ['session1']]) {
    assert.equal((await f.call('browser_tabs', {}, 'malformed', 'child1', {}, { parent_session_id: parent })).error.code, 'invalid_browser_identity')
  }
  assert.equal(f.bridge.executions.length, 0)
})

test('children use the parent built-in pages and host navigation with separate operation records', async t => {
  const embedded = new Embedded(), received = []
  const f = await fixture(t, {}, {
    control: embedded,
    open: async scope => { received.push(scope); return { url: page.url, title: page.title, text: 'body' } },
    research: async scope => { received.push(scope); return [] },
  })
  f.bridge.emit('disconnected', 'connection1')
  const child = (name, args, callId) => f.call(name, args, callId, 'child1', {}, { parent_session_id: 'session1' })
  const tab = (await child('browser_tabs', {}, 'list')).data[0]
  assert.equal(tab.connectionId, 'builtin-browser')
  assert.equal((await child('browser_snapshot', { tabId: tab.id }, 'snapshot')).outcome, 'succeeded')
  assert.equal((await child('browser_builtin_open', { url: page.url }, 'open')).outcome, 'succeeded')
  assert.equal((await child('browser_research', { queries: ['query'] }, 'search')).outcome, 'succeeded')
  assert.deepEqual(received, [f.scope, f.scope])
  assert.ok(embedded.calls.every(call => call.scope.sessionId === 'session1'))
  assert.equal(f.service.operation({ ...f.scope, sessionId: 'child1' }, 'snapshot').outcome, 'succeeded')
  assert.equal(f.service.operation(f.scope, 'snapshot'), null)
  await f.service.control(f.scope, tab.id, 'pause')
  assert.equal((await child('browser_click', { tabId: tab.id, snapshotId: 'snapshot1', ref: 'e1' }, 'paused')).error.code, 'paused')
  f.service.resetEngine()
  assert.equal((await child('browser_tabs', {}, 'old-engine')).status, 401)
})

test('a child cannot bypass the parent unknown-outcome state or user pause', async t => {
  const f = await fixture(t), tab = await f.attach(await f.grant())
  const child = (name, args, callId) => f.call(name, args, callId, 'child1', {}, { parent_session_id: 'session1' })
  const args = { tabId: tab.id, snapshotId: 'snapshot1', ref: 'e1' }
  f.bridge.action = async () => { throw new BrowserControlError('browser_disconnected', '', true) }
  const unknown = await f.call('browser_click', args, 'unknown-parent')
  assert.equal((await child('browser_click', args, 'blocked')).error.code, 'outcome_unknown')
  f.bridge.action = async () => ({ page, data: { snapshotId: 'observed', nodes: [] } })
  assert.equal((await child('browser_snapshot', { tabId: tab.id }, 'observe')).outcome, 'succeeded')
  assert.equal((await child('browser_recover', { tabId: tab.id, snapshotId: 'observed', operationId: unknown.operationId }, 'recover')).outcome, 'succeeded')
  await f.service.control(f.scope, tab.id, 'pause')
  assert.equal((await child('browser_click', args, 'still-paused')).error.code, 'paused')
})

test('queued child calls recheck the live parent cancellation state before dispatch', async t => {
  const f = await fixture(t), tab = await f.attach(await f.grant())
  const entered = deferred(), release = deferred()
  f.bridge.executions.length = 0
  f.bridge.action = async () => { entered.resolve(); await release.promise; return { page, data: {} } }
  const parent = f.call('browser_snapshot', { tabId: tab.id }, 'active-parent')
  await entered.promise
  const child = f.call('browser_snapshot', { tabId: tab.id }, 'queued-child', 'child1', {}, { parent_session_id: 'session1' })
  const deadline = Date.now() + 5000
  while (f.service.executing.size !== 2) {
    assert.ok(Date.now() < deadline, 'the child must reach the host queue')
    await new Promise(resolve => setImmediate(resolve))
  }
  f.register('session1', { stopped: true })
  release.resolve()
  await parent
  assert.equal((await child).error.code, 'cancelled')
  assert.equal(f.bridge.executions.length, 1, 'the queued child never dispatches')
})

test('duplicate calls execute once and a conflicting parameter set cannot reuse an ID', async t => {
  const f = await fixture(t), tab = await f.grant()
  const args = { tabId: tab.id, snapshotId: 'snap1', ref: 'e1' }
  const results = await Promise.all([f.call('browser_click', args, 'same-call'), f.call('browser_click', args, 'same-call')])
  assert.ok(results.every(result => result.outcome === 'succeeded'))
  assert.equal(f.bridge.executions.length, 1)
  assert.equal((await f.call('browser_click', { ...args, ref: 'e2' }, 'same-call')).error.code, 'operation_conflict')
})

test('an uncertain click blocks subsequent interaction until the user verifies that exact operation', async t => {
  const f = await fixture(t), tab = await f.grant()
  const args = { tabId: tab.id, snapshotId: 'snap1', ref: 'e1' }
  f.bridge.action = async () => { throw new BrowserControlError('browser_disconnected', '', true) }
  const unknown = await f.call('browser_click', args, 'click1')
  assert.equal(unknown.outcome, 'unknown')
  assert.equal((await f.call('browser_click', args, 'click2')).error.code, 'outcome_unknown')
  await assert.rejects(f.service.control(f.scope, tab.id, 'resume'), /outcome_unknown/)
  await assert.rejects(f.service.control(f.scope, tab.id, 'resolveUnknown', 'wrong', f.live()[0].revision), /outcome_unknown/)
  f.bridge.action = async () => ({ page, data: { snapshotId: 'new-snapshot', nodes: [] } })
  assert.equal((await f.call('browser_snapshot', { tabId: tab.id }, 'observe1')).outcome, 'succeeded')
  assert.equal(f.service.state(f.scope).tabs[0].state, 'outcome_unknown')
  await f.service.control(f.scope, tab.id, 'resolveUnknown', unknown.operationId, f.live()[0].revision)
  assert.equal((await f.call('browser_click', { ...args, snapshotId: 'new-snapshot' }, 'click3')).outcome, 'succeeded')
})

test('snapshot artifacts preserve content beyond the engine event preview and are scoped to their session', async t => {
  const f = await fixture(t), tab = await f.grant()
  const data = { snapshotId: 'snapshot1', nodes: [{ role: 'text', name: 'a'.repeat(3000), depth: 0 }] }
  f.bridge.action = async () => ({ page, data })
  const result = await f.call('browser_snapshot', { tabId: tab.id }, 'snapshot-call')
  assert.deepEqual(result.data, data)
  assert.deepEqual((await f.call('browser_snapshot', { tabId: tab.id }, 'snapshot-call')).data, data, 'retries retain the original snapshot result')
  assert.equal(f.bridge.executions.length, 1)
  const operation = f.service.operation(f.scope, 'snapshot-call')
  const artifact = f.service.artifact(f.scope, operation.artifacts[0].id)
  assert.deepEqual(JSON.parse(Buffer.from(artifact.data, 'base64').toString()), data)
  assert.throws(() => f.service.artifact({ ...f.scope, sessionId: 'session2' }, artifact.id), /artifact_expired/)
  f.service.revokeSession('session1', true)
  assert.throws(() => f.service.artifact(f.scope, artifact.id), /artifact_expired/)
})

test('deleted sessions cannot be resurrected by late operation records', async t => {
  const f = await fixture(t), tab = await f.grant()
  let release, started
  const entered = new Promise(resolve => { started = resolve })
  f.bridge.action = async () => { started(); return new Promise(resolve => { release = () => resolve({ page, data: {} }) }) }
  const pending = f.call('browser_click', { tabId: tab.id, snapshotId: 'snap', ref: 'e1' }, 'late-call')
  await entered
  f.service.revokeSession('session1', true)
  release()
  await pending
  assert.equal(existsSync(join(f.root, 'account1/sessions/session1')), false)
  assert.equal(f.store.get('session1', 'late-call'), undefined)
})

test('rotating a runtime invalidates its token and all existing page grants', async t => {
  const f = await fixture(t)
  await f.grant()
  f.service.activateRuntime('account2')
  assert.equal((await f.call('browser_tabs', {}, 'old')).status, 401)
  assert.equal(f.service.state(f.scope).available, false)
})

test('an engine restart keeps the UI path alive on the old bearer while the engine path fails at once', async t => {
  const f = await fixture(t)
  // 界面走真实 MCP 客户端：握手也要过鉴权，401 在 connect 里抛出
  const ui = async bearer => {
    const client = new Client({ name: 'grace', version: '1' })
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(f.service.uiEndpoint), { requestInit: { headers: { Authorization: 'Bearer ' + bearer } } }))
      await client.callTool({ name: 'browser_state', arguments: { session_id: 'session1' } })
      return 200
    } catch (error) { return error.code }
    finally { await client.close().catch(() => {}) }
  }
  const first = f.service.hostDescriptor.bearer
  assert.equal(await ui(first), 200)
  f.service.resetEngine()
  const second = f.service.hostDescriptor.bearer
  assert.notEqual(second, first)
  // /cap 那边要等 runtime 收到新清单才换头，这期间转发来的仍是上一代
  assert.equal(await ui(first), 200, 'the /cap relay may still carry the previous bearer until the runtime pushes the new manifest')
  assert.equal(await ui(second), 200, 'the page follows the new manifest as soon as runtime has it')
  // 引擎那条路不宽限：旧引擎拿着上一代凭据必须立刻进不来
  assert.equal((await f.call('browser_tabs', {}, 'old-engine')).status, 401)
  Object.assign(f.descriptor, f.service.resetEngine())
  assert.equal((await f.call('browser_tabs', {}, 'new-engine')).status, undefined, 'the restarted engine gets a working credential')
  f.service.runtimeClosed()
  assert.equal(await ui(second), 401, 'closing the runtime drops the grace with the descriptor')
})

test('legacy extension connections can use base tools but cannot receive unadvertised commands', async t => {
  const f = await fixture(t, { tools: undefined }), tab = await f.grant()
  assert.deepEqual(tab.tools, [...BROWSER_LEGACY_TOOLS, 'browser_recover'])
  const denied = await f.call('browser_frames', { tabId: tab.id }, 'new-tool')
  assert.equal(denied.error.code, 'unsupported_capability')
  assert.equal((await f.call('browser_snapshot', { tabId: tab.id, frameId: 'frame' }, 'new-frame-argument')).error.code, 'unsupported_capability')
  assert.equal(f.bridge.executions.length, 0)
  await f.call('browser_click', { tabId: tab.id, snapshotId: 's', ref: 'e1' }, 'old-tool')
  assert.equal(f.bridge.executions.length, 1)
})

test('capabilities are negotiated per connection and unknown future tools are not enabled', async t => {
  const f = await fixture(t, { protocol: BROWSER_PROTOCOL_VERSION + 1, minProtocol: 1, tools: ['browser_tabs', 'browser_snapshot', 'browser_future_tool'] })
  const tab = await f.grant()
  assert.deepEqual(tab.tools, ['browser_tabs', 'browser_snapshot', 'browser_recover'])
  assert.equal(f.service.listConnections()[0].protocol, BROWSER_PROTOCOL_VERSION)
  const returned = f.service.listConnections()
  returned[0].tools.push('browser_click')
  assert.equal((await f.call('browser_click', { tabId: tab.id, snapshotId: 's', ref: 'e1' }, 'call')).error.code, 'unsupported_capability')
  assert.equal(f.bridge.executions.length, 0)
})

test('a delayed resume acknowledgement cannot override a newer pause or runtime replacement', async t => {
  const f = await fixture(t), tab = await f.attach(await f.grant())
  await f.service.control(f.scope, tab.id, 'pause')
  let release, entered
  const started = new Promise(resolve => { entered = resolve })
  const request = f.bridge.request.bind(f.bridge)
  f.bridge.request = (connection, command, options) => command.kind === 'resume' ? new Promise(resolve => { release = () => resolve({ page }); entered() }) : request(connection, command, options)
  const pending = f.service.control(f.scope, tab.id, 'resume')
  const failure = assert.rejects(pending, /stale_grant/)
  await started
  await f.service.control(f.scope, tab.id, 'takeOver')
  release(); await failure
  assert.equal(f.service.state(f.scope).tabs[0].state, 'user_control')
  const second = f.service.control(f.scope, tab.id, 'resume')
  const secondFailure = assert.rejects(second, /stale_grant/)
  f.service.activateRuntime('account2')
  release(); await secondFailure
  assert.equal(f.service.state(f.scope).available, false)
})

test('an explicit user pause during a cancelled turn is not cleared by the next prompt', async t => {
  const f = await fixture(t), tab = await f.attach(await f.grant())
  f.register('session1', { stopped: true })
  await f.service.control(f.scope, tab.id, 'pause')
  f.register('session1', { stopped: false })
  assert.equal(f.service.state(f.scope).tabs[0].state, 'paused')
  assert.equal((await f.call('browser_click', { tabId: tab.id, snapshotId: 's', ref: 'e1' }, 'after-cancel')).error.code, 'paused')
})

test('a conversation uses any tab in the browser, taken on first use rather than on listing', async t => {
  const f = await fixture(t)
  f.bridge.tabs = [{ tabId: 7, url: 'https://example.com/inbox', title: 'Inbox', active: true, windowId: 1 }]
  const listing = (await f.call('browser_tabs', {}, 'list1')).data
  assert.equal(listing.length, 1)
  assert.equal(listing[0].url, 'https://example.com/inbox')
  assert.equal(f.bridge.requests.filter(item => item.kind === 'grant').length, 0, 'listing attaches nothing')
  assert.equal((await f.call('browser_click', { tabId: listing[0].id, snapshotId: 's', ref: 'e1' }, 'click1')).outcome, 'succeeded')
  assert.equal(f.bridge.requests.filter(item => item.kind === 'grant').length, 1, 'taken on first use')
  assert.equal(f.live().length, 1)
})

test('a tab released by the user can be taken again, under a new handle', async t => {
  const f = await fixture(t), first = await f.grant()
  await f.call('browser_click', { tabId: first.id, snapshotId: 's', ref: 'e1' }, 'click1')
  await f.service.control(f.scope, first.id, 'revoke')
  const again = await f.grant()
  assert.ok(again, 'a released tab comes back to the listing')
  assert.notEqual(again.id, first.id, 'the old handle stays with the released grant')
  assert.equal((await f.call('browser_click', { tabId: again.id, snapshotId: 's', ref: 'e1' }, 'click2')).outcome, 'succeeded')
})

test('the agent opens a page of its own without asking anyone', async t => {
  const f = await fixture(t)
  const result = await f.call('browser_open_tab', { url: 'https://anything.test/page' }, 'open1')
  assert.equal(result.outcome, 'succeeded')
  assert.equal(result.data.tab.createdByAgent, true)
  assert.ok(f.bridge.requests.some(item => item.kind === 'open' && item.url === 'https://anything.test/page'))
})

test('new tabs stay built-in across engine restart; explicit external selection still works', async t => {
  const embedded = new Embedded(), opened = []
  let rawTabId = 1000
  embedded.open = async (scope, url) => { const tab = { tabId: ++rawTabId, url, title: 'New built-in page', active: false, windowId: 1 }; opened.push(tab); return tab }
  const list = embedded.list.bind(embedded)
  embedded.list = scope => [...list(scope), ...opened]
  const f = await fixture(t, {}, { control: embedded })
  const first = await f.call('browser_open_tab', { url: page.url }, 'new-builtin')
  assert.equal(first.outcome, 'succeeded')
  assert.equal(first.data.tab.connectionId, 'builtin-browser')
  assert.equal(first.data.tab.createdByAgent, true)
  assert.equal((await f.call('browser_open_tab', { url: page.url }, 'new-builtin')).data.tab.id, first.data.tab.id)
  assert.equal(opened.length, 1)
  assert.equal(f.bridge.requests.some(request => request.kind === 'open'), false)
  assert.deepEqual(new BrowserOperationStore(join(f.root, 'account1')).readConnection('session1'), { kind: 'builtin' })
  Object.assign(f.descriptor, f.service.resetEngine())
  f.register()
  const second = await f.call('browser_open_tab', { url: page.url }, 'after-restart')
  assert.equal(second.data.tab.connectionId, 'builtin-browser')
  assert.notEqual(first.data.tab.id, second.data.tab.id)
  assert.equal(opened.length, 2, 'a new tab must not navigate or replace an existing form')
  const external = await f.call('browser_open_tab', { url: page.url, browser: 'external' }, 'explicit-external')
  assert.equal(external.data.tab.connectionId, 'connection1')
  Object.assign(f.descriptor, f.service.resetEngine())
  f.register()
  const continued = await f.call('browser_open_tab', { url: page.url }, 'continue-external')
  assert.equal(continued.data.tab.connectionId, 'connection1', 'an external-browser task must also retain its choice')
  f.bridge.emit('disconnected', 'connection1')
  assert.equal((await f.call('browser_open_tab', { url: page.url }, 'external-offline')).error.code, 'browser_disconnected', 'a missing external browser must not silently change the environment')
  assert.equal((await f.call('browser_open_tab', { url: page.url, browser: 'builtin' }, 'back-to-builtin')).data.tab.connectionId, 'builtin-browser')
})

test('a late built-in open cannot attach control to a replacement engine', async t => {
  const embedded = new Embedded(), entered = deferred(), opened = deferred()
  embedded.open = async () => { entered.resolve(); return opened.promise }
  const f = await fixture(t, {}, { control: embedded })
  const pending = f.call('browser_open_tab', { url: page.url }, 'old-engine-open')
  await entered.promise
  Object.assign(f.descriptor, f.service.resetEngine())
  f.register()
  opened.resolve({ tabId: 99, ...page, active: false, windowId: 1 })
  assert.equal((await pending).outcome, 'failed')
  assert.equal(f.live().length, 0)
  assert.equal(embedded.calls.some(call => call.request.kind === 'grant'), false)
})

test('built-in navigation records its browser even when no tab has been attached', async t => {
  const embedded = new Embedded()
  embedded.open = async () => ({ tabId: 99, ...page, active: false, windowId: 1 })
  const f = await fixture(t, {}, { control: embedded, open: async () => ({ ...page, text: 'Article' }) })
  f.bridge.emit('disconnected', 'connection1')
  assert.equal((await f.call('browser_builtin_open', { url: page.url }, 'open')).outcome, 'succeeded')
  Object.assign(f.descriptor, f.service.resetEngine())
  f.register()
  const result = await f.call('browser_open_tab', { url: page.url }, 'resume')
  assert.equal(result.outcome, 'succeeded')
  assert.equal(result.data.tab.connectionId, 'builtin-browser')
})

test('completed script errors leave the page usable; interrupted actions still carry the exact recovery ID', async t => {
  const f = await fixture(t), tab = await f.grant()
  f.bridge.action = async () => { throw new BrowserControlError('page_script_failed', 'ReferenceError: ok is not defined') }
  const failed = await f.call('browser_evaluate', { tabId: tab.id, expression: 'ok' }, 'bad-query')
  assert.equal(failed.error.code, 'page_script_failed')
  assert.equal(f.live()[0].state, 'ready')
  f.bridge.action = async () => ({ page, data: { inputDispatched: true } })
  const click = { tabId: tab.id, snapshotId: 's', ref: 'e1' }
  assert.equal((await f.call('browser_click', click, 'after-query')).outcome, 'succeeded')
  f.bridge.action = async () => { throw new BrowserControlError('operation_timeout', '', true) }
  const unknown = await f.call('browser_click', click, 'timeout')
  const blocked = await f.call('browser_evaluate', { tabId: tab.id, expression: '1+1' }, 'blocked')
  assert.notEqual(blocked.operationId, unknown.operationId)
  assert.equal(blocked.unknownOperationId, unknown.operationId)
  assert.match(blocked.error.recovery, /Omit operationId/)
  f.bridge.action = async () => ({ page, data: { snapshotId: 'observed', nodes: [] } })
  const observed = await f.call('browser_snapshot', { tabId: tab.id }, 'observe')
  assert.equal(observed.data.unknownOperationId, unknown.operationId)
  const recovered = await f.call('browser_recover', { tabId: tab.id, snapshotId: 'observed' }, 'recover-without-guessing')
  assert.equal(recovered.outcome, 'succeeded')
  assert.equal(recovered.data.replayed, false)
  assert.equal(f.live()[0].state, 'ready')
})

test('a new tab whose acknowledgement is lost leaves no orphan control behind', async t => {
  const f = await fixture(t)
  f.bridge.opened = async () => { throw new BrowserControlError('operation_timeout', '', true) }
  const result = await f.call('browser_open_tab', { url: page.url }, 'new-tab')
  assert.equal(result.outcome, 'unknown')
  const opened = f.bridge.requests.find(item => item.kind === 'open')
  assert.ok(f.bridge.requests.some(request => request.kind === 'revoke' && request.grantId === opened.grant.id))
  assert.deepEqual(f.live(), [], 'a half-created tab is not left in the conversation')
})

test('restored tool calls return the durable receipt without replay, while old tab handles stay invalid', async t => {
  const f = await fixture(t), oldTab = await f.grant()
  const args = { tabId: oldTab.id, snapshotId: 's', ref: 'e1' }
  const first = await f.call('browser_click', args, 'persistent-call')
  Object.assign(f.descriptor, f.service.resetEngine())
  f.register()
  const newTab = await f.grant()
  assert.notEqual(newTab.id, oldTab.id)
  const receipt = await f.call('browser_click', args, 'persistent-call')
  assert.equal(receipt.operationId, first.operationId)
  assert.equal(f.bridge.executions.length, 1)
  assert.equal((await f.call('browser_click', args, 'new-call-old-tab')).error.code, 'tab_not_granted')
  assert.equal((await f.call('browser_click', { ...args, tabId: newTab.id }, 'persistent-call')).error.code, 'operation_conflict')
})

test('replaying a screenshot after switching to a model without vision never emits an image', async t => {
  const f = await fixture(t), tab = await f.grant()
  const jpeg = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#ffffff' } }).jpeg().toBuffer()
  f.bridge.action = async () => ({ page, image: { data: jpeg.toString('base64'), mimeType: 'image/jpeg' } })
  assert.equal((await f.call('browser_screenshot', { tabId: tab.id }, 'image')).outcome, 'succeeded')
  f.register('session1', { supportsImages: false })
  assert.equal((await f.call('browser_screenshot', { tabId: tab.id }, 'image')).error.code, 'model_vision_unavailable')
  assert.equal(f.bridge.executions.length, 1)
})

test('a partial final journal record is repaired before new durable records are appended', async t => {
  const f = await fixture(t)
  const record = { epoch: 'epoch', generation: 1, hash: 'hash', operation: { sessionId: 'session1', toolCallId: 'call1', operationId: 'op1', tool: 'browser_click', startedAt: 1, outcome: 'unknown', input: {} } }
  f.store.save(record)
  appendFileSync(join(f.root, 'account1/sessions/session1/operations.jsonl'), '{"interrupted":')
  const reloaded = new BrowserOperationStore(join(f.root, 'account1'))
  assert.equal(reloaded.get('session1', 'call1').operation.outcome, 'unknown')
  reloaded.save({ ...record, operation: { ...record.operation, endedAt: 2, outcome: 'succeeded' } })
  assert.equal(new BrowserOperationStore(join(f.root, 'account1')).get('session1', 'call1').operation.outcome, 'succeeded')
})

test('可以关闭用户打开的页面，计划模式可以读取但不能点击', async t => {
  const f = await fixture(t), tab = await f.grant()
  await f.attach(tab)
  f.register('session1', { mode: 'plan' })
  assert.equal((await f.call('browser_snapshot', { tabId: tab.id }, 'plan-read')).outcome, 'succeeded')
  assert.equal((await f.call('browser_click', { tabId: tab.id, snapshotId: 's', ref: 'e1' }, 'plan-click')).error.code, 'browser_tools_disabled')
  f.register()
  assert.equal((await f.call('browser_close_tab', { tabId: tab.id }, 'close-user-page')).outcome, 'succeeded')
  assert.equal(f.bridge.executions.filter(request => request.tool === 'browser_close_tab').length, 1)
})

test('未知结果可由 Agent 观察后恢复，但恢复不重放动作也不绕过用户暂停', async t => {
  const f = await fixture(t), tab = await f.grant()
  f.bridge.action = async request => {
    if (request.tool === 'browser_click') throw new BrowserControlError('connection_lost', '', true)
    return { page, data: { snapshotId: 'checked', nodes: [], truncated: false, omitted: 0 } }
  }
  const unknown = await f.call('browser_click', { tabId: tab.id, snapshotId: 'old', ref: 'e1' }, 'uncertain')
  assert.equal(unknown.outcome, 'unknown')
  const args = { tabId: tab.id, snapshotId: 'checked', operationId: unknown.operationId }
  assert.equal((await f.call('browser_recover', args, 'no-observation')).error.code, 'stale_ref')
  await f.call('browser_snapshot', { tabId: tab.id }, 'observe-result')
  assert.equal((await f.call('browser_recover', { ...args, operationId: 'other' }, 'wrong-operation')).error.code, 'stale_ref')
  assert.equal((await f.call('browser_recover', args, 'recover')).outcome, 'succeeded')
  assert.equal(f.live()[0].state, 'ready')
  assert.equal(f.bridge.executions.filter(request => request.tool === 'browser_click').length, 1)
  const second = await f.call('browser_click', { tabId: tab.id, snapshotId: 'new', ref: 'e1' }, 'uncertain-again')
  await f.call('browser_snapshot', { tabId: tab.id }, 'observe-again')
  await f.service.control(f.scope, tab.id, 'pause')
  assert.equal((await f.call('browser_snapshot', { tabId: tab.id }, 'read-after-pause')).error.code, 'paused')
  assert.equal((await f.call('browser_recover', { ...args, operationId: second.operationId }, 'after-pause')).error.code, 'paused')
})

test('MCP 支持大段填写与本机路径上传，文件在工具返回后仍可提交', async t => {
  const f = await fixture(t), tab = await f.grant(), source = join(f.root, 'attachment.txt')
  writeFileSync(source, 'UPLOAD-FROM-PATH')
  let copied
  f.bridge.action = async request => {
    assert.equal(request.expiresAt, 0)
    if (request.tool === 'browser_upload') {
      copied = request.files[0].path
      assert.notEqual(copied, source)
      assert.equal(readFileSync(copied, 'utf8'), 'UPLOAD-FROM-PATH')
      writeFileSync(source, 'CHANGED')
      assert.equal(readFileSync(copied, 'utf8'), 'UPLOAD-FROM-PATH')
    }
    return { page, data: { valueMatches: true } }
  }
  assert.equal((await f.call('browser_fill', { tabId: tab.id, snapshotId: 's', ref: 'e1', text: '中文'.repeat(100000) }, 'long-fill')).outcome, 'succeeded')
  assert.equal((await f.call('browser_upload', { tabId: tab.id, snapshotId: 's', ref: 'e1', paths: [source] }, 'path-upload')).outcome, 'succeeded')
  assert.equal(readFileSync(copied, 'utf8'), 'UPLOAD-FROM-PATH')
  assert.deepEqual(f.store.uploads.list('session1', tab.id), [])
  assert.equal(f.live()[0].expiresAt, 0)
  assert.equal(f.bridge.requests.find(request => request.kind === 'grant').grant.expiresAt, 0)
  await f.service.control(f.scope, tab.id, 'revoke')
  await f.store.uploads.collect()
  assert.equal(existsSync(copied), false)
})

test('不确定的路径上传保留已交给页面的文件，确定失败的上传清理副本', async t => {
  const f = await fixture(t), tab = await f.grant(), source = join(f.root, 'pending.txt')
  writeFileSync(source, 'LATER-SUBMIT')
  let copied
  f.bridge.action = async request => {
    if (request.tool !== 'browser_upload') return { page }
    copied = request.files[0].path
    throw new BrowserControlError('upload_interrupted', '', request.args.snapshotId === 'uncertain')
  }
  const args = { tabId: tab.id, ref: 'e1', paths: [source] }
  assert.equal((await f.call('browser_upload', { ...args, snapshotId: 'certain' }, 'certain-upload')).outcome, 'failed')
  assert.equal(existsSync(copied), false)
  assert.equal((await f.call('browser_upload', { ...args, snapshotId: 'uncertain' }, 'uncertain-upload')).outcome, 'unknown')
  assert.equal(readFileSync(copied, 'utf8'), 'LATER-SUBMIT')
})

test('未知结果可先处理已观察弹窗，再快照恢复；用户暂停仍禁止处理弹窗', async t => {
  const f = await fixture(t), tab = await f.grant()
  const dialog = { id: 'dialog1', type: 'confirm', message: 'Continue?' }
  f.bridge.action = async request => {
    if (request.tool === 'browser_evaluate') {
      f.bridge.emit('event', 'connection1', { kind: 'dialog', grantId: tab.id, dialog })
      throw new BrowserControlError('cancelled', '', true)
    }
    if (request.tool === 'browser_handle_dialog') f.bridge.emit('event', 'connection1', { kind: 'dialog', grantId: tab.id })
    return { page, data: { snapshotId: 'after-dialog', nodes: [], truncated: false, omitted: 0 } }
  }
  const unknown = await f.call('browser_evaluate', { tabId: tab.id, expression: 'confirm("Continue?")' }, 'script-dialog')
  assert.equal(unknown.outcome, 'unknown')
  assert.equal((await f.call('browser_handle_dialog', { tabId: tab.id, dialogId: dialog.id, action: 'dismiss' }, 'handle-dialog')).outcome, 'succeeded')
  assert.equal(f.live()[0].unknownOperationId, unknown.operationId)
  assert.equal((await f.call('browser_recover', { tabId: tab.id, snapshotId: 'after-dialog', operationId: unknown.operationId }, 'before-snapshot')).error.code, 'stale_ref')
  await f.call('browser_snapshot', { tabId: tab.id }, 'after-dialog-snapshot')
  assert.equal((await f.call('browser_recover', { tabId: tab.id, snapshotId: 'after-dialog', operationId: unknown.operationId }, 'after-dialog-recover')).outcome, 'succeeded')
  await f.call('browser_evaluate', { tabId: tab.id, expression: 'confirm("Continue?")' }, 'second-script-dialog')
  await f.service.control(f.scope, tab.id, 'pause')
  assert.equal((await f.call('browser_handle_dialog', { tabId: tab.id, dialogId: dialog.id, action: 'dismiss' }, 'paused-dialog')).error.code, 'paused')
})
