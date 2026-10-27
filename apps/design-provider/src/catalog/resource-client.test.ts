import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { storedZip } from '../../test/resource-fixtures.ts'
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

/** 测试里云端 base 固定为 `base`，与内置常量解耦。 */
function createClient(transport: ResourceTransport, options: { now?(): number; note?(line: string): void } = {}) {
  return createResourceClient(transport, { respubBaseUrl: base, ...options })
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

for (const wrapped of [true, false]) test(`云端空分类及 null 色板从原包 metadata.json 补齐，包装目录=${wrapped}`, async () => {
  const path = wrapped ? 'design-system-airbnb/metadata.json' : 'metadata.json'
  const metadata = JSON.stringify({ category: 'E-Commerce & Retail', colors: ['#ffffff', '#222222', '#ff385c'], capabilities: ['components'] })
  let downloads = 0
  let corrupt = true
  const summary = { id: 'airbnb', name: 'Airbnb', category: '', colors: null, capabilities: [], content_digest: digest('b') }
  const rec = recorder({ remote: url => {
    const parsed = new URL(url)
    if (parsed.pathname.endsWith('/snapshot')) return jsonResponse(snapshotBody)
    if (parsed.pathname.endsWith('/package.zip')) {
      downloads++
      return new Response(new Uint8Array(storedZip({ [path]: metadata })), { headers: { 'content-type': 'application/zip' } })
    }
    if (parsed.pathname.endsWith('/airbnb')) return jsonResponse({ ...summary, metadata: { file_roles: { [path]: 'source' } }, download_url: base + '/package.zip', files: [{ path, sha256: corrupt ? digest('0') : 'sha256:' + createHash('sha256').update(metadata).digest('hex'), size: Buffer.byteLength(metadata), mime: 'application/json' }] })
    return jsonResponse({ items: [summary] })
  } })
  const client = createClient(rec.transport)
  await assert.rejects(client.list('respub', 'design-system'), error => error instanceof DesignResourceError && error.code === 'resource_version_mismatch')
  corrupt = false
  const items = await client.list('respub', 'design-system')
  assert.equal(items[0]?.category, 'E-Commerce & Retail')
  assert.deepEqual(items[0]?.colors, ['#ffffff', '#222222', '#ff385c'])
  assert.deepEqual(items[0]?.capabilities, ['components'])
  await client.list('respub', 'design-system')
  assert.equal(downloads, 2, '损坏包不可缓存，成功后重复打开无需再下载')
})

test('snapshot 保留 base 的路径前缀并校验发布者', async () => {
  const rec = recorder({ remote: (url) => {
    assert.equal(url, `${base}/catalog/snapshot`)
    return jsonResponse(snapshotBody)
  } })
  const client = createClient(rec.transport)
  const snapshot = await client.snapshot('respub')
  assert.equal(snapshot.revision, revision)
  assert.equal(snapshot.source.baseUrl, base)
  assert.equal(snapshot.source.publisherId, 'pub-1')
})

test('本地快照发布者与 config 不一致时报版本错误', async () => {
  const rec = recorder({
    config: config({ respub: null }),
    monkeyAI: () => jsonResponse({ publisher_id: 'other', release_id: 'rel-1', schema_version: 1, digest_schema: 'design-content-v1' }),
  })
  await assert.rejects(createClient(rec.transport).snapshot('monkeyai'), (error: unknown) => error instanceof DesignResourceError && error.code === 'resource_version_mismatch')
})

test('云端发布者以快照响应为准，不再要求与 config 一致', async () => {
  const rec = recorder({ config: config({ publisher_id: 'another' }), remote: () => jsonResponse({ ...snapshotBody, publisher_id: 'hub-pub' }) })
  const snapshot = await createClient(rec.transport).snapshot('respub')
  assert.equal(snapshot.source.publisherId, 'hub-pub')
})

test('401 刷新一次 token 后重试，第二次仍 401 直接失败', async () => {
  let attempts = 0
  const rec = recorder({ remote: () => {
    attempts += 1
    return attempts === 1 ? new Response('', { status: 401 }) : jsonResponse(snapshotBody)
  } })
  const snapshot = await createClient(rec.transport).snapshot('respub')
  assert.equal(snapshot.revision, revision)
  assert.deepEqual(rec.tokens.map((t) => t.refresh), [false, true])

  let always = 0
  const failing = recorder({ remote: () => { always += 1; return new Response('', { status: 401 }) } })
  await assert.rejects(createClient(failing.transport).snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.code === 'unauthorized')
  assert.equal(always, 2)
})

test('403 不刷新、不重试', async () => {
  let attempts = 0
  const rec = recorder({ remote: () => { attempts += 1; return new Response('', { status: 403 }) } })
  await assert.rejects(createClient(rec.transport).snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.code === 'forbidden')
  assert.equal(attempts, 1)
  assert.equal(rec.tokens.length, 1)
})

test('HTML 响应不会被当成空目录', async () => {
  const rec = recorder({ remote: () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }) })
  await assert.rejects(createClient(rec.transport).snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.code === 'invalid_response')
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
  const items = await createClient(rec.transport).list('respub', 'template', { pageSize: 20, templateKind: 'bundle' })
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
  await assert.rejects(createClient(rec.transport).list('respub', 'template'), (error: unknown) => error instanceof DesignResourceError && error.code === 'resource_version_mismatch')
})

