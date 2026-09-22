import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { SessionResourceState } from '@monkeyai/protocol'
import type { Engine, EngineCreateSessionParams, EngineResourceConfig } from '../engines/types.ts'
import { Runtime } from '../runtime.ts'
import { LocalConfig } from '../store/local-config.ts'
import { createSkillPackage } from '../store/skill-package.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { ResourceSync } from '../sync/resources.ts'
import { AgentApi } from './api.ts'

function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }
async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) { if (check()) return; await new Promise(r => setTimeout(r, 10)) }
  assert.fail('Expected skill preparation to complete')
}

async function fixture(t: TestContext) {
  const profileDir = mkdtempSync(join(tmpdir(), 'monkeyai-skill-selection-'))
  const data = Array.from({ length: 201 }, (_, i) => {
    const id = 'skill' + i, body = createSkillPackage({ name: id, description: 'Selected skill', content: 'Instructions for ' + id })
    return { body, row: { id, name: id, description: 'Selected skill', ownership_type: 'system', package_sha256: createHash('sha256').update(body).digest('hex'), download_path: '/packages/' + id } }
  })
  const downloads: string[] = [], failed = new Set<string>()
  const gates = new Map<string, ReturnType<typeof deferred>>()
  t.mock.method(globalThis, 'fetch', async (value: string) => {
    const url = new URL(value), path = url.pathname
    if (path.startsWith('/packages/')) {
      const id = path.slice('/packages/'.length)
      downloads.push(id)
      await gates.get(id)?.promise
      return failed.has(id) ? new Response(null, { status: 503 }) : new Response(new Uint8Array(data.find(entry => entry.row.id === id)!.body))
    }
    const kind = path.split('/').at(-1)!
    const page = Number(url.searchParams.get('page')), size = Number(url.searchParams.get('page_size'))
    assert.equal(size, 100)
    const model = { id: 'model', model: 'model', display_name: 'Model', protocol: 'openai_responses', ownership_type: 'system', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 32000, max_output_tokens: 2000, supports_vision: false, credit_multiplier: 1 }
    const rows = kind === 'skills' ? data.map(entry => entry.row) : kind === 'models' ? [model] : []
    return Response.json({ version: kind + page, [kind]: rows.slice((page - 1) * size, page * size), total_count: rows.length, page, page_size: size,
      ...(kind === 'models' ? { model_gateway: { base_url: 'https://gateway.invalid', authentication: 'api_key' } } : {}) })
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  const resources = new ResourceSync({ profileDir, userId: 'owner', api })
  const config = new ConfigSync({ api, userId: 'owner', deviceName: 'fixture', resources, keys: {
    get: () => ({ id: 'key', api_key: 'fixture', key_prefix: 'key', scopes: [], expires_at: null }), set: async () => {},
  } })
  await config.refresh()
  const local = new LocalConfig(profileDir, Buffer.alloc(32)), configured = new Map<string, EngineResourceConfig>()
  let stateVersion = 0
  const snapshot = (id: string) => ({ revision: configured.get(id)!.revision, state_version: ++stateVersion, items: configured.get(id)!.skills.map(skill => ({ id: skill.id, kind: 'skill' as const, name: skill.id, version: skill.version, enabled: skill.enabled, available: true, status: 'ready' })) })
  const info = { name: 'fixture', version: 'latest', protocolVersion: '1', capabilities: ['sessionResources'] }
  const engine = Object.assign(new EventEmitter(), {
    info, start: async () => info, stop: async () => {}, destroySession: async () => {},
    createSession: async (params: EngineCreateSessionParams) => {
      const id = params.resume ?? randomUUID()
      configured.set(id, params.resourceConfig)
      return { sessionId: id, model: params.model, resources: snapshot(id) }
    },
    updateResources: async (id: string, value: EngineResourceConfig) => { configured.set(id, value) },
    listResources: async (id: string) => snapshot(id),
  }) as unknown as Engine
  const runtime = new Runtime({ profileDir, local, resourceSync: resources, configSync: config, engine })
  const states: SessionResourceState[] = []
  const connection = acp.client({ name: 'skill-selection' }).onNotification('_monkeyai/session/resources/changed', p => p as SessionResourceState, ({ params }) => { states.push(params) }).connect(runtime.app)
  t.after(async () => { for (const gate of gates.values()) gate.resolve(); connection.close(); await runtime.shutdown(); rmSync(profileDir, { recursive: true, force: true }) })
  const create = (id?: string) => connection.agent.request(acp.methods.agent.session.new, { cwd: profileDir, mcpServers: [], _meta: { model: 'model', ...(id ? { resourceChanges: [{ kind: 'resource', id: 'skill/server/' + id, enabled: true }] } : {}) } })
  const choose = (sessionId: string, id: string, enabled = true) => connection.agent.request<SessionResourceState>('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id: 'skill/server/' + id, enabled } })
  return { connection, create, choose, local, configured, downloads, gates, states, failed, resources }
}

test('composer preparation and new-session selection share a single download for a skill beyond page one', { timeout: 10000 }, async t => {
  const f = await fixture(t), gate = deferred()
  assert.equal(f.resources.serverSkills().length, 201)
  assert.deepEqual(f.downloads, [], 'catalog pagination must not prepare packages')
  f.gates.set('skill200', gate)
  const prepare = f.connection.agent.request('_monkeyai/resources/skills/prepare', { id: 'skill200' })
  await until(() => f.downloads.length === 1)
  const session = f.create('skill200')
  assert.deepEqual(f.local.resourcePreferences().enabled, {})
  gate.resolve()
  await prepare
  const created = await session
  const skills = f.configured.get(created.sessionId)!.skills
  assert.deepEqual(skills.map(skill => skill.id), ['skill/server/skill200'])
  assert.ok(existsSync(join(skills[0].path, 'SKILL.md')))
  assert.deepEqual(f.downloads, ['skill200'])
  assert.deepEqual(f.local.resourcePreferences().enabled, {})
})

test('existing conversations download on selection, apply the result, and leave other conversations unchanged', { timeout: 10000 }, async t => {
  const f = await fixture(t), gate = deferred()
  const first = await f.create(), other = await f.create()
  f.gates.set('skill200', gate)
  const selected = await f.choose(first.sessionId, 'skill200')
  assert.equal(selected.preferences.enabled['skill/server/skill200'], true)
  assert.equal(selected.updating, true)
  await until(() => f.downloads.length === 1)
  assert.deepEqual(f.configured.get(first.sessionId)!.skills, [])
  gate.resolve()
  await until(() => f.configured.get(first.sessionId)!.skills.some(skill => skill.id === 'skill/server/skill200'))
  assert.deepEqual(f.configured.get(other.sessionId)!.skills, [])
  assert.deepEqual(f.local.resourcePreferences().enabled, {})
  await f.choose(first.sessionId, 'skill200', false)
  await until(() => !f.configured.get(first.sessionId)!.skills.length)
})

test('existing-conversation preparation failures are reported and the retry action prepares again', { timeout: 10000 }, async t => {
  const f = await fixture(t), first = await f.create()
  f.failed.add('skill200')
  await f.choose(first.sessionId, 'skill200')
  await until(() => f.states.some(state => Boolean(state.error)))
  const failed = [...f.states].reverse().find(state => state.error)!
  assert.match(failed.error!, /所选技能暂时无法使用/)
  assert.equal(failed.updating, false)
  f.failed.clear()
  await f.connection.agent.request('_monkeyai/session/resources', { sessionId: first.sessionId })
  await until(() => f.configured.get(first.sessionId)!.skills.length === 1)
  assert.equal(f.downloads.length, 2)
  assert.equal(f.states.at(-1)!.error, null)
})
