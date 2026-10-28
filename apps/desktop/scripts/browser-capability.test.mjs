/**
 * [INPUT]: 依赖真实 runtime、浏览器能力与显式 WebSocket。
 * [OUTPUT]: 验证能力注册、会话协作、浏览器调用与截图服务排队诊断。
 * [POS]: 桌面能力集成回归；所有进程使用隔离夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { BROWSER_TOOL_NAMES, BROWSER_UI_CHANGED, BROWSER_UI_MCP_NAME } from '@monkeyai/protocol/browser'
import { runtimeCapabilityUrl } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { CapabilityHost } from '@monkeyai/capability-kit'
import { BrowserService } from '../src/main/browser/service.ts'
import { BrowserOperationStore } from '../src/main/browser/operations.ts'
import { browserCapability } from '../src/main/browser/capability.ts'
import { ACCESS_TOKEN, MODEL_ID, REFRESH_TOKEN, startControlPlane } from '../../../packages/contract/src/control-plane.ts'
import { launchRuntime } from '../../../packages/contract/src/launch.ts'

// main 作为能力进程连真实的 runtime（Go 内核 + 假引擎）：经 WebSocket 注册浏览器能力，界面经 runtime 的 /cap 读浏览器状态并收通知；
// 引擎退出时 runtime 让能力换 bearer、重新注册，界面照常可用。

class Bridge extends EventEmitter {
  welcome() {}
  async request() { return {} }
}

async function until(check, what) {
  const deadline = Date.now() + 10_000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

/** 起真的运行时（假引擎）；account 为真时带控制面与刚登录的 token（建会话要有模型） */
async function runtime(t, { account = false } = {}) {
  const cp = account ? await startControlPlane() : null
  if (cp) t.after(() => cp.close())
  const rt = await launchRuntime({
    ...(cp ? { serverUrl: cp.url, credentials: { server: cp.url, tokens: { accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN, expiresAt: new Date(Date.now() + 3600_000).toISOString() } } } : {}),
  })
  t.after(() => rt.dispose())
  const page = await rt.connect()
  await page.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
  if (cp) await page.request(M.configSync.name, {})
  return { rt, page }
}

