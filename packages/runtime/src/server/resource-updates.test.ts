import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { SessionResourceState } from '@monkeyai/protocol'
import type { Engine, EngineCreateSessionParams, EngineResourceConfig } from '../engines/types.ts'
import { Runtime } from '../runtime.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'
import { SessionStore } from '../store/sessions.ts'
import { installSkill } from '../test-helpers/skills.ts'

const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }

test('explicit skills wait for preparation and cancelling never sends a delayed prompt', { timeout: 10000 }, async t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-skill-preparation-'))
  const installed = installSkill(profile, '---\nname: slow\ndescription: Slow preparation fixture\n---\nSkill instructions.')
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: 'v1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [{
    id: 'model', model: 'wire-model', display_name: 'Model', ownership_type: 'system', user: { id: '', name: 'Owner' }, protocol: 'openai_responses', context_window_tokens: 32000, max_output_tokens: 2000, supports_vision: false, credit_multiplier: 1,
  }] }))
  const catalog = new ConfigSync({ api: new AgentApi('https://server.invalid', async () => 'access-token'), userId: 'owner', deviceName: 'fixture', keys: { get: () => ({ id: 'key', api_key: 'test-key', key_prefix: 'key', scopes: [], expires_at: null }), set: async () => {} } })
  await catalog.refresh()
  const local = new LocalConfig(profile, Buffer.alloc(32))
  local.setResourcePreferences({ ...local.resourcePreferences(), enabled: { 'skill/local/slow': true } })
  let ready = false, inspecting = deferred(), sent = deferred()
  const messages: string[] = []
  const snapshot = { revision: 1, state_version: 1, items: [] }
  const info = { name: 'fixture', version: 'latest', protocolVersion: '1', capabilities: ['sessionResources'] }
  const engine = Object.assign(new EventEmitter(), {
    info, start: async () => info, stop: async () => {}, destroySession: async () => {},
    createSession: async (p: EngineCreateSessionParams) => ({ sessionId: 'skill-session', model: p.model, resources: snapshot }),
    listResources: async () => ({ ...snapshot, items: [{ id: installed.id, kind: 'skill', name: 'slow', version: installed.version, enabled: true, available: ready, status: ready ? 'ready' : 'preparing' }] }),
    listSkills: async () => { inspecting.resolve(); return ready ? [{ name: 'slow', description: 'Slow preparation fixture' }] : [] },
    sendMessage: async (_id: string, text: string) => { messages.push(text); sent.resolve() },
  }) as unknown as Engine
  const runtime = new Runtime({ profileDir: profile, engine, local, configSync: catalog })
  const connection = acp.client({ name: 'fixture' }).connect(runtime.app)
  t.after(async () => { connection.close(); await runtime.shutdown(); catalog.stop(); rmSync(profile, { recursive: true, force: true }) })
  const session = await connection.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [], _meta: { model: 'model' } })
  const prompt = (text: string) => connection.agent.request(acp.methods.agent.session.prompt, { sessionId: session.sessionId, prompt: [{ type: 'text', text }] })
  const first = prompt('/slow first task')
  await inspecting.promise
  assert.deepEqual(messages, [], 'a known skill is not sent as plain text while preparing')
  ready = true
  await sent.promise
  assert.deepEqual(messages, ['/slow first task'])
  ;(engine as unknown as EventEmitter).emit('turnStopped', { sessionId: session.sessionId, stopReason: 'complete' })
  await first
  ready = false
  inspecting = deferred()
  sent = deferred()
  const cancelled = prompt('/slow cancelled task')
  await inspecting.promise
  await connection.agent.notify(acp.methods.agent.session.cancel, { sessionId: session.sessionId })
  await cancelled
  ready = true
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.deepEqual(messages, ['/slow first task'], 'cancellation prevents a late send after the skill becomes ready')
})

