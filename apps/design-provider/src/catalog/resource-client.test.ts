import assert from 'node:assert/strict'
import test from 'node:test'
import type { DesignResourcesConfig } from '@monkeyai/protocol'
import { createResourceClient, DESIGN_NOT_CONFIGURED, DesignResourceError, type ResourceTransport } from './resource-client.ts'

const digest = (seed: string) => `sha256:${seed.repeat(64).slice(0, 64)}`
const base = 'https://hub.example.com/api/design'
const local = 'https://demo.example.com/api/v1/design-resources'
const revision = 'a'.repeat(64)

function config(overrides: Partial<DesignResourcesConfig> = {}): DesignResourcesConfig {
  return {
    schema_version: 1,
    publisher_id: 'pub-1',
    respub: { base_url: base },
    monkeyai: {
      base_url: local,
      available: true,
      snapshot: { publisher_id: 'pub-1', release_id: 'rel-1', schema_version: 1, digest_schema: 'design-content-v1' },
    },
    ...overrides,
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ code: 0, message: '', data }), { status, headers: { 'content-type': 'application/json' } })
}

interface Recorder {
  transport: ResourceTransport
  calls: { kind: string; url: string; init?: RequestInit }[]
  tokens: { target: string; refresh?: boolean }[]
}

function recorder(options: {
  config?: DesignResourcesConfig
  remote?: (url: string, init?: RequestInit) => Response | Promise<Response>
  monkeyAI?: (path: string, init?: RequestInit) => Response | Promise<Response>
  token?: () => Response | Promise<Response>
} = {}): Recorder {
  const calls: Recorder['calls'] = []
  const tokens: Recorder['tokens'] = []
  return {
    calls,
    tokens,
    transport: {
      config: async () => options.config ?? config(),
      async token(target, refresh) {
        tokens.push({ target, refresh })
        const response = await (options.token?.() ?? jsonResponse({ token: `t-${target}-${refresh ? 'r' : 'n'}`, expires_at: '2030-01-01T00:00:00Z' }))
        return response.json() as Promise<{ token: string; expires_at: string }>
      },
      async monkeyAI(path, init) {
        calls.push({ kind: 'monkeyai', url: path, init })
        return (await options.monkeyAI?.(path, init)) ?? jsonResponse({})
      },
      async remote(url, init) {
        calls.push({ kind: 'remote', url, init })
        return (await options.remote?.(url, init)) ?? jsonResponse({})
      },
    },
  }
}

const snapshotBody = { publisher_id: 'pub-1', revision, schema_version: 1, digest_schema: 'design-content-v1' }

test('snapshot 保留 base 的路径前缀并校验发布者', async () => {
  const rec = recorder({ remote: (url) => {
    assert.equal(url, `${base}/catalog/snapshot`)
    return jsonResponse(snapshotBody)
  } })
  const client = createResourceClient(rec.transport)
  const snapshot = await client.snapshot('respub')
  assert.equal(snapshot.revision, revision)
  assert.equal(snapshot.source.baseUrl, base)
  assert.equal(snapshot.source.publisherId, 'pub-1')
})

test('发布者不一致时报版本错误，不回退', async () => {
  const rec = recorder({ remote: () => jsonResponse({ ...snapshotBody, publisher_id: 'other' }) })
  await assert.rejects(createResourceClient(rec.transport).snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.code === 'resource_version_mismatch')
})

test('401 刷新一次 token 后重试，第二次仍 401 直接失败', async () => {
  let attempts = 0
  const rec = recorder({ remote: () => {
    attempts += 1
    return attempts === 1 ? new Response('', { status: 401 }) : jsonResponse(snapshotBody)
  } })
  const snapshot = await createResourceClient(rec.transport).snapshot('respub')
  assert.equal(snapshot.revision, revision)
  assert.deepEqual(rec.tokens.map((t) => t.refresh), [false, true])

  let always = 0
  const failing = recorder({ remote: () => { always += 1; return new Response('', { status: 401 }) } })
  await assert.rejects(createResourceClient(failing.transport).snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.code === 'unauthorized')
  assert.equal(always, 2)
})

