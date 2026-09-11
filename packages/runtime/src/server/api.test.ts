import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AgentApi, ApiError, diagnosticUrl } from './api.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { ResourceSync } from '../sync/resources.ts'

test('HTTP errors include the target URL and status without credentials or bodies', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://server.invalid/prefix/api/v1/models?token=query-secret')
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer oauth-secret')
    return new Response('response-secret', { status: 404 })
  })
  const api = new AgentApi('https://server.invalid/prefix/', async () => 'oauth-secret')
  await assert.rejects(
    api.fetch('/api/v1/models?token=query-secret', { method: 'POST', body: '{"api_key":"body-secret"}' }),
    (error: unknown) => error instanceof ApiError && error.status === 404 && error.message === 'POST https://server.invalid/prefix/api/v1/models: HTTP 404',
  )
  assert.equal(diagnosticUrl('https://user:password@server.invalid/prefix?token=x#secret'), 'https://server.invalid/prefix')
})

test('network failures report the target without exposing the underlying error text', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('sensitive detail')
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  await assert.rejects(
    api.fetch('/api/v1/models'),
    (error: unknown) => error instanceof ApiError && error.status === 0 && error.message === 'GET https://server.invalid/api/v1/models: network request failed',
  )
})

test('404s stay visible and never probe or fall back to the old config endpoint', async (t) => {
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    paths.push(new URL(url).pathname)
    return new Response(null, { status: 404 })
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  const resources = new ResourceSync({ userId: 'owner', profileDir: '/unused', api })
  const config = new ConfigSync({ api, userId: 'owner', deviceName: 'test', resources, keys: { get: () => null, set: async () => {} } })
  await config.refresh()
  assert.deepEqual(paths.sort(), ['/api/v1/connectors', '/api/v1/experts', '/api/v1/models', '/api/v1/rules', '/api/v1/skills'])
  assert.equal(config.status().state, 'error')
  assert.match(config.status().error!, /https:\/\/server.invalid\/api\/v1\/models: HTTP 404/)
  assert.equal(config.serverUrl, 'https://server.invalid/')
  config.stop()
})
