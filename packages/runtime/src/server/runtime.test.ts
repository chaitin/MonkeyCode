import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { ModelThinking, SessionHistoryPage } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import type { Engine, EngineModelConfig, EngineCreateSessionParams } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'

test('ACP selections and persisted sessions use ids while every engine configuration uses the gateway model', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-acp-models-'))
  const workspace = join(profile, 'workspace')
  mkdirSync(workspace)
  const entries = ['a', 'b'].map((id) => ({
    id,
    model: `wire-${id}`,
    display_name: 'Duplicate',
    ownership_type: 'user',
    user: { id: 'owner', name: 'Owner' },
    protocol: 'openai_responses',
    context_window_tokens: 32000,
    max_output_tokens: 2000,
    supports_vision: false,
    credit_multiplier: 1,
  }))
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ version: 'v1', models: entries, model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' } }),
  )
  const catalog = new ConfigSync({
    api: new AgentApi('https://server.invalid', async () => 'access-token'),
    userId: 'owner',
    deviceName: 'test',
    keys: { get: () => ({ id: 'key', api_key: 'gateway-secret', key_prefix: 'prefix', scopes: [], expires_at: null }), set: async () => {} },
  })
  await catalog.refresh()
  const calls: { model: string | undefined; config: EngineModelConfig | undefined }[] = []
  let sessionCount = 0
  const thinkingCalls: ModelThinking[] = []
  const engine = Object.assign(new EventEmitter(), {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => ({ name: 'test', version: '1', protocolVersion: '1', capabilities: [] }),
    stop: async () => {},
    listExperts: async () => [],
    destroySession: async () => {},
    createSession: async (params: EngineCreateSessionParams) => {
      calls.push({ model: params.model, config: params.modelConfig })
      return { sessionId: params.resume ?? 'session-' + ++sessionCount, model: params.modelConfig?.model ?? '', contextWindow: 32000 }
    },
    setThinking: async (_id: string, thinking: ModelThinking) => {
      thinkingCalls.push(thinking)
      return thinking
    },
    switchModel: async (_session: string, model: string, config: EngineModelConfig) => {
      calls.push({ model, config })
      return { model: config.model, contextWindow: 32000 }
    },
  }) as unknown as Engine
  const local = new LocalConfig(profile, Buffer.alloc(32, 1))
  const runtime = new Runtime({ engine, profileDir: profile, local, configSync: catalog })
  const connection = acp.client({ name: 'test-ui' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(profile, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  await catalog.refresh()
  const status = await connection.agent.request<{ serverUrl: string }>('_monkeyai/runtime/status', {})
  assert.equal(status.serverUrl, 'https://server.invalid/')
  await assert.rejects(
    connection.agent.request(acp.methods.agent.session.new, { cwd: workspace, mcpServers: [], _meta: { model: 'a', thinking: { enabled: true, effort: 'max' } } }),
  )
  await connection.agent.request('_monkeyai/config/models/default', { id: 'b' })
  const created = await connection.agent.request(acp.methods.agent.session.new, {
    cwd: workspace,
    mcpServers: [],
    _meta: { model: 'a', thinking: { enabled: true, effort: 'high' } },
  })
  assert.equal(created._meta?.model, 'a')
  assert.equal(calls[0].config?.model, 'wire-a@a')
  assert.equal(calls[0].config?.base_url, 'https://gateway.invalid/v1')
  assert.equal(calls[0].config?.api_key, 'gateway-secret')
  assert.deepEqual(calls[0].config?.thinking, { enabled: true, effort: 'high' })
  const second = await connection.agent.request(acp.methods.agent.session.new, {
    cwd: workspace,
    mcpServers: [],
    _meta: { model: 'a', thinking: { enabled: true, effort: 'low' } },
  })
  assert.deepEqual(calls.at(-1)?.config?.thinking, { enabled: true, effort: 'low' })
  const switched = await connection.agent.request<{ model: string }>('_monkeyai/session/model/set', { sessionId: created.sessionId, model: 'b', thinking: { enabled: false } })
  assert.equal(switched.model, 'b')
  assert.equal(calls.at(-1)?.config?.model, 'wire-b@b')
  assert.deepEqual(calls.at(-1)?.config?.thinking, { enabled: false })
  await connection.agent.request(acp.methods.agent.session.close, { sessionId: created.sessionId })
  const saved = JSON.parse(readFileSync(join(profile, 'runtime', 'sessions', created.sessionId, 'meta.json'), 'utf8'))
  assert.equal(saved.model, 'b')
  assert.deepEqual(saved.thinking, { enabled: false })
  await connection.agent.request(acp.methods.agent.session.load, { sessionId: created.sessionId, cwd: workspace, mcpServers: [] })
  assert.equal(calls.at(-1)?.config?.model, 'wire-b@b')
  assert.deepEqual(calls.at(-1)?.config?.thinking, { enabled: false })
  await connection.agent.request('_monkeyai/session/thinking/set', { sessionId: created.sessionId, thinking: { enabled: true, effort: 'xhigh' } })
  assert.deepEqual(thinkingCalls.at(-1), { enabled: true, effort: 'xhigh' })
  const current = await connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: created.sessionId })
  assert.deepEqual(current.session.thinking, { enabled: true, effort: 'xhigh' })
  await connection.agent.request('_monkeyai/session/thinking/set', { sessionId: created.sessionId, thinking: null })
  assert.deepEqual(thinkingCalls.at(-1), { enabled: true, effort: 'medium' })
  const independent = await connection.agent.request<SessionHistoryPage>('_monkeyai/session/messages', { sessionId: second.sessionId })
  assert.deepEqual(independent.session.thinking, { enabled: true, effort: 'low' })
  assert.equal(independent.session.model, 'a')
  assert.equal('model_thinking' in local.preferences(), false)

  await assert.rejects(connection.agent.request('_monkeyai/session/model/set', { sessionId: created.sessionId, model: 'Duplicate' }))
  assert.equal(local.lastWorkspace(), workspace)
  const view = await connection.agent.request('_monkeyai/config/get', {})
  assert.equal(JSON.stringify(view).includes('gateway-secret'), false)
  // 额外工作目录只在引擎启动时读取：改动后提示需要重启，没改就不提示
  const changed = await connection.agent.request<{ requiresRestart: boolean }>('_monkeyai/config/workspace/set', { additional_directories: [workspace] })
  assert.equal(changed.requiresRestart, true)
  const same = await connection.agent.request<{ requiresRestart: boolean }>('_monkeyai/config/workspace/set', { additional_directories: [workspace] })
  assert.equal(same.requiresRestart, false)
})

test('no server model or invocation key prevents the engine from starting with a local fallback', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-no-model-'))
  const workspace = join(profile, 'workspace')
  mkdirSync(workspace)
  let starts = 0
  const engine = Object.assign(new EventEmitter(), {
    info: null,
    start: async () => {
      starts++
    },
    stop: async () => {},
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: profile, local: new LocalConfig(profile, Buffer.alloc(32, 1)) })
  const connection = acp.client({ name: 'test-ui' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(profile, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  await assert.rejects(connection.agent.request(acp.methods.agent.session.new, { cwd: workspace, mcpServers: [] }))
  assert.equal(starts, 0)
})
