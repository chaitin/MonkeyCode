import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AgentApi, ApiError, Catalog, diagnosticUrl } from './api.ts'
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

test('paginated catalogs revalidate every page, including when the first page returns 304', async t => {
  const rows = Array.from({ length: 251 }, (_, i) => ({ id: String(i), name: 'skill' + i }))
  const requests: { page: number; etag: string | null }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const query = new URL(url).searchParams, page = Number(query.get('page'))
    assert.equal(query.get('page_size'), '100')
    const items = rows.slice((page - 1) * 100, page * 100), version = JSON.stringify(items)
    const etag = '"' + Buffer.from(version).toString('base64') + '"'
    const previous = new Headers(options.headers).get('if-none-match')
    requests.push({ page, etag: previous })
    return previous === etag ? new Response(null, { status: 304 }) : Response.json({ version, skills: items, total_count: rows.length, page, page_size: 100 }, { headers: { etag } })
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  type Document = { version: string; skills: typeof rows }
  const catalog = new Catalog<Document>(), validate = (value: unknown) => value as Document
  assert.equal(await catalog.refreshList(api, '/api/v1/skills', 'skills', validate), true)
  assert.deepEqual(catalog.value!.skills, rows)
  requests.length = 0
  rows[230] = { ...rows[230], name: 'Updated on the last page' }
  assert.equal(await catalog.refreshList(api, '/api/v1/skills', 'skills', validate), true)
  assert.deepEqual(requests.map(r => r.page).sort(), [1, 2, 3])
  assert.ok(requests.every(r => r.etag))
  assert.equal(catalog.value!.skills[230].name, rows[230].name)
  assert.equal(await catalog.refreshList(api, '/api/v1/skills', 'skills', validate), false)
})

test('failed or inconsistent later pages leave the complete previous catalog and page cache intact', async t => {
  const rows = Array.from({ length: 201 }, (_, i) => ({ id: String(i) }))
  let mode = 'initial'
  const headers: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const page = Number(new URL(url).searchParams.get('page'))
    if (page === 1) headers.push(new Headers(options.headers).get('if-none-match') ?? '')
    if (mode === 'failed' && page === 2) return new Response(null, { status: 503 })
    const skills = rows.slice((page - 1) * 100, page * 100)
    if (mode === 'duplicate' && page === 3) skills[0] = rows[0]
    return Response.json({ version: mode + page, skills, total_count: rows.length, page, page_size: 100 }, { headers: { etag: '"' + mode + page + '"' } })
  })
  const api = new AgentApi('https://server.invalid', async () => 'token')
  const catalog = new Catalog<{ version: string; skills: typeof rows }>()
  const refresh = () => catalog.refreshList(api, '/api/v1/skills', 'skills', value => value as NonNullable<typeof catalog.value>)
  await refresh()
  const original = catalog.value
  for (const next of ['failed', 'duplicate']) {
    mode = next
    await assert.rejects(refresh())
    assert.equal(catalog.value, original)
    assert.equal(headers.at(-1), '"initial1"')
  }
})
