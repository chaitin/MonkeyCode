import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { CAPABILITY_SESSION_HEADER, type CapabilityManifest } from '@monkeyai/protocol'
import { MODEL_ID, startRuntime, until } from '../test-helpers/runtime-harness.ts'

// 一次性会话（_meta.runOnce）：只装点名的能力，不带账号资源，不写记录、不进列表，增量只给创建它的连接，跑完一轮即删除。

const layers: CapabilityManifest = {
  schema_version: 1, kind: 'capability', id: 'design', version: '1',
  provides: { mcp: [{ name: 'monkeyai-media', url: 'http://127.0.0.1:9/mcp', agent: true, tools: ['media_extract_layers', 'media_generate_image'] }] },
  session: { profiles: { 'layer-agent': { builtin_tools: { whitelist: ['Read'] }, mcp: { 'monkeyai-media': { whitelist: ['media_extract_layers'] } }, preload_tools: ['mcp__monkeyai-media__media_extract_layers'] } } },
}
const browser: CapabilityManifest = {
  schema_version: 1, kind: 'capability', id: 'browser', version: '1',
  provides: { mcp: [{ name: 'monkeyai_browser', url: 'http://127.0.0.1:9/browser', agent: true, tools: ['browser_tabs'] }] },
  session: { auto: true },
}

test('a run-once session gets only the named capability profile, streams to its creator only, and is deleted after its turn', { timeout: 20000 }, async (t) => {
  const h = await startRuntime(t)
  await h.capability(layers)
  await h.capability(browser)
  const owner = h.client('design-provider')
  const other = h.client('ui')
  await owner.init()
  await other.init()
  const created = await owner.agent.request<acp.NewSessionResponse>(acp.methods.agent.session.new, { cwd: h.workspace, mcpServers: [], _meta: { runOnce: true, model: MODEL_ID, capabilities: { design: { profile: 'layer-agent', canvasId: 'c1' } } } })
  const id = created.sessionId
  assert.equal(created.modes?.currentModeId, 'bypassPermissions', 'nobody can answer approvals, so it runs without them')
  const create = h.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.session_id === id)!
  const config = create.message.params!.resource_config as { rules: unknown[]; skills: unknown[]; experts: unknown[]; builtin_tools: { whitelist?: string[] }; mcp_config: { servers: { name: string; headers?: Record<string, string>; tool_filter?: { whitelist?: string[] } }[] } }
  assert.deepEqual(config.mcp_config.servers.map(server => server.name), ['monkeyai-media'], 'no auto capabilities, no account resources')
  assert.equal(config.mcp_config.servers[0].headers?.[CAPABILITY_SESSION_HEADER], id)
  assert.deepEqual(config.mcp_config.servers[0].tool_filter?.whitelist, ['media_extract_layers'])
  assert.deepEqual(config.builtin_tools.whitelist, ['Read'])
  assert.deepEqual([config.rules, config.skills, config.experts], [[], [], []])
  assert.deepEqual(create.message.params!.preload_tools, ['mcp__monkeyai-media__media_extract_layers'])

  const list = await other.agent.request<acp.ListSessionsResponse>(acp.methods.agent.session.list, {})
  assert.ok(!list.sessions.some(session => session.sessionId === id), 'not listed')
  const done = await owner.prompt(id, 'echo:layered')
  assert.equal(done.stopReason, 'end_turn')
  assert.equal(owner.text(id), 'layered')
  assert.equal(other.text(id), '', 'other clients do not see it')
  assert.equal(existsSync(join(h.root, 'runtime/sessions', id)), false, 'no transcript was written')
  await until(() => h.engineLog().some(entry => entry.direction === 'in' && ['session/delete', 'session/destroy'].includes(entry.message.method ?? '') && entry.message.params?.session_id === id), 'engine session removed')
  await assert.rejects(owner.prompt(id, 'echo:again'))
})

test('run-once sessions need a model and a real folder, and die with the connection that created them', { timeout: 20000 }, async (t) => {
  const h = await startRuntime(t)
  const owner = h.client('design-provider')
  await owner.init()
  const create = (meta: Record<string, unknown>, cwd = h.workspace) => owner.agent.request<acp.NewSessionResponse>(acp.methods.agent.session.new, { cwd, mcpServers: [], _meta: { runOnce: true, ...meta } })
  await assert.rejects(create({}), (error: { data?: { reason?: string } }) => error.data?.reason === 'missing_model')
  await assert.rejects(create({ model: MODEL_ID }, ''), (error: { data?: { reason?: string } }) => error.data?.reason === 'invalid_cwd')
  const { sessionId } = await create({ model: MODEL_ID })
  const turn = owner.prompt(sessionId, 'hang')
  void turn.catch(() => {})
  await until(() => h.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId), 'turn started')
  owner.close()
  await until(() => h.engineLog().some(entry => entry.direction === 'in' && ['session/delete', 'session/destroy'].includes(entry.message.method ?? '') && entry.message.params?.session_id === sessionId), 'released after the creator left')
})
