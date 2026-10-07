import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { type CapabilityManifest, type CapabilitySessionRequest } from '@monkeyai/protocol'
import { BROWSER_TOOL_NAMES } from '@monkeyai/protocol/browser'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { MODEL_ID, startRuntime, until } from '../test-helpers/runtime-harness.ts'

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

// 一项"设计式"能力：只装进点名它的会话，新会话建好前先准备自己的文件，带一个专家包。
function drawing(expertDir: string, onCreate?: (request: CapabilitySessionRequest) => unknown): { manifest: CapabilityManifest; handlers: { session(request: CapabilitySessionRequest): unknown } } {
  return {
    manifest: {
      schema_version: 1, kind: 'capability', id: 'drawing', version: '1', lifecycle: true,
      provides: { mcp: [{ name: 'pencil', url: 'http://127.0.0.1:12346/mcp/pencil', headers: { Authorization: 'Bearer pencil-secret' }, agent: true, tools: ['draw', 'erase'] }], experts: [{ id: 'drawing', path: expertDir }] },
      session: { profiles: { default: {
        expert: 'drawing',
        rules: [{ id: 'task', path: '${cwd}/${capability.taskDir}/TASK.md' }],
        preload_tools: ['mcp__pencil__draw'],
        variants: [{ when: { kind: 'deck' }, preload_tools: ['mcp__monkeyai_browser__browser_research'] }],
      } } },
    },
    handlers: { session: request => request.phase === 'creating' ? onCreate?.(request) : {} },
  }
}

function expertBundle(root: string): string {
  const dir = join(root, 'drawing-expert')
  const write = (path: string, text: string) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text) }
  write('bundle.json', JSON.stringify({ schema_version: 1, kind: 'expert', id: 'drawing', version: '1.0.0', entry: 'expert.json', requires: { host_tools: ['draw'], agent_mcp_servers: ['pencil'] } }))
  write('expert.json', JSON.stringify({ schema_version: 1, id: 'drawing', name: 'Drawing', prompt_file: 'prompt.md' }))
  write('prompt.md', 'Draw.')
  return dir
}

test('a named capability prepares the new session before the engine creates it, and its payload, expert and preloads follow', async t => {
  const h = await startRuntime(t)
  await h.capability(browser('drawing-browser-secret'))
  const creating: CapabilitySessionRequest[] = []
  const design = drawing(expertBundle(h.root), request => {
    creating.push(structuredClone(request))
    mkdirSync(join(request.cwd, '.drawing', request.sessionId), { recursive: true })
    writeFileSync(join(request.cwd, '.drawing', request.sessionId, 'TASK.md'), 'TASK')
    return { payload: { taskDir: `.drawing/${request.sessionId}` } }
  })
  await h.capability(design.manifest, design.handlers)
  const c = h.client('drawing-client')
  await c.init()
  const sid = await c.newSession({ profile: 'someone-else', capabilities: { drawing: { kind: 'deck' } } })
  assert.equal(creating.length, 1)
  assert.equal(creating[0].sessionId, sid, 'the capability already knows the session id it will get')
  assert.equal(creating[0].cwd, h.workspace)
  assert.deepEqual(creating[0].payload, { kind: 'deck' })
  const log = h.engineLog()
  const createdAt = log.findIndex(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.session_id === sid)
  assert.ok(createdAt >= 0)
  const params = log[createdAt].message.params as { expert_id?: string; preload_tools?: string[]; resource_config: { rules: { id: string; path: string }[] } }
  assert.equal(params.expert_id, 'drawing', 'the capability expert wins over the requested one')
  assert.ok(params.resource_config.rules.some(rule => rule.id === 'capability/drawing/task' && rule.path === join(h.workspace, '.drawing', sid, 'TASK.md')), 'the rule path uses the payload the capability added')
  assert.ok(params.preload_tools?.includes('mcp__pencil__draw'))
  assert.ok(params.preload_tools?.includes('mcp__monkeyai_browser__browser_research'), 'a variant can preload a tool of another online capability')
  const list = await c.agent.request<acp.ListSessionsResponse>(acp.methods.agent.session.list, {})
  const listed = list.sessions.find(session => session.sessionId === sid)
  assert.deepEqual((listed?._meta as { capabilities?: unknown } | undefined)?.capabilities, { drawing: { kind: 'deck', taskDir: `.drawing/${sid}` } })
  const context = await c.agent.request<{ cwd: string; capabilities?: unknown }>(M.sessionWorkspace.name, { sessionId: sid })
  assert.deepEqual(context.capabilities, { drawing: { kind: 'deck', taskDir: `.drawing/${sid}` } })
  // 引擎重启后照常恢复：负载与专家都还在
  await h.runtime.restartEngine()
  await c.prompt(sid, 'continue')
  const restored = h.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/create').at(-1)
  assert.equal(restored?.message.params?.expert_id, 'drawing')
  assert.ok((restored?.message.params?.preload_tools as string[] | undefined)?.includes('mcp__monkeyai_browser__browser_research'))
})