test('403 不刷新、不重试', async () => {
  let attempts = 0
  const rec = recorder({ remote: () => { attempts += 1; return new Response('', { status: 403 }) } })
  await assert.rejects(createResourceClient(rec.transport).snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.code === 'forbidden')
  assert.equal(attempts, 1)
  assert.equal(rec.tokens.length, 1)
})

test('HTML 响应不会被当成空目录', async () => {
  const rec = recorder({ remote: () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }) })
  await assert.rejects(createResourceClient(rec.transport).snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.code === 'invalid_response')
})

test('列表参数按服务端字段原样传递，并固定 snapshot 与 publisher', async () => {
  const rec = recorder({ remote: (url) => {
    if (url.endsWith('/catalog/snapshot')) return jsonResponse(snapshotBody)
    const parsed = new URL(url)
    assert.equal(parsed.pathname, '/api/design/catalog/templates')
    assert.equal(parsed.searchParams.get('snapshot'), `current:${revision}`)
    assert.equal(parsed.searchParams.get('publisher_id'), 'pub-1')
    assert.equal(parsed.searchParams.get('page_size'), '20')
    assert.equal(parsed.searchParams.get('template_kind'), 'bundle')
    return jsonResponse({ items: [{
      id: 'linear.app', name: 'Linear', description: '', content_digest: digest('b'), asset_snapshot_id: `current:${revision}`,
      template_kind: 'bundle', downloadable: true, preview_url: `${base}/catalog/previews/linear.app/x.png`,
    }], total: 1, page: 1, page_size: 20, total_pages: 1, asset_snapshot_id: `current:${revision}` })
  } })
  const items = await createResourceClient(rec.transport).list('respub', 'template', { pageSize: 20, templateKind: 'bundle' })
  assert.equal(items.length, 1)
  assert.equal(items[0]?.ref.publisherId, 'pub-1')
  assert.equal(items[0]?.downloadable, true)
  assert.equal(items[0]?.previewUrl, `${base}/catalog/previews/linear.app/x.png`)
})

test('asset_snapshot_id 与请求快照不符时报版本错误', async () => {
  const rec = recorder({ remote: (url) => {
    if (url.endsWith('/catalog/snapshot')) return jsonResponse(snapshotBody)
    return jsonResponse({ items: [{ id: 'x', name: 'x', content_digest: digest('c'), asset_snapshot_id: 'current:deadbeef' }] })
  } })
  await assert.rejects(createResourceClient(rec.transport).list('respub', 'template'), (error: unknown) => error instanceof DesignResourceError && error.code === 'resource_version_mismatch')
})

test('本地来源经 runtime 桥接，不直接访问服务器', async () => {
  const rec = recorder({
    remote: () => jsonResponse(snapshotBody),
    monkeyAI: (path) => {
      assert.ok(path.startsWith('/catalog/snapshot'))
      return jsonResponse({ publisher_id: 'pub-1', release_id: 'rel-1', schema_version: 1, digest_schema: 'design-content-v1' })
    },
  })
  const snapshot = await createResourceClient(rec.transport).snapshot('monkeyai')
  assert.equal(snapshot.releaseId, 'rel-1')
  assert.equal(rec.calls.filter((call) => call.kind === 'remote').length, 0)
})

test('下载地址必须位于配置 base 之下', async () => {
  const rec = recorder({ remote: (url) => {
    if (url.includes('/catalog/snapshot')) return jsonResponse(snapshotBody)
    if (url.includes('/catalog/templates/evil')) {
      return jsonResponse({ id: 'evil', content_digest: digest('d'), asset_snapshot_id: `current:${revision}`, downloadable: true, download: { url: 'https://evil.example.com/x.zip' } })
    }
    return new Response('', { status: 404 })
  } })
  const client = createResourceClient(rec.transport)
  await assert.rejects(client.download('respub', { kind: 'template', id: 'evil', version: `current:${revision}`, digest: digest('d'), publisherId: 'pub-1' }), (error: unknown) => error instanceof DesignResourceError && error.code === 'invalid_argument')
})

