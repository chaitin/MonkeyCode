import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import type { AgentModel, ModelDirectory, UserSummary } from '@monkeyai/protocol'
import type { Engine } from '../engines/types.ts'
import { Runtime } from '../runtime.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from './api.ts'

const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001'
const ALICE = 'cccccccc-0000-4000-8000-000000000002'
const BOB = 'dddddddd-0000-4000-8000-000000000003'
const DELETED = 'eeeeeeee-0000-4000-8000-000000000004'
const MODEL = 'bbbbbbbb-0000-4000-8000-000000000010'
const TEAM = 'bbbbbbbb-0000-4000-8000-000000000020'
const INCOMING = 'bbbbbbbb-0000-4000-8000-000000000030'

function fixture(t: TestContext) {
  let version = 1
  let failWrites = false
  const grants = new Set([ALICE, DELETED])
  const users = new Map<string, UserSummary>([
    [OWNER, { id: OWNER, name: 'Owner', email: 'owner@example.test' }],
    [ALICE, { id: ALICE, name: 'Alice', email: 'alice@example.test' }],
    [BOB, { id: BOB, name: 'Bob', email: 'bob@example.test' }],
  ])
  const requests: { method: string; path: string; query: string | null; limit: string | null; body?: any }[] = []
  const entry = (id: string, ownership_type: 'system' | 'user', ownerId: string): AgentModel => ({
    id, model: 'wire-' + id, display_name: 'Model', ownership_type, user: { id: ownerId, name: users.get(ownerId)?.name ?? 'Owner' },
    protocol: 'openai_responses', kind: 'text', context_window_tokens: 1000, max_output_tokens: 100,
    supports_vision: false, credit_multiplier: 1,
    ...(id === MODEL ? { shared_users: [...grants].flatMap(id => users.has(id) ? [users.get(id)!] : []) } : {}),
  })
  const directory = (): ModelDirectory => ({
    version: String(version),
    model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
    models: [entry(MODEL, 'user', OWNER), entry(TEAM, 'system', OWNER), entry(INCOMING, 'user', BOB)],
  })
  t.mock.method(globalThis, 'fetch', async (value: string, options: RequestInit = {}) => {
    const url = new URL(value)
    const method = options.method ?? 'GET'
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer test-oauth')
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : undefined
    requests.push({ method, path: url.pathname, query: url.searchParams.get('q'), limit: url.searchParams.get('limit'), body })
    if (url.pathname === '/api/v1/users') {
      return Response.json({ users: [...users.values(), users.get(ALICE)!] })
    }
    if (url.pathname === '/api/v1/models') {
      if (new Headers(options.headers).get('if-none-match') === String(version)) return new Response(null, { status: 304 })
      return Response.json(directory(), { headers: { etag: String(version) } })
    }
    if (url.pathname.startsWith('/api/v1/models/')) {
      const id = url.pathname.split('/').at(-1)!
      if (![MODEL, TEAM, INCOMING].includes(id)) return new Response(null, { status: 404 })
      return Response.json({
        id, ownership_type: id === TEAM ? 'system' : 'user', user: { id: id === INCOMING ? BOB : OWNER, name: 'Owner' },
        display_name: 'Model', model_id: 'upstream-name', protocol: 'openai_responses',
        base_url: 'https://private-upstream.invalid/v1', api_key_configured: true,
        advanced_config: { context_window_tokens: 1000, max_output_tokens: 100, supports_vision: false },
        credit_multiplier: 1, authorization: { user_ids: [...grants], group_ids: [] },
        enabled: true, created_at: '', updated_at: '',
      })
    }
    assert.equal(url.pathname, '/api/v1/resources/shares')
    assert.deepEqual(body.resources, [{ type: 'model', id: MODEL }])
    assert.ok(method === 'POST' || method === 'DELETE')
    if (failWrites) return new Response('private-server-response', { status: 503 })
    // 先验证整批，再写入；取消授权不要求接收者仍为有效用户。
    if (method === 'POST' && body.user_ids.some((id: string) => id === OWNER || !users.has(id))) return new Response(null, { status: 404 })
    for (const id of body.user_ids) {
      if (method === 'POST') grants.add(id)
      else grants.delete(id)
    }
    version++
    return new Response(null, { status: 204 })
  })
  const sync = new ConfigSync({
    api: new AgentApi('https://server.invalid', async () => 'test-oauth'),
    userId: OWNER, deviceName: 'test',
    keys: { get: () => ({ id: 'key', api_key: 'gateway-secret', key_prefix: 'fixture', scopes: [], expires_at: null }), set: async () => {} },
  })
  t.after(() => sync.stop())
  return { sync, users, grants, requests, setFailWrites: (value: boolean) => { failWrites = value } }
}

test('user search preserves literal query text, enforces limits and excludes the current user', async (t) => {
  const f = fixture(t)
  const query = '艾丽丝+a%_@example.test'
  const users = await f.sync.searchUsers('  ' + query + '  ', 5)
  assert.deepEqual(users.map(user => user.id), [ALICE, BOB])
  assert.deepEqual(f.requests[0], { method: 'GET', path: '/api/v1/users', query, limit: '5', body: undefined })
  const before = f.requests.length
  for (const value of ['', '   ', '界'.repeat(67)]) await assert.rejects(f.sync.searchUsers(value))
  for (const limit of [0, 101, 1.5]) await assert.rejects(f.sync.searchUsers('Alice', limit))
  assert.equal(f.requests.length, before)
  await f.sync.searchUsers('界'.repeat(66))
  assert.equal(f.requests.at(-1)?.limit, '20')
})