test('a rejected resource update never pins the session to the configuration that failed', { timeout: 10000 }, async t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-resource-retry-'))
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: 'v1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [{
    id: 'model', model: 'wire-model', display_name: 'Model', ownership_type: 'system', user: { id: '', name: 'Owner' }, protocol: 'openai_responses', context_window_tokens: 32000, max_output_tokens: 2000, supports_vision: false, credit_multiplier: 1,
  }] }))
  const catalog = new ConfigSync({ api: new AgentApi('https://server.invalid', async () => 'access-token'), userId: 'owner', deviceName: 'fixture', keys: { get: () => ({ id: 'key', api_key: 'gateway-secret', key_prefix: 'key', scopes: [], expires_at: null }), set: async () => {} } })
  await catalog.refresh()
  const local = new LocalConfig(profile, Buffer.alloc(32))
  local.setMcp([{ name: 'workspace', transport: 'streamable-http', url: 'https://mcp.invalid' }])
  const updates: EngineResourceConfig[] = []
  const configured = new Map<string, EngineResourceConfig>()
  let failing = false, stateVersion = 0
  const info = { name: 'fixture', version: 'latest', protocolVersion: '1', capabilities: ['sessionResources'] }
  const engine = Object.assign(new EventEmitter(), {
    info, start: async () => info, stop: async () => {}, destroySession: async () => {},
    createSession: async (p: EngineCreateSessionParams) => {
      configured.set('retry-session', p.resourceConfig)
      return { sessionId: 'retry-session', model: p.model, resources: { revision: p.resourceConfig.revision, state_version: ++stateVersion, items: [] } }
    },
    // 拒绝的更新不改变引擎里的生效版本，也不发 resourcesChanged：运行时只能靠补查发现它没生效
    updateResources: async (id: string, config: EngineResourceConfig) => {
      updates.push(structuredClone(config))
      if (failing) throw new Error('engine rejected the update')
      configured.set(id, config)
    },
    listResources: async (id: string) => ({ revision: configured.get(id)!.revision, state_version: ++stateVersion, items: [] }),
  }) as unknown as Engine
  const runtime = new Runtime({ profileDir: profile, engine, local, configSync: catalog })
  const connection = acp.client({ name: 'fixture' }).connect(runtime.app)
  t.after(async () => { connection.close(); await runtime.shutdown(); catalog.stop(); rmSync(profile, { recursive: true, force: true }) })
  const session = await connection.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [], _meta: { model: 'model' } })
  const set = (enabled: boolean) => connection.agent.request<SessionResourceState>('_monkeyai/session/resources/set', { sessionId: session.sessionId, change: { kind: 'resource', id: 'mcp/workspace', enabled } })
  failing = true
  const failed = await set(false)
  assert.ok(failed.error, 'the rejection reaches the client instead of looking applied')
  assert.equal(updates.at(-1)!.mcp_config.servers[0].enabled, false)
  // 出错往往正是某个资源引起的，用户关掉它的那一步必须真的发出去，否则自救路径也被锁住
  const again = await set(true)
  assert.ok(again.error)
  assert.equal(updates.length, 2)
  assert.equal(updates.at(-1)!.mcp_config.servers[0].enabled, true, 'a retry must carry the current selection, not the configuration that failed')
  assert.ok(updates.at(-1)!.revision > updates.at(-2)!.revision, 'attempts with different contents never share a revision')
  failing = false
  const recovered = await set(false)
  assert.equal(recovered.error, null)
  assert.equal(configured.get(session.sessionId)!.mcp_config.servers[0].enabled, false)
  assert.equal(JSON.parse(readFileSync(join(profile, 'runtime', 'sessions', session.sessionId, 'meta.json'), 'utf8')).resourceRevision, updates.at(-1)!.revision)
})