test('媒体 URL 只带一个 token，并保留 snapshot 与 publisher', async () => {
  const rec = recorder({ remote: () => jsonResponse(snapshotBody) })
  const client = createResourceClient(rec.transport)
  const { url } = await client.media('respub', { kind: 'template', id: 'linear.app', version: `current:${revision}`, digest: digest('e') }, 'cover.png')
  const parsed = new URL(url)
  assert.equal(parsed.searchParams.getAll('token').length, 1)
  assert.equal(parsed.searchParams.get('snapshot'), `current:${revision}`)
  assert.equal(parsed.searchParams.get('publisher_id'), 'pub-1')
  assert.equal(parsed.pathname, '/api/design/catalog/previews/linear.app/cover.png')
})

test('taxonomy 空数组保持数组，不返回 null', async () => {
  const rec = recorder({ remote: (url) => url.endsWith('/catalog/snapshot') ? jsonResponse(snapshotBody) : jsonResponse({ modes: [], categories: [], mode_categories: [], resource_categories: [] }) })
  const taxonomy = await createResourceClient(rec.transport).taxonomy('respub')
  assert.deepEqual(taxonomy.modes, [])
  assert.deepEqual(taxonomy.categories, [])
})

test('respub 不可用时按同摘要回退到本地，401/403/409 不回退', async () => {
  const localSnapshot = { publisher_id: 'pub-1', release_id: 'rel-1', schema_version: 1, digest_schema: 'design-content-v1' }
  const rec = recorder({
    config: config(),
    remote: (url) => url.endsWith('/catalog/snapshot') ? jsonResponse(snapshotBody) : new Response('', { status: 503 }),
    monkeyAI: (path) => {
      if (path.startsWith('/catalog/snapshot')) return jsonResponse(localSnapshot)
      assert.ok(path.startsWith('/catalog/templates/linear.app'), path)
      return jsonResponse({ id: 'linear.app', name: 'Linear', description: '', content_digest: digest('b'), asset_snapshot_id: 'release:rel-1' })
    },
  })
  const client = createResourceClient(rec.transport)
  const detail = await client.detail('respub', 'template', 'linear.app', digest('b'))
  assert.equal(detail.ref.version, 'release:rel-1')
  assert.equal(detail.ref.publisherId, 'pub-1')

  for (const status of [401, 403, 409]) {
    const blocked = recorder({
      config: config(),
      remote: (url) => url.endsWith('/catalog/snapshot') ? jsonResponse(snapshotBody) : new Response('', { status }),
      monkeyAI: () => { throw new Error('fallback must not happen') },
    })
    await assert.rejects(createResourceClient(blocked.transport).detail('respub', 'template', 'linear.app', digest('b')))
  }
})

test('没有可用来源时不发任何请求，直接返回 design_not_configured', async () => {
  const rec = recorder({
    config: config({ respub: null, monkeyai: { base_url: 'https://demo.example.com/api/v1/design-resources', available: false, snapshot: null } }),
  })
  const client = createResourceClient(rec.transport)
  assert.deepEqual(await client.available(), { respub: false, monkeyai: false })
  // 本地 base 仍存在但快照未导入：不能向桥接发 snapshot 请求
  await assert.rejects(client.snapshot('monkeyai'), (error: unknown) => error instanceof DesignResourceError && error.message === DESIGN_NOT_CONFIGURED)
  await assert.rejects(client.snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.message === DESIGN_NOT_CONFIGURED)
  assert.deepEqual(rec.calls, [], 'unavailable sources must not be requested')
  assert.deepEqual(rec.tokens, [])
})

test('respub 未配置但本地可用时，available 只报本地', async () => {
  const rec = recorder({
    config: config({ respub: null }),
    monkeyAI: (path) => path.startsWith('/catalog/snapshot')
      ? jsonResponse({ publisher_id: 'pub-1', release_id: 'rel-1', schema_version: 1, digest_schema: 'design-content-v1' })
      : jsonResponse({ items: [] }),
  })
  const client = createResourceClient(rec.transport)
  assert.deepEqual(await client.available(), { respub: false, monkeyai: true })
  const snapshot = await client.snapshot('monkeyai')
  assert.equal(snapshot.releaseId, 'rel-1')
  assert.equal(rec.calls.length, 1)
})