test('users without an email can still be found and shared with', async (t) => {
  const f = fixture(t)
  f.users.set(BOB, { id: BOB, name: 'Bob' })
  const users = await f.sync.searchUsers('Bob')
  assert.deepEqual(users.find(user => user.id === BOB), { id: BOB, name: 'Bob' })
  assert.equal(users.length, 2, 'one user without an email does not fail the whole search')
})

test('recipient details include removable grants omitted from the public model directory', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  const recipients = await f.sync.getModelRecipients(MODEL.toUpperCase())
  assert.deepEqual(recipients, [f.users.get(ALICE), { id: DELETED, name: DELETED }])
  const text = JSON.stringify(recipients)
  assert.ok(!text.includes('gateway-secret'))
  assert.ok(!text.includes('private-upstream'))
})

test('sharing appends users and revocation removes only specified grants, including deleted users', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  await f.sync.shareModel(MODEL, [BOB, BOB.toUpperCase()])
  assert.deepEqual([...f.grants], [ALICE, DELETED, BOB])
  assert.deepEqual(f.requests.find(request => request.method === 'POST')?.body, {
    resources: [{ type: 'model', id: MODEL }], user_ids: [BOB],
  })
  assert.deepEqual(f.sync.models().find(model => model.id === MODEL)?.shared_users?.map(user => user.id), [ALICE, BOB])
  assert.equal(f.sync.models().find(model => model.id === MODEL)?.user?.id, OWNER)
  await f.sync.revokeModelShare(MODEL, [ALICE])
  assert.deepEqual([...f.grants], [DELETED, BOB])
  await f.sync.revokeModelShare(MODEL, [DELETED])
  await f.sync.revokeModelShare(MODEL, [ALICE])
  assert.deepEqual([...f.grants], [BOB])
  assert.deepEqual(f.requests.filter(request => request.method === 'DELETE').map(request => request.body.user_ids), [[ALICE], [DELETED], [ALICE]])
  assert.deepEqual(await f.sync.getModelRecipients(MODEL), [f.users.get(BOB)])
})

test('sharing cannot target self, invalid IDs, empty batches or more than 100 users', async (t) => {
  const f = fixture(t)
  for (const recipients of [[], [OWNER.toUpperCase()], ['bad-id'], Array.from({ length: 101 }, () => BOB)]) {
    await assert.rejects(f.sync.shareModel(MODEL, recipients))
  }
  await assert.rejects(f.sync.shareModel('../model', [BOB]))
  assert.equal(f.requests.length, 0)
})

test('100 selected users can be added without replacing existing recipients', async (t) => {
  const f = fixture(t)
  const ids = Array.from({ length: 100 }, (_, i) => 'ffffffff-0000-4000-8000-' + String(i).padStart(12, '0'))
  for (const id of ids) f.users.set(id, { id, name: id, email: 'user@example.test' })
  await f.sync.shareModel(MODEL, ids)
  assert.equal(f.grants.size, 102)
  assert.ok(f.grants.has(ALICE) && f.grants.has(DELETED))
  assert.equal(f.requests.find(request => request.method === 'POST')?.body.user_ids.length, 100)
})

test('system models and received models cannot be reshared or have grants revoked', async (t) => {
  const f = fixture(t)
  for (const id of [TEAM, INCOMING]) {
    await assert.rejects(f.sync.shareModel(id, [BOB]))
    await assert.rejects(f.sync.revokeModelShare(id, [ALICE]))
    await assert.rejects(f.sync.getModelRecipients(id))
  }
  assert.ok(f.requests.every(request => request.method === 'GET'))
})

test('invalid recipients and failed writes leave existing grants and cached recipients intact', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  const before = JSON.stringify(f.sync.models())
  await assert.rejects(f.sync.shareModel(MODEL, [BOB, DELETED]), /404/)
  assert.deepEqual([...f.grants], [ALICE, DELETED])
  f.setFailWrites(true)
  await assert.rejects(f.sync.shareModel(MODEL, [BOB]), error => error instanceof Error && error.message.includes('503') && !error.message.includes('private-server-response'))
  await assert.rejects(f.sync.revokeModelShare(MODEL, [ALICE]), /503/)
  assert.equal(JSON.stringify(f.sync.models()), before)
  assert.deepEqual([...f.grants], [ALICE, DELETED])
})

test('ACP sharing endpoints return refreshed model views and protect received models', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-sharing-acp-'))
  const engine = Object.assign(new EventEmitter(), {
    info: null, start: async () => { throw new Error('Sharing must not start the engine') },
    stop: async () => {}, listExperts: async () => [],
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: profile, local: new LocalConfig(profile, Buffer.alloc(32, 1)), configSync: f.sync })
  const connection = acp.client({ name: 'sharing-test' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(profile, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const found = await connection.agent.request<UserSummary[]>('_monkeyai/users/search', { q: 'Bob' })
  assert.ok(found.some(user => user.id === BOB))
  const recipients = await connection.agent.request<UserSummary[]>('_monkeyai/config/models/recipients', { id: MODEL })
  assert.ok(recipients.some(user => user.id === DELETED))
  const added = await connection.agent.request<{ models: { all: (AgentModel & { source: string })[] } }>('_monkeyai/config/models/share', { id: MODEL, user_ids: [BOB] })
  const mine = added.models.all.find(model => model.id === MODEL)!
  assert.equal(mine.source, 'mine')
  assert.ok(mine.shared_users?.some(user => user.id === BOB))
  await connection.agent.request('_monkeyai/config/models/unshare', { id: MODEL, user_ids: [BOB] })
  assert.ok(!f.grants.has(BOB))
  await assert.rejects(connection.agent.request('_monkeyai/config/models/share', { id: INCOMING, user_ids: [ALICE] }))
})
