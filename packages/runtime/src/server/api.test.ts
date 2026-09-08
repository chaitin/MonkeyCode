import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AgentApi, diagnosticUrl } from './api.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { ResourceSync } from '../sync/resources.ts'
import type { HttpRequestTrace } from '@monkeyai/protocol'

// Debugging must not expose bearer tokens, model keys or server response bodies.
test('request diagnostics include the target URL, status and timing without credentials or bodies', async (t) => {
  const events: HttpRequestTrace[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://server.invalid/prefix/api/v1/models?token=query-secret')
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer oauth-secret')
    return new Response('response-secret', { status: 404 })
  })
  const api = new AgentApi('https://server.invalid/prefix/', async () => 'oauth-secret')
  api.on('request', (request) => events.push(request))
  await assert.rejects(
    api.fetch('/api/v1/models?token=query-secret', { method: 'POST', body: '{"api_key":"body-secret"}' }),
    /POST https:\/\/server.invalid\/prefix\/api\/v1\/models: HTTP 404/,
  )
  const trace = api.diagnostics().httpRequests[0]
  assert.equal(trace.status, 404)
  assert.equal(trace.url, 'https://server.invalid/prefix/api/v1/models')
  assert.equal(trace.method, 'POST')
  assert.ok(trace.durationMs >= 0)
  assert.equal(events.length, 1)
  assert.equal(/oauth-secret|query-secret|response-secret|body-secret/.test(JSON.stringify(api.diagnostics())), false)
  assert.equal(diagnosticUrl('https://user:password@server.invalid/prefix?token=x#secret'), 'https://server.invalid/prefix')
})

test('diagnostic history is bounded and snapshots cannot mutate internal records', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }))
  const api = new AgentApi('https://server.invalid', async () => 'token')
  for (let i = 0; i < 105; i++) await api.fetch('/api/v1/models')
  const snapshot = api.diagnostics()
  assert.equal(snapshot.httpRequests.length, 100)
  assert.equal(snapshot.httpRequests[0].id, 6)
  snapshot.httpRequests[0].url = 'mutated'
  assert.equal(api.diagnostics().httpRequests[0].url, 'https://server.invalid/api/v1/models')
})

test('network failures produce a trace without exposing the underlying error text', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('sensitive detail')
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  await assert.rejects(api.fetch('/api/v1/models'), /GET https:\/\/server.invalid\/api\/v1\/models: network request failed/)
  assert.equal(api.diagnostics().httpRequests[0].status, null)
  assert.equal(JSON.stringify(api.diagnostics()).includes('sensitive detail'), false)
})

test('404s stay visible and never probe or fall back to the old config endpoint', async (t) => {
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    paths.push(new URL(url).pathname)
    return new Response(null, { status: 404 })
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  const resources = new ResourceSync({ profileDir: '/unused', api })
  const config = new ConfigSync({ api, userId: 'owner', deviceName: 'test', resources, keys: { get: () => null, set: async () => {} } })
  await config.refresh()
  assert.deepEqual(paths.sort(), ['/api/v1/connectors', '/api/v1/experts', '/api/v1/models', '/api/v1/rules', '/api/v1/skills'])
  assert.equal(config.status().state, 'error')
  assert.match(config.status().error!, /https:\/\/server.invalid\/api\/v1\/models: HTTP 404/)
  assert.equal(config.diagnostics().httpRequests.length, 5)
  config.stop()
})
