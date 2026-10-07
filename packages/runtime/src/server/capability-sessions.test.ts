import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { DESIGN_CANVAS_TOOLS, type CapabilityManifest, type CapabilitySessionRequest } from '@monkeyai/protocol'
import { BROWSER_TOOL_NAMES } from '@monkeyai/protocol/browser'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { MEDIA_MCP_TOOLS } from '../media/media-mcp.ts'
import { startRuntime, until } from '../test-helpers/runtime-harness.ts'

// 一项"浏览器式"能力：auto 装进每个会话、声明 lifecycle，引擎重启时换凭据重新注册。
const browser = (bearer: string): CapabilityManifest => ({
  schema_version: 1, kind: 'capability', id: 'browser', version: '1',
  provides: { mcp: [{ name: 'monkeyai_browser', url: 'http://127.0.0.1:12345/mcp/browser', headers: { Authorization: 'Bearer ' + bearer }, agent: true, tools: [...BROWSER_TOOL_NAMES] }] },
  lifecycle: true,
  session: { auto: true, profiles: { default: { preload_tools: ['mcp__monkeyai_browser__browser_tabs'] } } },
})

test('capability access follows real session IDs, cancellation, mode changes, engine restart, restoration and deletion', { timeout: 20000 }, async t => {
  const h = await startRuntime(t)
  const live = new Map<string, CapabilitySessionRequest>()
  const cap = await h.capability(browser('first-browser-secret'), {
    session: request => { if (request.phase === 'closed' || request.phase === 'released') live.delete(request.sessionId); else live.set(request.sessionId, request) },
    reset: () => browser('replacement-browser-secret'),
  })
  const c = h.client('browser-client')
  await c.init()
  const sid = await c.newSession()
  const enabled = () => live.get(sid)?.servers.monkeyai_browser?.enabled
  const set = (on: boolean) => c.agent.request(M.sessionResourcesSet.name, { sessionId: sid, change: { kind: 'resource', id: 'mcp/monkeyai_browser', enabled: on } })
  // 能力在线就交给会话，不需要再点一次
  assert.equal(enabled(), true)
  assert.deepEqual(cap.sessions.map(request => request.phase), ['active'], 'a new session receives access only after the engine created it')
  const firstCreate = h.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/create')!
  assert.ok(JSON.stringify(firstCreate.message.params?.resource_config).includes('first-browser-secret'), 'the engine receives the capability credentials')
  assert.deepEqual(firstCreate.message.params?.preload_tools, ['mcp__monkeyai_browser__browser_tabs'])
  const view = await c.agent.request<{ capabilities: Record<string, { available: boolean }> }>(M.configGet.name, {})
  assert.ok(!JSON.stringify(view).includes('first-browser-secret'))
  assert.equal(view.capabilities.browser.available, true)

  const pending = c.prompt(sid, 'hang')
  await until(() => c.received.states.some(state => state.sessionId === sid && state.state.status === 'running'), 'turn running')
  await c.cancel(sid)
  await pending
  assert.equal(live.get(sid)?.stopped, true)
  await c.agent.request(acp.methods.agent.session.setMode, { sessionId: sid, modeId: 'bypassPermissions' })
  assert.equal(live.get(sid)?.stopped, true, 'changing permissions does not resume a cancelled task')
  assert.equal(live.get(sid)?.mode, 'bypassPermissions')
  await c.prompt(sid, 'continue')
  assert.equal(live.get(sid)?.stopped, false)
  await set(false)
  assert.equal(enabled(), false)
  await set(true)
  await h.runtime.restartEngine()
  await until(() => cap.resets() === 1, 'capability reset')
  const creates = () => h.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/create')
  await set(true)
  await until(() => JSON.stringify(creates().at(-1)?.message.params?.resource_config).includes('replacement-browser-secret'), 'restoration with the re-registered credentials')
  assert.deepEqual(creates().at(-1)!.message.params?.preload_tools, ['mcp__monkeyai_browser__browser_tabs'])
  assert.equal(enabled(), true)
  const history = readFileSync(join(h.root, 'runtime/sessions', sid, 'events.jsonl'), 'utf8')
  assert.ok(!history.includes('browser-secret'), 'capability credentials are not conversation history')
  await c.agent.request(acp.methods.agent.session.delete, { sessionId: sid })
  assert.ok(cap.sessions.some(request => request.phase === 'released' && request.sessionId === sid))
  assert.equal(live.has(sid), false)
})

test('a capability that goes away takes its tools out of active sessions, and comes back with the next registration', { timeout: 20000 }, async t => {
  const h = await startRuntime(t)
  const cap = await h.capability(browser('secret-one'))
  const c = h.client('ui')
  await c.init()
  const sid = await c.newSession()
  await c.prompt(sid, 'echo:hello')
  const updates = () => h.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/resources/update')
  cap.close()
  await until(() => updates().some(entry => !JSON.stringify(entry.message.params?.resource_config).includes('monkeyai_browser')), 'tools removed after the capability left')
  const view = await c.agent.request<{ capabilities: Record<string, unknown> }>(M.configGet.name, {})
  assert.equal(view.capabilities.browser, undefined)
  await h.capability(browser('secret-two'))
  await until(() => JSON.stringify(updates().at(-1)?.message.params?.resource_config).includes('secret-two'), 'tools restored with the new registration')
})

test('capability clients never receive approvals, and the registry is reported in initialize and on change', { timeout: 20000 }, async t => {
  const h = await startRuntime(t)
  const c = h.client('ui', { permission: () => ({ outcome: { outcome: 'selected' as const, optionId: 'allow' } }) })
  await c.init()
  // 能力进程最后连上：按"最近连上的客户端"兜底投递也不能落到它身上
  await h.capability(browser('approval-secret'))
  const info = await c.agent.request<{ agentCapabilities: { _meta: { capabilities: Record<string, { state: string }> } } }>(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  assert.equal(info.agentCapabilities._meta.capabilities.browser.state, 'ready')
  const sid = await c.newSession()
  assert.equal((await c.prompt(sid, 'tool:Bash:listing')).stopReason, 'end_turn')
  assert.equal(c.received.permissions.length, 1, 'the approval reached the interface, not the capability process')
})

test('slide deck sessions preload hidden web research alongside canvas tools', async t => {
  const h = await startRuntime(t)
  await h.capability(browser('slide-browser-secret'))
  const c = h.client('slide-browser')
  await c.init()
  const sid = await c.newSession({ design: { designType: 'slide_deck', designTypeSource: 'user', templateRef: null, designSystemRef: null, mediaModelId: null } })
  const created = h.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.session_id === sid)
  assert.ok((created?.message.params?.preload_tools as string[] | undefined)?.includes('mcp__monkeyai_browser__browser_research'))
  assert.ok(DESIGN_CANVAS_TOOLS.every(name => (created?.message.params?.preload_tools as string[] | undefined)?.includes(`mcp__monkeyai-canvas__${name}`)))
  assert.ok(MEDIA_MCP_TOOLS.every(name => (created?.message.params?.preload_tools as string[] | undefined)?.includes(`mcp__monkeyai-media__${name}`)))
  await h.runtime.restartEngine()
  await c.prompt(sid, 'continue')
  const restored = h.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/create').at(-1)
  assert.ok((restored?.message.params?.preload_tools as string[] | undefined)?.includes('mcp__monkeyai_browser__browser_research'), 'restoring a slide deck still preloads web research')
})