test('本地来源经 runtime 桥接，不直接访问服务器', async () => {
  const rec = recorder({
    remote: () => jsonResponse(snapshotBody),
    monkeyAI: (path) => {
      assert.ok(path.startsWith('/catalog/snapshot'))
      return jsonResponse({ publisher_id: 'pub-1', release_id: 'rel-1', schema_version: 1, digest_schema: 'design-content-v1' })
    },
  })
  const snapshot = await createClient(rec.transport).snapshot('monkeyai')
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
  const client = createClient(rec.transport)
  await assert.rejects(client.download('respub', { kind: 'template', id: 'evil', version: `current:${revision}`, digest: digest('d'), publisherId: 'pub-1' }), (error: unknown) => error instanceof DesignResourceError && error.code === 'invalid_argument')
})

test('媒体 URL 只带一个 token，并保留 snapshot 与 publisher', async () => {
  const rec = recorder({ remote: () => jsonResponse(snapshotBody) })
  const client = createClient(rec.transport)
  const { url } = await client.media('respub', { kind: 'template', id: 'linear.app', version: `current:${revision}`, digest: digest('e') }, 'cover.png')
  const parsed = new URL(url)
  assert.equal(parsed.searchParams.getAll('token').length, 1)
  assert.equal(parsed.searchParams.get('snapshot'), `current:${revision}`)
  assert.equal(parsed.searchParams.get('publisher_id'), 'pub-1')
  assert.equal(parsed.pathname, '/api/design/catalog/previews/linear.app/cover.png')
})

test('taxonomy 空数组保持数组，不返回 null', async () => {
  const rec = recorder({ remote: (url) => url.endsWith('/catalog/snapshot') ? jsonResponse(snapshotBody) : jsonResponse({ modes: [], categories: [], mode_categories: [], resource_categories: [] }) })
  const taxonomy = await createClient(rec.transport).taxonomy('respub')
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
  const client = createClient(rec.transport)
  const detail = await client.detail('respub', 'template', 'linear.app', digest('b'))
  assert.equal(detail.ref.version, 'release:rel-1')
  assert.equal(detail.ref.publisherId, 'pub-1')

  for (const status of [401, 403, 409]) {
    const blocked = recorder({
      config: config(),
      remote: (url) => url.endsWith('/catalog/snapshot') ? jsonResponse(snapshotBody) : new Response('', { status }),
      monkeyAI: () => { throw new Error('fallback must not happen') },
    })
    await assert.rejects(createClient(blocked.transport).detail('respub', 'template', 'linear.app', digest('b')))
  }
})

test('云端探测失败且本地不可用时，本地发请求被拒并返回 design_not_configured', async () => {
  const rec = recorder({
    // 云端 503：可回退
    remote: () => new Response('', { status: 503 }),
    config: config({ respub: null, monkeyai: { base_url: 'https://demo.example.com/api/v1/design-resources', available: false, snapshot: null } }),
  })
  const client = createClient(rec.transport)
  assert.deepEqual(await client.available(), { respub: false, monkeyai: false })
  // 探测失败后云端不再发请求
  const before = rec.calls.filter(call => call.kind === 'remote').length
  await assert.rejects(client.snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.message === DESIGN_NOT_CONFIGURED)
  assert.equal(rec.calls.filter(call => call.kind === 'remote').length, before)
  // 本地快照未导入：不向桥接发请求
  await assert.rejects(client.snapshot('monkeyai'), (error: unknown) => error instanceof DesignResourceError && error.message === DESIGN_NOT_CONFIGURED)
  assert.deepEqual(rec.calls.filter(call => call.kind === 'monkeyai'), [])
})