test('a session naming an offline capability, or one that refuses to prepare, is not created', async t => {
  const h = await startRuntime(t)
  const c = h.client('drawing-client')
  await c.init()
  await assert.rejects(c.newSession({ capabilities: { drawing: {} } }), (error: { data?: { reason?: string; capability?: string } }) => error.data?.reason === 'capability_unavailable' && error.data.capability === 'drawing')
  const design = drawing(expertBundle(h.root), () => { throw new acp.RequestError(-32602, 'Invalid params', { reason: 'template_changed' }) })
  await h.capability(design.manifest, design.handlers)
  const workspaces = () => existsSync(join(h.root, 'workspaces')) ? readdirSync(join(h.root, 'workspaces')).length : 0
  const before = workspaces()
  await assert.rejects(c.agent.request(acp.methods.agent.session.new, { cwd: '', mcpServers: [], _meta: { model: MODEL_ID, capabilities: { drawing: {} } } }), (error: { data?: { reason?: string } }) => error.data?.reason === 'template_changed')
  assert.equal(workspaces(), before, 'the default workspace made for it is removed again')
  const list = await c.agent.request<acp.ListSessionsResponse>(acp.methods.agent.session.list, {})
  assert.equal(list.sessions.length, 0)
})

test('a capability expert outlives the capability process; deletion and a failed creation still release the session', { timeout: 20000 }, async t => {
  const h = await startRuntime(t)
  const expertDir = expertBundle(h.root)
  const phases: { sessionId: string; phase: string }[] = []
  let refuseRelease = false
  const design = drawing(expertDir, request => {
    mkdirSync(join(request.cwd, '.drawing', request.sessionId), { recursive: true })
    writeFileSync(join(request.cwd, '.drawing', request.sessionId, 'TASK.md'), 'TASK')
    return { payload: { taskDir: `.drawing/${request.sessionId}` } }
  })
  const handlers = { session: (request: CapabilitySessionRequest) => {
    phases.push({ sessionId: request.sessionId, phase: request.phase })
    if (request.phase === 'released' && refuseRelease) throw new Error('provider busy')
    return design.handlers.session(request)
  } }
  const first = await h.capability(design.manifest, handlers)
  const c = h.client('drawing-client')
  await c.init()
  const experts = async () => ((await c.agent.request<{ experts: { id: string }[] }>(M.configGet.name, {})).experts.map(expert => expert.id))
  assert.ok((await experts()).includes('drawing'))

  // 能力进程崩溃（连接断开）：专家包仍在，已有会话重启引擎后照常对话，只是没有它的工具；新会话建不了
  const sid = await c.newSession({ capabilities: { drawing: {} } })
  first.close()
  await until(() => !(h.runtime as unknown as { capabilityRegistry: { get(id: string): unknown } }).capabilityRegistry.get('drawing'), 'capability dropped')
  assert.ok((await experts()).includes('drawing'), 'the expert stays published while the capability is offline')
  await h.runtime.restartEngine()
  await c.prompt(sid, 'still here')
  const restored = h.engineLog().filter(entry => entry.direction === 'in' && entry.message.method === 'session/create').at(-1)!.message.params as { expert_id?: string; resource_config: { mcp_config: { servers: { name: string }[] } } }
  assert.equal(restored.expert_id, 'drawing')
  assert.ok(!restored.resource_config.mcp_config.servers.some(server => server.name === 'pencil'), 'the offline capability contributes no servers')
  await assert.rejects(c.newSession({ capabilities: { drawing: {} } }), (error: { data?: { reason?: string } }) => error.data?.reason === 'capability_unavailable')

  // 能力回来：删除会话时它对 released 不应答，本机记录照样删掉
  const second = await h.capability(design.manifest, handlers)
  refuseRelease = true
  await c.agent.request(acp.methods.agent.session.delete, { sessionId: sid })
  assert.ok(phases.some(entry => entry.sessionId === sid && entry.phase === 'released'))
  const list = await c.agent.request<acp.ListSessionsResponse>(acp.methods.agent.session.list, {})
  assert.equal(list.sessions.length, 0)
  refuseRelease = false

  // creating 成功后别的点名能力拒绝：已经准备过的能力收到 released，默认工作区连它写的文件一起删
  const refusing: CapabilityManifest = { schema_version: 1, kind: 'capability', id: 'refusing', version: '1', lifecycle: true, provides: {} }
  await h.capability(refusing, { session: request => { if (request.phase === 'creating') throw new acp.RequestError(-32602, 'Invalid params', { reason: 'refused' }); return {} } })
  const workspaces = () => existsSync(join(h.root, 'workspaces')) ? readdirSync(join(h.root, 'workspaces')).length : 0
  const before = workspaces()
  await assert.rejects(c.agent.request(acp.methods.agent.session.new, { cwd: '', mcpServers: [], _meta: { model: MODEL_ID, capabilities: { drawing: {}, refusing: {} } } }), (error: { data?: { reason?: string } }) => error.data?.reason === 'refused')
  const prepared = phases.filter(entry => entry.sessionId !== sid && entry.phase === 'creating').at(-1)!.sessionId
  assert.ok(phases.some(entry => entry.sessionId === prepared && entry.phase === 'released'), 'the capability that prepared the session is told to let it go')
  assert.equal(workspaces(), before, 'the workspace is removed even though the capability wrote into it')

  // 点名了清单里没有的 profile：拒绝，不会装上全部服务
  await assert.rejects(c.newSession({ capabilities: { drawing: { profile: 'layer_agent' } } }), (error: { data?: { reason?: string; profile?: string } }) => error.data?.reason === 'unknown_capability_profile' && error.data.profile === 'layer_agent')
  // 能力自己注销：专家包跟着撤下
  await second.connection.agent.request(M.capabilitiesUnregister.name, { id: 'drawing' })
  assert.ok(!(await experts()).includes('drawing'))
})

test('only capability processes get the image model and its gateway key', async t => {
  const h = await startRuntime(t, { imageModel: true })
  const page = h.client('page')
  await page.init()
  await assert.rejects(page.agent.request(M.gatewayImageModel.name, {}), (error: { data?: { reason?: string } }) => error.data?.reason === 'capability_only')
  const cap = await h.capability(browser('image-browser-secret'))
  const model = await cap.connection.agent.request<{ id: string; baseUrl: string; apiKey: string; model: string } | null>(M.gatewayImageModel.name, {})
  assert.equal(model?.id, 'image-model')
  assert.equal(model?.apiKey, 'gateway-secret')
  assert.equal(model?.model, 'image-router@image-model')
})
