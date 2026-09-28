import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { ModelThinking, SessionHistoryPage } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import type { Engine, EngineCreateSessionParams } from '../engines/types.ts'
import { setExperts } from '../engines/ohmyagent/config.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-recent-model-'))
  const local = new LocalConfig(root, Buffer.alloc(32, 1))
  let models = ['a', 'b'].map(id => ({ id, model: `wire-${id}`, display_name: id, protocol: 'openai_responses', ownership_type: 'system', user: { id: '', name: 'System' }, context_window_tokens: 32000, max_output_tokens: 2000, supports_vision: false, credit_multiplier: 1 }))
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: JSON.stringify(models), models, model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' } }))
  const catalog = new ConfigSync({ api: new AgentApi('https://server.invalid', async () => 'access'), userId: 'owner', deviceName: 'test', keys: { get: () => ({ id: 'key', api_key: 'test-key', key_prefix: 'test', scopes: [], expires_at: null }), set: async () => {} } })
  await catalog.refresh()
  setExperts(root, [{ id: 'reviewer', name: 'Reviewer', description: '', prompt: 'Review the task', default_model: 'b', builtin_tools: {}, skill_ids: [], rule_ids: [], connectors: [] }])
  const events = new EventEmitter()
  let sequence = 0
  const engine = Object.assign(events, {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => ({ name: 'test', version: '1', protocolVersion: '1', capabilities: [] }),
    stop: async () => {},
    listExperts: async () => [],
    destroySession: async () => {},
    createSession: async (params: EngineCreateSessionParams) => ({ sessionId: params.resume ?? `session-${++sequence}`, model: params.modelConfig?.model ?? '', expertId: params.expertId }),
    switchModel: async (_id: string, model: string) => ({ model }),
    sendMessage: async (sessionId: string) => { queueMicrotask(() => events.emit('turnStopped', { sessionId, stopReason: 'complete' })) },
    steer: async () => {},
  }) as unknown as Engine
  const logs: string[] = []
  const runtime = new Runtime({ engine, profileDir: root, local, configSync: catalog, log: line => logs.push(line) })
  const notices: string[] = []
  const client = (name: string) => acp.client({ name })
    .onNotification('_monkeyai/config/changed', value => value, () => { notices.push(name) })
    .connect(runtime.app)
  const connection = client('main')
  const other = client('other')
  t.after(async () => { connection.close(); other.close(); await runtime.shutdown(); rmSync(root, { recursive: true, force: true }) })
  const agent = connection.agent
  await agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  await tick()
  notices.length = 0
  const create = (meta: Record<string, unknown> = {}) => agent.request(acp.methods.agent.session.new, { cwd: root, mcpServers: [], _meta: meta })
  const config = () => agent.request<{ models: { default_model_id: string; thinking: Record<string, ModelThinking> } }>('_monkeyai/config/get', {})
  const prompt = (sessionId: string) => agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'Continue' }] })
  return { root, local, catalog, engine, events, agent, create, config, prompt, notices, logs, removeModel: async (id: string) => { models = models.filter(model => model.id !== id); await catalog.refresh() } }
}

test('successful model choices become the next session default and notify every window', async t => {
  const f = await fixture(t)
  f.local.rememberThinking('b', { enabled: true, effort: 'high' })
  const first = await f.create({ model: 'b' })
  await tick()
  assert.equal(f.local.defaultModel(), 'b')
  assert.equal((await f.config()).models.default_model_id, 'b')
  assert.deepEqual(f.notices.sort(), ['main', 'other'])
  assert.equal(new LocalConfig(f.root, Buffer.alloc(32, 1)).defaultModel(), 'b', 'the choice survives a runtime restart')
  assert.equal(new LocalConfig(join(f.root, 'other-profile'), Buffer.alloc(32, 1)).defaultModel(), null, 'profiles do not share preferences')
  const next = await f.create()
  assert.equal(next._meta?.model, 'b')
  assert.deepEqual(next._meta?.thinking, { enabled: true, effort: 'high' })
  await tick()
  assert.equal(f.notices.length, 2, 'reusing the same model does not refresh every window again')
  await f.agent.request('_monkeyai/session/model/set', { sessionId: first.sessionId, model: 'a' })
  assert.equal(f.local.defaultModel(), 'a')
  assert.equal((await f.create())._meta?.model, 'a')
  const previous = await f.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: next.sessionId })
  assert.equal(previous.session.model, 'b', 'existing conversations keep their own models')
})