test('云端探测失败后按退避自动重试，恢复后重新使用 hub', async () => {
  let now = 1_000
  let probes = 0
  const notes: string[] = []
  const rec = recorder({
    config: config({ respub: null, monkeyai: { base_url: local, available: false, snapshot: null } }),
    remote: () => jsonResponse(snapshotBody),
    token: () => {
      probes += 1
      if (probes === 1) throw new Error('design_unavailable')
      return jsonResponse({ token: 't', expires_at: '2030-01-01T00:00:00Z' })
    },
  })
  const client = createClient(rec.transport, { now: () => now, note: line => notes.push(line) })
  assert.deepEqual(await client.available(), { respub: false, monkeyai: false })
  assert.equal(probes, 1)
  assert.match(notes.join('\n'), /retry in 2s/)
  // 退避未到期：不重复探测，直接复用上一次的结论
  now += 1_999
  assert.deepEqual(await client.available(), { respub: false, monkeyai: false })
  assert.equal(probes, 1)
  // 到期后自动重试签发 token；恢复成功就重新使用 hub
  now += 1
  assert.deepEqual(await client.available(), { respub: true, monkeyai: false })
  assert.equal(probes, 2)
  assert.match(notes.join('\n'), /respub probe recovered after 1 failure/)
})

test('云端持续失败时退避递增并封顶一分钟', async () => {
  let now = 0
  let probes = 0
  const notes: string[] = []
  const rec = recorder({
    config: config({ respub: null, monkeyai: { base_url: local, available: false, snapshot: null } }),
    token: () => { probes += 1; throw new Error('design_unavailable') },
  })
  const client = createClient(rec.transport, { now: () => now, note: line => notes.push(line) })
  const delays = [2, 4, 8, 16, 32, 60, 60]
  for (const seconds of delays) {
    await client.available()
    now += seconds * 1_000
  }
  assert.equal(probes, delays.length)
  // 只看 respub 那行：取不到 token 时还会探测一次匿名公开目录，它有自己独立的退避日志。
  const retries = notes.filter(line => line.includes('respub unavailable')).flatMap(line => /retry in (\d+)s/.exec(line)?.[1] ?? [])
  assert.deepEqual(retries, delays.map(String))
})

test('账号切换后 reset 丢弃 token、config、快照与探测结论，下次用新身份重新取源', async () => {
  const rec = recorder({ remote: (url) => jsonResponse(url.endsWith('/catalog/snapshot') ? snapshotBody : { items: [] }) })
  const resets: string[] = []
  const client = createClient({ ...rec.transport, reset: () => resets.push('transport') })
  assert.deepEqual(await client.available(), { respub: true, monkeyai: false })
  assert.equal(rec.tokens.length, 1)
  const before = rec.calls.filter(call => call.kind === 'remote').length
  // 快照已缓存：重复读取不再请求 hub
  await client.snapshot('respub')
  assert.equal(rec.calls.filter(call => call.kind === 'remote').length, before)

  client.reset?.()
  assert.deepEqual(resets, ['transport'])
  // 探测结论与快照都清了：下次取源重新签发 token 并重新探测 hub
  assert.deepEqual(await client.available(), { respub: true, monkeyai: false })
  assert.equal(rec.tokens.length, 2)
  assert.equal(rec.calls.filter(call => call.kind === 'remote').length, before + 1)
})

test('账号切换后 reset 也清掉退避冷却，立即用新身份重试', async () => {
  let now = 0
  let probes = 0
  const rec = recorder({
    config: config({ respub: null, monkeyai: { base_url: local, available: false, snapshot: null } }),
    token: () => { probes += 1; throw new Error('design_unavailable') },
  })
  const client = createClient(rec.transport, { now: () => now })
  await client.available()
  assert.equal(probes, 1)
  client.reset?.()
  // 冷却期本来还没到（2 秒），reset 后应立刻重新探测
  await client.available()
  assert.equal(probes, 2)
})

