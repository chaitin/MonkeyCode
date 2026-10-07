import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { BROWSER_TOOL_NAMES, BROWSER_UI_CHANGED, BROWSER_UI_MCP_NAME } from '@monkeyai/protocol/browser'
import { runtimeCapabilityUrl } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { BrowserService } from '../src/main/browser/service.ts'
import { BrowserOperationStore } from '../src/main/browser/operations.ts'
import { browserCapability } from '../src/main/browser/capability.ts'
import { CapabilityHost } from '../src/main/capabilities/host.ts'
import { Runtime } from '../../../packages/runtime/src/runtime.ts'
import { LocalConfig } from '../../../packages/runtime/src/store/local-config.ts'
import { startHttpServer } from '../../../packages/runtime/src/http/server.ts'

// main 作为能力进程连真实的 runtime：经 WebSocket 注册浏览器能力，界面经 runtime 的 /cap 读浏览器状态并收通知；
// 引擎重启时 runtime 让能力换 bearer、重新注册，界面照常可用。

class Bridge extends EventEmitter {
  welcome() {}
  async request() { return {} }
}

async function until(check, what) {
  const deadline = Date.now() + 5000
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

test('main registers the browser capability over WebSocket and the page reads its state through /cap', { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-browser-capability-'))
  const service = new BrowserService(new Bridge(), account => new BrowserOperationStore(join(root, account)))
  await service.start()
  service.activateRuntime('account1')
  const engine = Object.assign(new EventEmitter(), {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => engine.info,
    stop: async () => {},
    listExperts: async () => [],
  })
  const runtime = new Runtime({ engine, profileDir: root, local: new LocalConfig(root, Buffer.alloc(32, 1)), log: () => {} })
  const http = await startHttpServer({ origins: [], acp: stream => runtime.app.connect(stream), capability: name => runtime.capabilityTarget(name) })
  const endpoint = { httpBase: `http://127.0.0.1:${http.port}`, token: http.token }
  const host = new CapabilityHost({ providers: [browserCapability(() => service, 'test')], onSessionDeleted() {}, log() {} })
  service.on('changed', () => host.refresh('browser'))
  t.after(async () => {
    host.disconnect()
    await http.close()
    await runtime.shutdown()
    await service.close()
    rmSync(root, { recursive: true, force: true })
  })
  host.connect(endpoint)

  // 界面：ACP 看到在线能力，MCP 经 /cap 读状态
  const ui = acp.client({ name: 'page' }).connect(runtime.app)
  t.after(() => ui.close())
  await ui.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  await until(async () => (await ui.agent.request(M.capabilitiesList.name, {})).capabilities.some(item => item.id === 'browser'), 'browser registration')
  const firstBearer = service.hostDescriptor.bearer
  const mcp = new Client({ name: 'page', version: '1' })
  const notices = []
  mcp.fallbackNotificationHandler = async notification => { if (notification.method === BROWSER_UI_CHANGED) notices.push(notification.params) }
  await mcp.connect(new StreamableHTTPClientTransport(new URL(runtimeCapabilityUrl(endpoint, BROWSER_UI_MCP_NAME)), { requestInit: { headers: { Authorization: `Bearer ${endpoint.token}` } } }))
  t.after(() => mcp.close())
  const state = async sessionId => (await mcp.callTool({ name: 'browser_state', arguments: { session_id: sessionId } })).structuredContent.result
  assert.equal((await state('session1')).reason, 'session_not_registered')

  // runtime 发来的生命周期请求由能力映射成浏览器服务的会话登记
  await browserCapability(() => service, 'test').session({ capability: 'browser', sessionId: 'session1', cwd: '/work', phase: 'active', mode: 'auto', model: { supportsImages: true }, stopped: false, servers: { monkeyai_browser: { enabled: true, tools: BROWSER_TOOL_NAMES } } })
  assert.equal((await state('session1')).enabled, true)
  await until(() => notices.some(notice => notice.sessionId === 'session1'), 'state change notification')

  // 引擎重启：runtime 让能力换 bearer、重新注册；界面经 /cap 的请求换上新凭据照常可用
  engine.emit('exit', 0)
  await until(() => service.hostDescriptor.bearer !== firstBearer, 'bearer rotation')
  await until(async () => (await state('session1')).reason === 'session_not_registered', 'state read with the new credentials')
  assert.notEqual(service.hostDescriptor.bearer, firstBearer)
})
