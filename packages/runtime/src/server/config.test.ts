import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentModel, GatewayKey, ModelDirectory, UserModelInput } from '@monkeyai/protocol'
import { AgentApi } from './api.ts'
import { ConfigSync, validateDirectory } from '../sync/config-sync.ts'
import { ModelRegistry, validateThinking } from '../models.ts'
import { LocalConfig } from '../store/local-config.ts'

const owner = '00000000-0000-4000-8000-000000000010'
const other = '00000000-0000-4000-8000-000000000020'
const model = (id: string, protocol: AgentModel['protocol'], ownership_type: AgentModel['ownership_type'], owner_user_id: string): AgentModel => ({
  id,
  model: `gateway-${id}`,
  display_name: 'Same name',
  protocol,
  ownership_type,
  owner_user_id,
  context_window_tokens: 128000,
  max_output_tokens: 8192,
  supports_vision: true,
  credit_multiplier: 1,
})
const input: UserModelInput = {
  model_id: 'upstream-name',
  display_name: 'Same name',
  protocol: 'openai_responses',
  base_url: 'https://upstream.invalid/v1',
  api_key: 'synthetic-upstream-key',
  advanced_config: { context_window_tokens: 64000, max_output_tokens: 4096, supports_vision: false },
}

function fixture(t: TestContext) {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-config-test-'))
  let directory: ModelDirectory = {
    version: 'v1',
    model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
    models: [model('system', 'openai_chat_completions', 'system', other), model('own', 'openai_responses', 'user', owner), model('shared', 'anthropic', 'user', other)],
  }
  let key: GatewayKey | null = null
  let fail = false
  let nestedOwners = false
  const responseModel = (item: any) => {
    if (!nestedOwners) return item
    const { owner_user_id, creator, ...rest } = item
    return { ...rest, user: { id: owner_user_id, name: creator?.name ?? (owner_user_id === owner ? 'Me' : 'Colleague') } }
  }
  const requests: { path: string; method: string; body?: any; etag: string | null }[] = []
  const edits = new Map<string, UserModelInput>([['own', { ...input }]])
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    const path = new URL(url).pathname
    const headers = new Headers(options.headers)
    assert.equal(headers.get('authorization'), 'Bearer synthetic-oauth')
    const method = options.method ?? 'GET'
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : undefined
    requests.push({ path, method, body, etag: headers.get('if-none-match') })
    if (fail) return new Response('synthetic-upstream-key', { status: 503 })
    if (path === '/api/v1/api-keys' || path.endsWith('/rotate'))
      return Response.json({ id: 'key-id', api_key: 'synthetic-gateway-key', key_prefix: 'prefix', scopes: ['model:invoke'], expires_at: '2099-01-01T00:00:00Z' })
    if (path === '/api/v1/models' && method === 'GET')
      return headers.get('if-none-match') === directory.version ? new Response(null, { status: 304 }) : Response.json({ ...directory, models: directory.models.map(responseModel) }, { headers: { etag: directory.version } })
    if (path.startsWith('/api/v1/models')) {
      const id = method === 'POST' ? `created-${requests.length}` : path.split('/').at(-1)!
      if (method === 'GET') {
        const edit = edits.get(id)
        const entry = directory.models.find(item => item.id === id)
        return edit
          ? Response.json(responseModel({ ...edit, api_key: undefined, id, ownership_type: entry?.ownership_type ?? 'user', owner_user_id: entry?.owner_user_id ?? owner, api_key_configured: true }))
          : new Response(null, { status: 404 })
      }
      if (method === 'DELETE') {
        directory.models = directory.models.filter((m) => m.id !== id)
        edits.delete(id)
        directory.version += 'd'
        return new Response(null, { status: 204 })
      }
      const old = edits.get(id)
      edits.set(id, { ...body, api_key: body.api_key || old?.api_key })
      directory.models = [...directory.models.filter((m) => m.id !== id), { ...model(id, body.protocol, 'user', owner), display_name: body.display_name }]
      directory.version += 'u'
      return Response.json(responseModel({ ...body, api_key: undefined, id, ownership_type: 'user', owner_user_id: owner, api_key_configured: true }))
    }
    throw new Error('Unexpected request ' + path)
  })
  const api = new AgentApi('https://server.invalid', async () => 'synthetic-oauth')
  const keys = {
    get: () => key,
    set: async (value: GatewayKey | null) => {
      key = value
    },
  }
  const sync = new ConfigSync({ api, userId: owner, deviceName: 'test', keys })
  const local = new LocalConfig(profile, Buffer.alloc(32, 7))
  const registry = new ModelRegistry(local, sync)
  t.after(() => {
    sync.stop()
    rmSync(profile, { recursive: true, force: true })
  })
  return {
    profile,
    sync,
    local,
    registry,
    requests,
    edits,
    keys,
    useNestedOwners: () => { nestedOwners = true },
    setFail: (value: boolean) => {
      fail = value
    },
    setDirectory: (value: ModelDirectory) => {
      directory = value
    },
  }
}