test('main registers the browser capability over WebSocket and the page reads its state through /cap', { timeout: 60_000 }, async t => {
  const { rt, page } = await runtime(t, { account: true })
  const service = new BrowserService(new Bridge(), account => new BrowserOperationStore(join(rt.root, 'browser', account)))
  await service.start()
  service.activateRuntime('account1')
  const provider = browserCapability(() => service, 'test')
  for (const tool of ['browser_focus_tab', 'browser_builtin_get_visibility', 'browser_builtin_set_visibility']) {
    assert.equal(provider.manifest().provides.mcp[0].tools.includes(tool), false, 'browser panel and foreground controls are not exposed to agents')
  }
  assert.deepEqual(provider.manifest().session.profiles.default.preload_tools, [
    'mcp__monkeyai_browser__browser_tabs',
    'mcp__monkeyai_browser__browser_research',
    'mcp__monkeyai_browser__browser_builtin_open',
  ])
  let connections = 0
  class InjectedWebSocket extends WebSocket {
    constructor(...args) { super(...args); connections++ }
  }
  const host = new CapabilityHost({ WebSocket: InjectedWebSocket, name: 'test', providers: [provider], onSessionDeleted() {}, log() {} })
  service.on('changed', () => host.refresh('browser'))
  t.after(async () => {
    host.disconnect()
    await service.close()
  })
  host.connect(rt.endpoint)
  assert.equal(connections, 1, '能力连接必须使用调用方注入的构造器')

  // 界面：ACP 看到在线能力，MCP 经 /cap 读状态
  await until(async () => (await page.request(M.capabilitiesList.name, {})).capabilities.some(item => item.id === 'browser'), 'browser registration')
  const firstBearer = service.hostDescriptor.bearer
  const mcp = new Client({ name: 'page', version: '1' })
  const notices = []
  mcp.fallbackNotificationHandler = async notification => { if (notification.method === BROWSER_UI_CHANGED) notices.push(notification.params) }
  await mcp.connect(new StreamableHTTPClientTransport(new URL(runtimeCapabilityUrl(rt.endpoint, BROWSER_UI_MCP_NAME)), { requestInit: { headers: { Authorization: `Bearer ${rt.endpoint.token}` } } }))
  t.after(() => mcp.close())
  const state = async sessionId => (await mcp.callTool({ name: 'browser_state', arguments: { session_id: sessionId } })).structuredContent.result
  assert.equal((await state('session1')).reason, 'session_not_registered')

  // 建会话：runtime 发来的生命周期请求由能力映射成浏览器服务的会话登记
  const { sessionId } = await page.request('session/new', { cwd: rt.workspace, mcpServers: [], _meta: { model: MODEL_ID } })
  await until(async () => (await state(sessionId)).enabled === true, 'session registered with the browser service')
  await until(() => notices.some(notice => notice.sessionId === sessionId), 'state change notification')
  // 自动装入的能力不预生成会话 id（只有页面点名能力时才有），所以按顺序取建会话的那条
  const creates = () => rt.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/create').map(entry => entry.message.params)
  const browserServer = params => params?.resource_config?.mcp_config?.servers?.find(item => item.name === 'monkeyai_browser')
  assert.equal(creates().length, 1)
  assert.ok(creates()[0]?.preload_tools?.includes('mcp__monkeyai_browser__browser_research'), 'every session preloads browser research')
  assert.equal(browserServer(creates()[0])?.headers?.Authorization, 'Bearer ' + firstBearer, 'the engine gets the browser host credential of this generation')

  // 引擎退出：runtime 让能力换 bearer、重新注册；界面经 /cap 的请求换上新凭据照常可用
  await page.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'crash:' }] })
  await until(() => service.hostDescriptor.bearer !== firstBearer, 'bearer rotation')
  await until(async () => (await state(sessionId)).reason === 'session_not_registered', 'state read with the new credentials')
  assert.notEqual(service.hostDescriptor.bearer, firstBearer)
  // 下一轮引擎重新拉起来，会话按新凭据重新建
  await page.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'after restart' }] })
  await until(async () => (await state(sessionId)).enabled === true, 'session re-registered after the engine restart')
  const resumed = creates().filter(params => params?.resume === sessionId)
  assert.equal(resumed.length, 1, 'the session is resumed once in the new engine')
  assert.equal(browserServer(resumed[0])?.headers?.Authorization, 'Bearer ' + service.hostDescriptor.bearer, 'the restarted engine gets the new credential, not the old one')
})

