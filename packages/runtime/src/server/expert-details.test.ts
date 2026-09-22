import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { ExpertDetailsView } from '@monkeyai/protocol'
import type { Engine } from '../engines/types.ts'
import { Runtime } from '../runtime.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { ResourceSync } from '../sync/resources.ts'
import { AgentApi } from './api.ts'

test('expert preview over ACP fetches one manifest without catalog sync, package preparation or preference changes', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-expert-preview-'))
  const id = '11111111-1111-4111-8111-111111111111'
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    requests.push((options.method ?? 'GET') + ' ' + new URL(url).pathname)
    assert.equal(new URL(url).pathname, `/api/v1/experts/${id}/manifest`)
    return Response.json({ expert_id: id, name: 'Reviewer', version: 'v1', prompt: 'Review the project', available: true,
      rules: [], skills: [{ id: 'private', name: 'Private skill', description: 'Expert-scoped instructions', package_sha256: 'a'.repeat(64), download_path: '/private.zip' }], connectors: [], issues: [] })
  })
  const api = new AgentApi('https://server.invalid', async () => 'access-token')
  const resources = new ResourceSync({ profileDir: profile, userId: 'owner', api })
  const catalog = new ConfigSync({ api, resources, userId: 'owner', deviceName: 'fixture', keys: {
    get: () => ({ id: 'key', api_key: 'key', key_prefix: 'test', scopes: [], expires_at: null }), set: async () => {},
  } })
  const local = new LocalConfig(profile, Buffer.alloc(32))
  const preferences = structuredClone(local.resourcePreferences())
  const engine = Object.assign(new EventEmitter(), { info: null, stop: async () => {}, listExperts: async () => [], start: () => assert.fail('Preview must not start an engine') }) as unknown as Engine
  const runtime = new Runtime({ profileDir: profile, engine, local, configSync: catalog, resourceSync: resources })
  const connection = acp.client({ name: 'expert-preview' }).connect(runtime.app)
  t.after(async () => { connection.close(); await runtime.shutdown(); rmSync(profile, { recursive: true, force: true }) })
  const result = await connection.agent.request<ExpertDetailsView>('_monkeyai/resources/experts/details', { id })
  assert.equal(result.prompt, 'Review the project')
  assert.deepEqual(result.skills, [{ id: 'private', name: 'Private skill', description: 'Expert-scoped instructions' }])
  assert.deepEqual(requests, [`GET /api/v1/experts/${id}/manifest`])
  assert.deepEqual(local.resourcePreferences(), preferences)
  assert.deepEqual(resources.packages.states(), [])
  assert.deepEqual(resources.expertSkillPackages(), [])
})