test('same names preserve distinct identities, ownership and opaque gateway model values', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  assert.equal(f.sync.status().state, 'ok')
  assert.deepEqual(
    f.registry.list().map((m) => m.source),
    ['system', 'mine', 'shared'],
  )
  for (const [id, type] of [
    ['system', 'openai-chat'],
    ['own', 'openai-responses'],
    ['shared', 'anthropic'],
  ]) {
    const config = f.registry.runtimeConfig(id)!
    assert.equal(config.model, `gateway-${id}`)
    assert.equal(config.type, type)
    assert.equal(config.base_url, 'https://gateway.invalid/v1')
    assert.equal(config.api_key, 'synthetic-gateway-key')
  }
  assert.equal(f.registry.runtimeConfig('Same name'), null)
  assert.equal(JSON.stringify(f.registry.list()).includes('synthetic-gateway-key'), false)
  assert.deepEqual(readdirSync(f.profile), [])
})

test('invocation thinking stays independent from the model directory and otherwise defaults to medium', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  const requestCount = f.requests.length
  for (const [id, thinking] of [
    ['system', { enabled: true, effort: 'xhigh' }],
    ['own', { enabled: false }],
    ['shared', { enabled: true, effort: 'max' }],
  ] as const) {
    assert.deepEqual(f.registry.runtimeConfig(id, thinking)?.thinking, thinking)
    assert.deepEqual(f.registry.runtimeConfig(id)?.thinking, { enabled: true, effort: 'medium' })
    assert.equal('thinking' in f.registry.list().find((m) => m.id === id)!, false)
  }
  assert.deepEqual(f.registry.runtimeConfig('own', { enabled: true })?.thinking, { enabled: true, effort: 'medium' })
  assert.throws(() => validateThinking('anthropic', { enabled: true, effort: 'xhigh' }))
  assert.throws(() => validateThinking('openai_responses', { enabled: true, effort: 'max' }))
  assert.equal(f.requests.length, requestCount)
  assert.deepEqual(readdirSync(f.profile), [])
})

test('POST creates duplicate names, PUT retains blank keys and stable references, DELETE targets one id', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  const a = await f.sync.saveModel(null, input)
  const b = await f.sync.saveModel(null, input)
  assert.notEqual(a.id, b.id)
  f.local.setDefaultModel(a.id)
  await f.sync.saveModel(a.id, { ...input, display_name: 'Renamed', api_key: '' })
  assert.equal(f.registry.defaultId(), a.id)
  assert.equal(f.edits.get(a.id)?.api_key, 'synthetic-upstream-key')
  assert.equal(f.registry.runtimeConfig(a.id)?.model, `gateway-${a.id}`)
  const edit = await f.sync.getModel(a.id)
  assert.equal(edit.model_id, 'upstream-name')
  assert.equal('api_key' in edit, false)
  await f.sync.deleteModel(a.id)
  assert.equal(
    f.registry.list().some((m) => m.id === a.id),
    false,
  )
  assert.equal(
    f.registry.list().some((m) => m.id === b.id),
    true,
  )
  assert.equal(
    readdirSync(f.profile).some((name) => name.endsWith('.db')),
    false,
  )
  assert.equal(f.requests.find((r) => r.method === 'POST' && r.path === '/api/v1/models')?.body.model_id, 'upstream-name')
})

test('ETags are coupled to memory documents and a cold runtime fetches a full directory', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  await f.sync.refresh()
  assert.deepEqual(
    f.requests.filter((r) => r.path === '/api/v1/models').map((r) => r.etag),
    [null, 'v1'],
  )
  const cold = new ConfigSync({ api: new AgentApi('https://server.invalid', async () => 'synthetic-oauth'), userId: owner, deviceName: 'test', keys: f.keys })
  await cold.refresh()
  assert.equal(f.requests.filter((r) => r.path === '/api/v1/models').at(-1)?.etag, null)
  cold.stop()
})

test('failed writes do not queue local changes or leak secrets in errors', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  f.setFail(true)
  await assert.rejects(f.sync.saveModel(null, input), (error) => error instanceof Error && error.message.includes('503') && !error.message.includes(input.api_key!))
  assert.equal(f.registry.list().length, 3)
  assert.deepEqual(readdirSync(f.profile), [])
})

