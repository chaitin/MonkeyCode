import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { SessionResourceState } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import type { Engine, EngineCreateSessionParams } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'
import { installSkill } from '../test-helpers/skills.ts'
import { SessionStore } from '../store/sessions.ts'

function stubEngine(counters: { created: number; listed: number }): Engine {
  const snapshot = { revision: 1, state_version: 1, items: [] }
  const info = { name: 'fixture', version: 'latest', protocolVersion: '1', capabilities: ['sessionResources'] }
  return Object.assign(new EventEmitter(), {
    info, start: async () => info, stop: async () => {}, destroySession: async () => {},
    createSession: async (p: EngineCreateSessionParams) => { counters.created++; return { sessionId: 'skills-session', model: p.model, resources: snapshot } },
    listResources: async () => snapshot,
    listSkills: async () => { counters.listed++; return [] },
    sendMessage: async () => {},
  }) as unknown as Engine
}

const catalog = () => new ConfigSync({ api: new AgentApi('https://server.invalid', async () => 'access-token'), userId: 'owner', deviceName: 'fixture', keys: { get: () => ({ id: 'key', api_key: 'test-key', key_prefix: 'key', scopes: [], expires_at: null }), set: async () => {} } })

test('legacy skill selections migrate without guessing or activating an engine', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-skill-migration-'))
  const store = new SessionStore(profile)
  const base = { cwd: profile, mode: 'auto', status: 'idle' as const, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
  const enabled = { 'skill/server/kept': true, 'skill/local/disabled': false }
  store.create({ ...base, id: 'with-choices', resourcePreferences: { enabled, tool_states: {}, builtin_tools: {}, connector_bindings: {} } })
  store.create({ ...base, id: 'with-ids', resourceIds: ['skill/local/old', 'rule/server/rule'] })
  store.create({ ...base, id: 'unknown' })
  const counters = { created: 0, listed: 0 }
  const runtime = new Runtime({ profileDir: profile, engine: stubEngine(counters), local: new LocalConfig(profile, Buffer.alloc(32)) })
  const connection = acp.client({ name: 'migration' }).connect(runtime.app)
  t.after(async () => { connection.close(); await runtime.shutdown(); rmSync(profile, { recursive: true, force: true }) })
  const state = (sessionId: string) => connection.agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId })
  assert.deepEqual((await state('with-choices')).preferences.enabled, enabled)
  assert.deepEqual((await state('with-ids')).preferences.enabled, { 'skill/local/old': true })
  assert.equal((await state('unknown')).skillSelectionNeedsReview, true)
  assert.deepEqual((await state('unknown')).preferences.enabled, {})
  const confirmed = await connection.agent.request<SessionResourceState>('_monkeyai/session/resources/set', { sessionId: 'unknown', change: { kind: 'skill_selection', ids: [] } })
  assert.equal(confirmed.skillSelectionNeedsReview, false)
  assert.equal((await state('unknown')).skillSelectionNeedsReview, false)
  assert.equal(new SessionStore(profile).get('unknown')?.skillSelectionVersion, 2)
  assert.equal(counters.created, 0)
  assert.equal(counters.listed, 0)
})

// 前端打开会话时读一次资源状态、从设置视图取技能库，然后在本地算出 / 命令；这两条读取都不能顺带把引擎会话恢复出来。
test('browsing a stored session reads its resource preferences and the skill library without resuming the engine session', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-session-resources-'))
  const cleanup: (() => Promise<void> | void)[] = []
  t.after(async () => { for (const step of cleanup.reverse()) await step(); rmSync(profile, { recursive: true, force: true }) })
  // 服务端目录只需要一个可用模型，让 session/new 能走通
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: 'v1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [{
    id: 'model', model: 'wire-model', display_name: 'Model', ownership_type: 'system', user: { id: '', name: 'Owner' }, protocol: 'openai_responses', context_window_tokens: 32000, max_output_tokens: 2000, supports_vision: false, credit_multiplier: 1,
  }] }))
  installSkill(profile, '---\nname: browse-proof\ndescription: Offered while browsing\n---\nBROWSE_BODY')
  installSkill(profile, '---\nname: internal-only\ndescription: Hidden\nvisibility: internal\n---\nINTERNAL_BODY')
  const counters = { created: 0, listed: 0 }

  // 第一个运行时创建会话：这是唯一允许激活引擎会话的地方
  const first = catalog(); await first.refresh(); cleanup.push(() => first.stop())
  const creator = new Runtime({ profileDir: profile, engine: stubEngine(counters), local: new LocalConfig(profile, Buffer.alloc(32)), configSync: first })
  const creatorClient = acp.client({ name: 'fixture' }).connect(creator.app)
  const session = await creatorClient.agent.request(acp.methods.agent.session.new, { cwd: profile, mcpServers: [], _meta: { model: 'model' } })
  assert.equal(counters.created, 1, 'a new conversation activates the engine session once')
  creatorClient.close(); await creator.shutdown()

  // 第二个运行时只从磁盘恢复元信息，模拟重新打开应用后浏览历史会话
  const second = catalog(); await second.refresh(); cleanup.push(() => second.stop())
  const browser = new Runtime({ profileDir: profile, engine: stubEngine(counters), local: new LocalConfig(profile, Buffer.alloc(32)), configSync: second })
  const browserClient = acp.client({ name: 'fixture' }).connect(browser.app)
  cleanup.push(async () => { browserClient.close(); await browser.shutdown() })
  const resources = () => browserClient.agent.request<SessionResourceState>('_monkeyai/session/resources', { sessionId: session.sessionId })
  const state = await resources()
  assert.equal(state.preferences.enabled['skill/local/browse-proof'] ?? false, false, 'catalog skills are not enabled implicitly')
  assert.equal(state.preferences.enabled['skill/local/internal-only'] ?? false, false, 'visibility is not a preference; the library view marks internal skills non-callable')
  assert.equal(counters.created, 1, 'browsing history must not resume the engine session')
  assert.equal(counters.listed, 0, 'the menu no longer needs skill/list from the engine')

  const config = await browserClient.agent.request<{ resourceSkills: { id: string; commandName?: string; invokable?: boolean }[] }>('_monkeyai/config/get', {})
  assert.deepEqual(config.resourceSkills.map(skill => [skill.id, skill.commandName, skill.invokable]).sort(),
    [['skill/local/browse-proof', 'browse-proof', true], ['skill/local/internal-only', 'internal-only', false]], 'the library view carries command names and callability')
  const exposed = JSON.stringify([state, config])
  assert.ok(!exposed.includes('BROWSE_BODY') && !exposed.includes('INTERNAL_BODY'), 'neither view exposes skill bodies')

  await browserClient.agent.request('_monkeyai/session/resources/set', { sessionId: session.sessionId, change: { kind: 'resource', id: 'skill/local/browse-proof', enabled: false } })
  assert.equal((await resources()).preferences.enabled['skill/local/browse-proof'], false, 'disabling a skill is recorded without touching the engine')
  assert.equal(counters.created, 1)
})
