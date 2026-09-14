import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { GatewayKey } from '@monkeyai/protocol'
import { AgentApi } from './api.ts'
import { ConfigSync } from '../sync/config-sync.ts'

// 网关调用密钥被服务端撤销后，轮换会得到 401 / 403：本地密钥必须作废并重新创建一把，失败要进状态，不能无限重试。

const directory = {
  version: 'v1',
  model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
  models: [{ id: 'model', model: 'wire-model', display_name: 'Model', protocol: 'anthropic', ownership_type: 'user', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 2000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }],
}

function fixture(t: any, createStatus: number) {
  const requests: string[] = []
  const stored: (GatewayKey | null)[] = [{ id: 'old', api_key: 'old-secret', key_prefix: 'old', scopes: [], expires_at: new Date(Date.now() + 60_000).toISOString() }]
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    const path = new URL(url).pathname
    const method = options.method ?? 'GET'
    requests.push(`${method} ${path}`)
    if (path === '/api/v1/models') return Response.json(directory, { headers: { etag: 'v1' } })
    if (path === '/api/v1/api-keys/old/rotate') return new Response('revoked', { status: 403 })
    if (path === '/api/v1/api-keys') {
      return createStatus === 201
        ? Response.json({ id: 'new', api_key: 'new-secret', key_prefix: 'new', scopes: ['model:invoke'], expires_at: null }, { status: 201 })
        : new Response('unauthorized', { status: createStatus })
    }
    return new Response(null, { status: 404 })
  })
  const sync = new ConfigSync({
    api: new AgentApi('https://server.invalid', async () => 'access'),
    userId: 'owner',
    deviceName: 'test',
    keys: { get: () => stored.at(-1) ?? null, set: async (key) => { stored.push(key) } },
  })
  return { sync, requests, stored }
}

test('a revoked gateway key is cleared and replaced when rotation is refused', async (t) => {
  const f = fixture(t, 201)
  await f.sync.refresh()
  assert.deepEqual(f.requests.filter((r) => r.includes('api-keys')), ['POST /api/v1/api-keys/old/rotate', 'POST /api/v1/api-keys'])
  assert.deepEqual(f.stored.slice(1).map((k) => k?.id ?? null), [null, 'new'], 'the stale key is cleared before the replacement is stored')
  assert.equal(f.sync.key()?.id, 'new')
  assert.equal(f.sync.status().state, 'ok')
})

test('when the replacement cannot be created either, the error is reported once and the key stays cleared', async (t) => {
  const f = fixture(t, 401)
  await f.sync.refresh()
  assert.deepEqual(f.requests.filter((r) => r.includes('api-keys')), ['POST /api/v1/api-keys/old/rotate', 'POST /api/v1/api-keys'], 'no retry loop')
  assert.equal(f.sync.key(), null)
  assert.equal(f.sync.status().state, 'error')
  assert.match(f.sync.status().error ?? '', /调用密钥/)
})