test('invalid create and editing other users cannot mutate the server', async (t) => {
  const f = fixture(t)
  await assert.rejects(f.sync.saveModel(null, { ...input, api_key: '' }))
  await assert.rejects(f.sync.saveModel(null, { ...input, advanced_config: { ...input.advanced_config, max_output_tokens: 0 } }))
  await f.sync.refresh()
  await assert.rejects(f.sync.saveModel('shared', input))
  assert.equal(
    f.requests.some((r) => r.method === 'PUT'),
    false,
  )
})

test('a malformed replacement does not commit its ETag or partial models', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  f.setDirectory({
    version: 'v2',
    model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
    models: [model('first', 'anthropic', 'system', other), { ...model('broken', 'anthropic', 'system', other), context_window_tokens: 0 }],
  })
  await f.sync.refresh()
  assert.equal(f.sync.status().state, 'error')
  assert.equal(f.sync.status().version, 'v1')
  assert.deepEqual(
    f.registry.list().map((m) => m.id),
    ['system', 'own', 'shared'],
  )
})

test('gateway keys rotate before expiry and logout clears credentials before further refreshes', async (t) => {
  const f = fixture(t)
  await f.keys.set({ id: 'old-key', api_key: 'old-secret', key_prefix: 'old', scopes: [], expires_at: new Date(Date.now() + 60_000).toISOString() })
  await f.sync.refresh()
  assert.equal(
    f.requests.some((r) => r.path === '/api/v1/api-keys/old-key/rotate' && r.method === 'POST'),
    true,
  )
  assert.equal(f.registry.runtimeConfig('own')?.api_key, 'synthetic-gateway-key')
  await f.sync.revokeKey()
  assert.equal(f.keys.get(), null)
  assert.equal(f.registry.runtimeConfig('own'), null)
  const before = f.requests.length
  await f.sync.refresh()
  assert.equal(f.requests.length, before)
})

test('failed gateway credential persistence never publishes a usable model configuration', async (t) => {
  const f = fixture(t)
  const sync = new ConfigSync({
    api: new AgentApi('https://server.invalid', async () => 'synthetic-oauth'),
    userId: owner,
    deviceName: 'test',
    keys: {
      get: () => null,
      set: async () => {
        throw new Error('storage unavailable')
      },
    },
  })
  await sync.refresh()
  assert.equal(sync.status().state, 'error')
  assert.equal(new ModelRegistry(f.local, sync).runtimeConfig('own'), null)
  sync.stop()
})

test('user-shaped model responses load and preserve system, mine and shared ownership through edits', async t => {
  const f = fixture(t)
  f.useNestedOwners()
  await f.sync.refresh()
  assert.equal(f.sync.status().state, 'ok')
  const list = f.registry.list()
  assert.deepEqual(list.map(model => model.source), ['system', 'mine', 'shared'])
  assert.deepEqual(list.map(model => model.owner_user_id), [other, owner, other])
  assert.equal(list[0].creator, undefined)
  assert.equal(list[1].creator, undefined)
  assert.deepEqual(list[2].creator, { id: other, name: 'Colleague' })
  assert.equal(f.registry.runtimeConfig('own')?.model, 'gateway-own')
  assert.equal((await f.sync.getModel('own')).owner_user_id, owner)
  const saved = await f.sync.saveModel('own', { ...input, display_name: 'Updated', api_key: '' })
  assert.equal(saved.owner_user_id, owner)
  assert.equal(f.registry.list().find(model => model.id === 'own')?.source, 'mine')
  f.edits.set('shared', input)
  const writes = f.requests.filter(request => request.method === 'PUT').length
  await assert.rejects(f.sync.saveModel('shared', input), /not owned/)
  assert.equal(f.requests.filter(request => request.method === 'PUT').length, writes, 'another user’s nested identity never grants edit access')
})

test('model owner normalization leaves the response untouched and still reports missing identity or invalid protocols', () => {
  const item: any = { ...model('example', 'anthropic', 'user', other), user: { id: other, name: 'Colleague' } }
  delete item.owner_user_id
  const directory = { version: 'v1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [item] }
  const before = JSON.stringify(directory)
  assert.equal(validateDirectory(directory).models[0].owner_user_id, other)
  assert.equal(JSON.stringify(directory), before)
  assert.equal(validateDirectory({ ...directory, models: [{ ...item, owner_user_id: owner }] }).models[0].owner_user_id, owner, 'an explicit legacy owner remains authoritative')
  assert.throws(() => validateDirectory({ ...directory, models: [{ ...item, user: null }] }), /entry #1: owner_user_id \/ user.id/)
  assert.throws(() => validateDirectory({ ...directory, models: [{ ...item, protocol: 'unknown' }] }), /entry #1: protocol/)
})