test('viewing and sending messages in an older session preserve the default', async t => {
  const f = await fixture(t)
  const first = await f.create({ model: 'a' })
  await f.create({ model: 'b' })
  await f.agent.request(acp.methods.agent.session.close, { sessionId: first.sessionId })
  await f.agent.request(acp.methods.agent.session.load, { sessionId: first.sessionId, cwd: f.root, mcpServers: [] })
  assert.equal(f.local.defaultModel(), 'b')
  await f.prompt(first.sessionId)
  assert.equal(f.local.defaultModel(), 'b')
  assert.equal((await f.create())._meta?.model, 'b')
})

test('queueing and sending a steer preserve the default', async t => {
  const f = await fixture(t)
  const first = await f.create({ model: 'a' })
  await f.create({ model: 'b' })
  f.events.emit('turnStarted', { sessionId: first.sessionId })
  await f.agent.request('_monkeyai/session/queue', { sessionId: first.sessionId, action: 'add', id: 'later', text: 'Follow up', sendIfIdle: true })
  assert.equal(f.local.defaultModel(), 'b')
  await f.agent.request('_monkeyai/session/queue', { sessionId: first.sessionId, action: 'sendNow', id: 'later' })
  assert.equal(f.local.defaultModel(), 'b')
  f.events.emit('turnStopped', { sessionId: first.sessionId, stopReason: 'complete' })
})

test('failed creation, switching and submission do not overwrite the last successful model', async t => {
  const f = await fixture(t)
  const first = await f.create({ model: 'a' })
  const second = await f.create({ model: 'b' })
  t.mock.method(f.engine, 'createSession', async () => { throw new Error('create rejected') })
  await assert.rejects(f.create({ model: 'a' }))
  assert.equal(f.local.defaultModel(), 'b')
  t.mock.method(f.engine, 'switchModel', async () => { throw new Error('switch rejected') })
  await assert.rejects(f.agent.request('_monkeyai/session/model/set', { sessionId: second.sessionId, model: 'a' }))
  assert.equal(f.local.defaultModel(), 'b')
  t.mock.method(f.engine, 'sendMessage', async () => { throw new Error('submission rejected') })
  await assert.rejects(f.prompt(first.sessionId))
  assert.equal(f.local.defaultModel(), 'b')
})

test('expert defaults remain explicit overrides and unavailable recent models fall back to the catalog', async t => {
  const f = await fixture(t)
  await f.create({ model: 'a' })
  assert.equal((await f.create({ profile: 'reviewer' }))._meta?.model, 'b')
  assert.equal((await f.create({ profile: 'reviewer', model: 'a' }))._meta?.model, 'a')
  await f.create({ model: 'b' })
  await f.removeModel('b')
  assert.equal((await f.config()).models.default_model_id, 'a')
  assert.equal((await f.create())._meta?.model, 'a')
})

test('saving a model definition does not count as using it', async t => {
  const f = await fixture(t)
  t.mock.method(f.catalog, 'saveModel', async () => ({ id: 'b' }))
  await f.agent.request('_monkeyai/config/models/save', { input: {} })
  assert.equal(f.local.defaultModel(), null)
  assert.equal((await f.create())._meta?.model, 'a')
})

test('batch-creating model definitions does not count as using them', async t => {
  const f = await fixture(t)
  t.mock.method(f.catalog, 'createModels', async () => [{ index: 0, id: 'b' }])
  const response = await f.agent.request<{ results: unknown[]; config: { models: { default_model_id: string } } }>('_monkeyai/config/models/create-many', { inputs: [{}] })
  assert.deepEqual(response.results, [{ index: 0, id: 'b' }])
  assert.equal(response.config.models.default_model_id, 'a')
  assert.equal(f.local.defaultModel(), null)
})

test('a preference write failure does not fail successful creation or model switching', async t => {
  const f = await fixture(t)
  const first = await f.create({ model: 'a' })
  t.mock.method(f.local, 'setDefaultModel', () => { throw new Error('read-only preferences') })
  const created = await f.create({ model: 'b' })
  assert.equal(created._meta?.model, 'b')
  const switched = await f.agent.request<{ model: string }>('_monkeyai/session/model/set', { sessionId: first.sessionId, model: 'b' })
  assert.equal(switched.model, 'b')
  assert.equal(f.local.defaultModel(), 'a')
  assert.ok(f.logs.some(line => line.includes('remember model: Error: read-only preferences')))
})