test('the render capability renders through /cap and refuses bad requests', { timeout: 60_000 }, async t => {
  const { renderCapability } = await import('../src/main/capabilities/render.ts')
  const { rt } = await runtime(t)
  const renders = []
  let account = 'account1'
  const render = renderCapability({ version: 'test', accountId: () => account, render: async (ownerId, scope, path, html, width, height) => { renders.push({ ownerId, scope, path, html, width, height }); return 'data:image/jpeg;base64,AAAA' } })
  await render.start()
  const host = new CapabilityHost({ WebSocket, name: 'test', providers: [], onSessionDeleted() {}, log() {} })
  t.after(async () => { host.disconnect(); await render.close() })
  host.connect(rt.endpoint)
  host.addProvider(render)
  const mcp = new Client({ name: 'design', version: '1' })
  await until(async () => {
    try { await mcp.connect(new StreamableHTTPClientTransport(new URL(runtimeCapabilityUrl(rt.endpoint, 'monkeyai-render')), { requestInit: { headers: { Authorization: `Bearer ${rt.endpoint.token}` } } })); return true } catch { return false }
  }, 'render registration')
  t.after(() => mcp.close())
  const result = await mcp.callTool({ name: 'render_html', arguments: { session_id: 'session1', path: 'deck/1.html', html: '<p>hi</p>', width: 640, height: 360 } })
  assert.deepEqual(result.structuredContent.result, { data_url: 'data:image/jpeg;base64,AAAA' })
  assert.deepEqual(renders, [{ ownerId: -1, scope: { accountId: 'account1', sessionId: 'session1' }, path: 'deck/1.html', html: '<p>hi</p>', width: 640, height: 360 }])
  const largeHtml = `<img src="data:image/png;base64,${'A'.repeat(5 * 1024 * 1024)}">`
  const large = await mcp.callTool({ name: 'render_html', arguments: { session_id: 'session1', path: 'poster/index.html', html: largeHtml, width: 1080, height: 1440 } })
  assert.deepEqual(large.structuredContent.result, { data_url: 'data:image/jpeg;base64,AAAA' })
  assert.equal(renders[1].html.length, largeHtml.length, 'render accepts an inlined poster payload larger than the generic 4 MiB MCP default')
  await assert.rejects(mcp.callTool({ name: 'render_html', arguments: { session_id: '../x', path: 'a', html: '', width: 640, height: 360 } }), /invalid_render_request/)
  await assert.rejects(mcp.callTool({ name: 'render_html', arguments: { session_id: 's', path: 'a', html: '', width: 20000, height: 360 } }), /invalid_preview_bounds/)
  account = null
  await assert.rejects(mcp.callTool({ name: 'render_html', arguments: { session_id: 's', path: 'a', html: '', width: 640, height: 360 } }), /invalid_render_request/)
  // 直连能力不经 runtime：没有能力自己的凭据就进不去
  const direct = await fetch(render.manifest?.() ? render.manifest().provides.mcp[0].url : 'http://127.0.0.1:1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => ({ status: 0 }))
  assert.ok([401, 0].includes(direct.status))
})

test('render diagnostics show queued requests, slot release after errors and service lifetime', { timeout: 10_000 }, async t => {
  const { renderCapability } = await import('../src/main/capabilities/render.ts')
  const logs = [], slots = []
  let queued
  const queueEntered = new Promise(resolve => { queued = resolve })
  const render = renderCapability({
    version: 'test', accountId: () => 'account',
    log: line => { const event = JSON.parse(line.slice('[preview-trace] '.length)); logs.push(event); if (event.stage === 'queue-wait' && event.status === 'start') queued() },
    render: async (_owner, _scope, _path, _html, _width, _height, requestId) => {
      if (slots.length >= 2) return 'data:image/png;base64,AA=='
      return new Promise((resolve, reject) => slots.push({ resolve, reject, requestId }))
    },
  })
  await render.start()
  t.after(() => render.close())
  const server = render.manifest().provides.mcp[0]
  const client = new Client({ name: 'render-log-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }))
  t.after(() => client.close())
  const ids = [1, 2, 3].map(n => '00000000-0000-4000-8000-00000000000' + n)
  const calls = ids.map(request_id => client.callTool({ name: 'render_html', arguments: { request_id, session_id: 'session', path: 'private-path', html: '<p>private-page</p>', width: 320, height: 240 } }))
  const results = Promise.allSettled(calls)
  await queueEntered
  assert.equal(slots.length, 2)
  assert.ok(logs.some(event => event.stage === 'queue' && event.active === 2))
  slots[0].reject(new Error('private error content'))
  slots[1].resolve('data:image/png;base64,AA==')
  const settled = await results
  assert.equal(settled.filter(result => result.status === 'rejected').length, 1)
  assert.equal(logs.filter(event => event.stage === 'slot' && event.status === 'released').length, 3)
  assert.ok(logs.some(event => event.stage === 'queue-wait' && event.status === 'done'))
  assert.ok(logs.some(event => event.stage === 'request' && event.status === 'error'))
  assert.deepEqual(new Set(logs.filter(event => event.stage === 'slot').map(event => event.request_id)), new Set(ids))
  await render.close()
  assert.ok(logs.some(event => event.stage === 'service-start' && event.status === 'done'))
  assert.ok(logs.some(event => event.stage === 'service-close' && event.status === 'done' && event.active === 0))
  assert.ok(!JSON.stringify(logs).includes('private'))
})