test('切换账号时在途的旧身份探测结果不回填缓存', async () => {
  let release: (() => void) | undefined
  const gate = new Promise<void>((resolve) => { release = resolve })
  const rec = recorder({
    remote: async (url) => {
      if (url.endsWith('/catalog/snapshot')) { await gate; return jsonResponse(snapshotBody) }
      return jsonResponse({ items: [] })
    },
  })
  const client = createClient(rec.transport)
  const probing = client.available()
  // 等旧身份真的发出探测请求后再切换账号
  while (rec.tokens.length === 0) await new Promise(resolve => setTimeout(resolve, 1))
  client.reset?.()
  release?.()
  assert.deepEqual(await probing, { respub: true, monkeyai: false })
  // 作废的探测不写结论：按新身份重新签发 token 并重新探测
  assert.equal(rec.tokens.length, 2)
  assert.equal(rec.calls.filter(call => call.kind === 'remote' && call.url.endsWith('/catalog/snapshot')).length, 2)
})

test('云端不可用但本地快照可用时，回退到本地', async () => {
  const rec = recorder({
    remote: () => new Response('', { status: 503 }),
    config: config({ respub: null }),
    monkeyAI: (path) => path.startsWith('/catalog/snapshot')
      ? jsonResponse({ publisher_id: 'pub-1', release_id: 'rel-1', schema_version: 1, digest_schema: 'design-content-v1' })
      : jsonResponse({ items: [] }),
  })
  const client = createClient(rec.transport)
  assert.deepEqual(await client.available(), { respub: false, monkeyai: true })
  const snapshot = await client.snapshot('monkeyai')
  assert.equal(snapshot.releaseId, 'rel-1')
  assert.equal(rec.calls.filter(call => call.kind === 'monkeyai').length, 1)
})

test('hub 拒收 token 时改用服务端目录，未登录仍上抛', async () => {
  // 自建服务端或换部署后，内置 hub 不认这把 token：这不算用户没登录，改用服务端自己的目录。
  for (const status of [401, 403]) {
    const rec = recorder({
      config: config({ respub: null }),
      remote: () => new Response('', { status }),
      monkeyAI: (path) => path.startsWith('/catalog/snapshot')
        ? jsonResponse({ publisher_id: 'pub-1', release_id: 'rel-1', schema_version: 1, digest_schema: 'design-content-v1' })
        : jsonResponse({ items: [] }),
    })
    const client = createClient(rec.transport)
    assert.deepEqual(await client.available(), { respub: false, monkeyai: true }, `hub HTTP ${status}`)
    // 探测失败后云端不再发请求
    const before = rec.calls.filter(call => call.kind === 'remote').length
    await assert.rejects(client.snapshot('respub'), (error: unknown) => error instanceof DesignResourceError && error.message === DESIGN_NOT_CONFIGURED)
    assert.equal(rec.calls.filter(call => call.kind === 'remote').length, before)
  }

  const login = recorder({ token: () => { throw new Error('design_unauthorized') } })
  await assert.rejects(createClient(login.transport).available(), /design_unauthorized/)
  assert.equal(login.calls.filter(call => call.kind === 'monkeyai').length, 0)
})

for (const source of ['respub', 'monkeyai'] as const) {
  test(`${source} 系统列表也补全色板和分类，不只修复匿名目录`, async () => {
    const summary = { id: 'airbnb', name: 'Airbnb', content_digest: digest('b') }
    let details = 0
    const respond = (url: string) => {
      const parsed = new URL(url, base)
      if (parsed.pathname.endsWith('/snapshot')) return jsonResponse(source === 'respub' ? snapshotBody : config().monkeyai.snapshot)
      if (parsed.pathname.endsWith('/airbnb')) {
        details += 1
        assert.equal(parsed.searchParams.get('content_digest'), digest('b'))
        return jsonResponse({ ...summary, metadata: { category: 'E-Commerce & Retail', colors: ['#ffffff', '#222222'], capabilities: ['components'] } })
      }
      return jsonResponse({ items: [summary] })
    }
    const rec = recorder({ remote: respond, monkeyAI: respond })
    const client = createClient(rec.transport)
    const items = await client.list(source, 'design-system')
    assert.equal(items[0]?.category, 'E-Commerce & Retail')
    assert.deepEqual(items[0]?.colors, ['#ffffff', '#222222'])
    assert.deepEqual(items[0]?.capabilities, ['components'])
    await client.list(source, 'design-system')
    assert.equal(details, 1)
  })
}