test('runtime serializes busy resource updates, reconciles lost acknowledgements, and persists no credentials', { timeout: 10000 }, async t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-resource-updates-'))
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: 'v1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [{
    id: 'model', model: 'wire-model', display_name: 'Model', ownership_type: 'system', user: { id: '', name: 'Owner' }, protocol: 'openai_responses', context_window_tokens: 32000, max_output_tokens: 2000, supports_vision: false, credit_multiplier: 1,
  }] }))
  const catalog = new ConfigSync({ api: new AgentApi('https://server.invalid', async () => 'access-token'), userId: 'owner', deviceName: 'fixture', keys: { get: () => ({ id: 'key', api_key: 'gateway-secret', key_prefix: 'key', scopes: [], expires_at: null }), set: async () => {} } })
  await catalog.refresh()
  const local = new LocalConfig(profile, Buffer.alloc(32))
  local.setMcp([{ name: 'workspace', transport: 'streamable-http', url: 'https://mcp.invalid', headers: { Authorization: 'Bearer resource-secret' } }])
  const configured = new Map<string, EngineResourceConfig>(), updates: EngineResourceConfig[] = []
  const started = deferred(), firstUpdate = deferred(), releaseUpdate = deferred()
  let count = 0, cancels = 0, lost = false
  let resumeWait: Promise<void> | undefined, resumed: (() => void) | undefined, resumeCount = 0
  const info = { name: 'fixture', version: 'latest', protocolVersion: '1', capabilities: ['sessionResources'] }
  const engine = Object.assign(new EventEmitter(), {
    info, start: async () => info, stop: async () => {},
    createSession: async (p: EngineCreateSessionParams) => {
      if (p.resume) { resumeCount++; resumed?.(); await resumeWait }
      const id = p.resume ?? 'session-' + ++count
      configured.set(id, p.resourceConfig)
      return { sessionId: id, model: p.model, resources: { revision: p.resourceConfig.revision, state_version: p.resourceConfig.revision, items: [] } }
    },
    sendMessage: async () => { started.resolve() },
    cancel: async () => { cancels++; return { stopped: true } },
    destroySession: async (id: string) => { configured.delete(id) },
    switchModel: async () => ({ model: 'model' }),
    updateResources: async (id: string, config: EngineResourceConfig) => {
      updates.push(structuredClone(config))
      if (updates.length === 1) { firstUpdate.resolve(); await releaseUpdate.promise }
      configured.set(id, config)
      ;(engine as unknown as EventEmitter).emit('resourcesChanged', id, { revision: config.revision, state_version: config.revision + 1, items: [] })
      if (lost) { lost = false; throw new Error('Response lost after acceptance') }
    },
    listResources: async (id: string) => ({ revision: configured.get(id)!.revision, state_version: configured.get(id)!.revision + 1, items: [] }),
  }) as unknown as Engine
  const runtime = new Runtime({ profileDir: profile, engine, local, configSync: catalog })
  const states: SessionResourceState[] = []
  const connection = acp.client({ name: 'fixture' }).onNotification('_monkeyai/session/resources/changed', p => p as SessionResourceState, ({ params }) => { states.push(params) }).connect(runtime.app)
  t.after(async () => { releaseUpdate.resolve(); connection.close(); await runtime.shutdown(); rmSync(profile, { recursive: true, force: true }) })
  const session = await connection.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [], _meta: { model: 'model' } })
  const other = await connection.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [], _meta: { model: 'model' } })
  const turn = connection.agent.request(acp.methods.agent.session.prompt, { sessionId: session.sessionId, prompt: [{ type: 'text', text: 'Keep working' }] })
  await started.promise
  const defaults = (enabled: boolean) => connection.agent.request('_monkeyai/resources/preferences/set', { connector_bindings: {}, enabled: { 'mcp/workspace': enabled }, tool_states: {}, builtin_tools: {} })
  await defaults(false)
  assert.equal(updates.length, 0, 'changing defaults does not update existing sessions')
  assert.equal(configured.get(session.sessionId)!.mcp_config.servers[0].enabled, true)
  const future = await connection.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [], _meta: { model: 'model' } })
  assert.equal(configured.get(future.sessionId)!.mcp_config.servers[0].enabled, false, 'new sessions copy current defaults')
  const customized = await connection.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [], _meta: { model: 'model', resourceChanges: [
    { kind: 'resource', id: 'mcp/workspace', enabled: true },
    { kind: 'mcp_tool', server: 'workspace', name: 'write', enabled: false },
    { kind: 'builtin_tool', name: 'Bash', enabled: false },
  ] } })
  const initial = configured.get(customized.sessionId)!
  assert.equal(initial.mcp_config.servers[0].enabled, true, 'draft choices apply before the first engine turn')
  assert.equal(initial.mcp_config.servers[0].tool_states?.write, false)
  assert.deepEqual(initial.builtin_tools.blacklist, ['Bash'])
  assert.equal(local.resourcePreferences().enabled['mcp/workspace'], false, 'draft choices leave defaults alone')
  assert.equal(configured.get(other.sessionId)!.mcp_config.servers[0].tool_states?.write, undefined)
  const save = (enabled: boolean) => connection.agent.request('_monkeyai/session/resources/set', { sessionId: session.sessionId, change: { kind: 'resource', id: 'mcp/workspace', enabled } })
  const first = save(false)
  await firstUpdate.promise
  const second = save(true)
  await new Promise(resolve => setImmediate(resolve))
  releaseUpdate.resolve()
  await Promise.all([first, second])
  assert.deepEqual(updates.map(c => c.revision), [2, 3])
  assert.deepEqual(updates.map(c => c.mcp_config.servers[0].enabled), [false, true])
  assert.equal(cancels, 0)
  assert.equal(configured.get(other.sessionId)!.mcp_config.servers[0].enabled, true)
  assert.equal(configured.get(future.sessionId)!.mcp_config.servers[0].enabled, false)
  assert.equal(local.resourcePreferences().enabled['mcp/workspace'], false, 'session edits leave defaults unchanged')
  lost = true
  await save(false)
  const state = await connection.agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId: session.sessionId })
  assert.equal(state.error, null)
  assert.equal(state.snapshot?.revision, 4)
  assert.ok(states.some(s => s.updating))
  assert.ok(!JSON.stringify(states).includes('resource-secret'))
  const meta = readFileSync(join(profile, 'runtime', 'sessions', session.sessionId, 'meta.json'), 'utf8')
  const events = readFileSync(join(profile, 'runtime', 'sessions', session.sessionId, 'events.jsonl'), 'utf8')
  assert.equal(JSON.parse(meta).resourceRevision, 4)
  assert.equal(JSON.parse(meta).resourcePreferences.enabled['mcp/workspace'], false)
  assert.ok(!meta.includes('resource-secret') && !events.includes('resource-secret'))
  assert.ok(!events.includes('session/resources/update'))
  ;(engine as unknown as EventEmitter).emit('turnStopped', { sessionId: session.sessionId, stopReason: 'complete' })
  await turn
  await defaults(true)
  assert.equal(configured.get(future.sessionId)!.mcp_config.servers[0].enabled, false, 'later defaults never replace saved session choices')
  await connection.agent.request(acp.methods.agent.session.close, { sessionId: session.sessionId })
  await connection.agent.request(acp.methods.agent.session.load, { sessionId: session.sessionId, cwd: profile, mcpServers: [] })
  assert.equal(configured.get(session.sessionId)?.revision, 5)
  assert.equal(configured.get(session.sessionId)?.mcp_config.servers[0].enabled, false)
  const resumedState = await connection.agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId: session.sessionId })
  assert.ok(resumedState.instance > state.instance, 'reopening the same session resets the client state-version domain')
  await connection.agent.request(acp.methods.agent.session.close, { sessionId: session.sessionId })
  const gate = deferred(), resuming = deferred(), beforeResumes = resumeCount
  resumeWait = gate.promise
  resumed = resuming.resolve
  const open = () => connection.agent.request(acp.methods.agent.session.load, { sessionId: session.sessionId, cwd: profile, mcpServers: [] })
  const opening = [open(), open()]
  await resuming.promise
  await new Promise(resolve => setImmediate(resolve))
  gate.resolve()
  await Promise.all(opening)
  assert.equal(resumeCount, beforeResumes + 1, 'simultaneous viewers share one engine activation')
  await connection.agent.request(acp.methods.agent.session.close, { sessionId: session.sessionId })
  const cancelledGate = deferred(), cancelling = deferred()
  resumeWait = cancelledGate.promise
  resumed = cancelling.resolve
  const cancelledOpen = open()
  const rejected = assert.rejects(cancelledOpen, { code: -32603 })
  await cancelling.promise
  await connection.agent.request(acp.methods.agent.session.close, { sessionId: session.sessionId })
  cancelledGate.resolve()
  await rejected
  assert.equal(configured.has(session.sessionId), false, 'closing during activation cleans up its late engine session')
  const activeCount = configured.size
  t.mock.method(SessionStore.prototype, 'create', () => { throw new Error('Storage unavailable') })
  await assert.rejects(connection.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [], _meta: { model: 'model' } }), { code: -32603 })
  assert.equal(configured.size, activeCount, 'failed client persistence releases the newly activated engine session')
})
