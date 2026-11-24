/**
 * [INPUT]: 依赖资源客户端与假传输（config/token/remote）。
 * [OUTPUT]: 验证拿不到 hub 凭据时改走匿名公开目录：慢超时后的并发重试与拒绝原因、授权变化后恢复、无鉴权请求、摘要归一、快照身份反推、无后缀风格静图、系统展示数据补全和缓存、空 taxonomy 与地址信任。
 * [POS]: 匿名来源降级链路的回归；只覆盖本客户端行为，不访问真实网络。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { DesignResourcesConfig } from '@monkeyai/protocol'
import { createResourceClient, type ResourceTransport } from './resource-client.ts'

const hubBase = 'https://hub.example.com/api/design'
const anonBase = 'https://design-prompt.example.com/openapi/v1'
const local = 'https://demo.example.com/api/v1/design-resources'
const revision = 'a'.repeat(64)
const bareDigest = 'c'.repeat(64)
const assetSnapshotId = `asset-snapshot:${'b'.repeat(64)}`

function config(overrides: Partial<DesignResourcesConfig> = {}): DesignResourcesConfig {
  return {
    schema_version: 1,
    publisher_id: 'pub-1',
    respub: { base_url: hubBase },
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
  calls: { kind: 'remote' | 'monkeyai'; url: string; authorization: string | null }[]
  tokens: { target: string; refresh?: boolean }[]
}

function recorder(options: {
  config?: DesignResourcesConfig
  token?: () => Promise<{ token: string; expires_at: string }>
  remote?: (url: string, headers: Headers) => Response | Promise<Response>
} = {}): Recorder {
  const calls: Recorder['calls'] = []
  const tokens: Recorder['tokens'] = []
  const record = (kind: 'remote' | 'monkeyai', url: string, init?: RequestInit) => {
    calls.push({ kind, url, authorization: new Headers(init?.headers).get('authorization') })
  }
  return {
    calls,
    tokens,
    transport: {
      config: async () => options.config ?? config(),
      async token(target, refresh) {
        tokens.push({ target, refresh })
        if (options.token) return options.token()
        return { token: `t-${target}`, expires_at: '2030-01-01T00:00:00Z' }
      },
      async monkeyAI(path, init) {
        record('monkeyai', path, init)
        return jsonResponse({})
      },
      async remote(url, init) {
        record('remote', url, init)
        return (await options.remote?.(url, new Headers(init?.headers))) ?? jsonResponse({})
      },
    },
  }
}

function createClient(transport: ResourceTransport, options: { now?(): number; note?(line: string): void } = {}) {
  return createResourceClient(transport, { respubBaseUrl: hubBase, ohmyinspireBaseUrl: anonBase, ...options })
}

function anonymousHandlers() {
  return (url: string) => {
    // 快照探测与列表走同一个端点，只是分页参数不同
    if (url.startsWith(`${anonBase}/catalog/templates`)) return jsonResponse({ items: [], asset_snapshot_id: assetSnapshotId, total: 0 })
    throw new Error(`unexpected anonymous request: ${url}`)
  }
}

test('token 签发失败时改走匿名公开目录，请求不带任何凭据', async () => {
  const notes: string[] = []
  const rec = recorder({
    token: async () => { throw Object.assign(new Error('Invalid request'), { data: { reason: 'design_unauthorized' } }) },
    remote: (url, headers) => {
      if (url === `${hubBase}/catalog/snapshot`) throw new Error('hub 不应在没有 token 时被请求')
      assert.equal(headers.get('authorization'), null)
      return anonymousHandlers()(url)
    },
  })
  const client = createClient(rec.transport, { note: line => notes.push(line) })
  assert.deepEqual(await client.available(), { respub: false, ohmyinspire: true, monkeyai: false })
  assert.equal(rec.tokens.length, 1)
  assert.equal(rec.calls.every(call => call.authorization === null), true)
  assert.match(notes.join('\n'), /anonymous|凭据|credentials|unauthorized/i)
})

test('服务端缺签发配置（design_unavailable）也属于拿不到 token，同样转匿名目录', async () => {
  // 线上真实码：runtime 回 {"error":{"code":"unavailable"}}，客户端包装成 design_unavailable。
  const notes: string[] = []
  const rec = recorder({
    token: async () => { throw Object.assign(new Error('Invalid request'), { data: { reason: 'design_unavailable' } }) },
    remote: (url) => {
      if (url === `${hubBase}/catalog/snapshot`) throw new Error('hub 不应在没有 token 时被请求')
      return anonymousHandlers()(url)
    },
  })
  const client = createClient(rec.transport, { note: line => notes.push(line) })
  assert.deepEqual(await client.available(), { respub: false, ohmyinspire: true, monkeyai: false })
  assert.match(notes.join('\n'), /trying the anonymous public catalog/)
  assert.match(notes.join('\n'), /design_unavailable/)
})

for (const reason of ['design_unauthorized', 'design_forbidden']) {
  test(`匿名目录超时后，并发与退避重试保留 ${reason}，到期后可恢复`, async () => {
    let now = 0
    let denied = true
    let configs = 0
    const failure = Object.assign(new Error('Invalid request'), { data: { reason } })
    const rec = recorder({
      token: async () => {
        if (denied) throw failure
        return { token: 'ok', expires_at: '2030-01-01T00:00:00Z' }
      },
      remote: url => {
        if (url.startsWith(anonBase)) { now += 10_000; throw new Error('Connect Timeout Error') }
        return jsonResponse({ publisher_id: 'hub', revision, schema_version: 1, digest_schema: 'design-content-v1' })
      },
    })
    const client = createClient({ ...rec.transport, config: async () => { configs++; return config() } }, { now: () => now })
    const rejects = () => assert.rejects(client.available(), error => error === failure)
    await Promise.all([rejects(), rejects()])
    now += 1999
    await rejects()
    assert.equal(rec.tokens.length, 1)
    assert.equal(rec.calls.length, 1)
    assert.equal(configs, 0)
    denied = false
    now++
    assert.deepEqual(await client.available(), { respub: true, monkeyai: false })
    assert.equal(rec.tokens.length, 2)
  })
}

test('云端目录已就绪后签发被拒，保留原因且下次重新选择来源', async () => {
  let revoked = false
  const rec = recorder({
    token: async () => {
      if (revoked) throw Object.assign(new Error('Invalid request'), { data: { reason: 'design_forbidden' } })
      return { token: 'ok', expires_at: '2030-01-01T00:00:00Z' }
    },
    remote: url => url.startsWith(hubBase)
      ? jsonResponse({ publisher_id: 'hub', revision, schema_version: 1, digest_schema: 'design-content-v1' })
      : anonymousHandlers()(url),
  })
  const client = createClient(rec.transport)
  assert.deepEqual(await client.available(), { respub: true, monkeyai: false })
  revoked = true
  await assert.rejects(client.list('respub', 'style'), /design_forbidden/)
  assert.deepEqual(await client.available(), { respub: false, ohmyinspire: true, monkeyai: false })
})

test('hub 明确回 401 时也转匿名公开目录', async () => {
  const rec = recorder({
    remote: (url, headers) => {
      if (url === `${hubBase}/catalog/snapshot`) {
        assert.ok(headers.get('authorization'))
        return new Response('', { status: 401 })
      }
      assert.equal(headers.get('authorization'), null)
      return anonymousHandlers()(url)
    },
  })
  const client = createClient(rec.transport)
  assert.deepEqual(await client.available(), { respub: false, ohmyinspire: true, monkeyai: false })
})

test('网络或 5xx 失败不碰匿名目录，仍按原顺序回服务端快照', async () => {
  const rec = recorder({
    remote: (url) => {
      assert.equal(url, `${hubBase}/catalog/snapshot`)
      return new Response('', { status: 503 })
    },
  })
  const client = createClient(rec.transport)
  assert.deepEqual(await client.available(), { respub: false, monkeyai: true })
  assert.equal(rec.calls.some(call => call.url.startsWith(anonBase)), false)
})

test('匿名目录列表把裸摘要归一化，并用 asset_snapshot_id 作为 ref.version', async () => {
  const rec = recorder({
    remote: (url) => {
      if (url.startsWith(`${anonBase}/catalog/templates?page=1&page_size=1`)) return jsonResponse({ items: [], asset_snapshot_id: assetSnapshotId })
      if (url.startsWith(`${anonBase}/catalog/templates`)) {
        return jsonResponse({
          items: [{
            id: 'linear.app',
            name: 'Linear',
            description: 'linear',
            content_digest: bareDigest,
            asset_snapshot_id: assetSnapshotId,
            preview_url: '/gpt-image-2/case630.webp',
            category: 'prototype',
          }],
          asset_snapshot_id: assetSnapshotId,
        })
      }
      throw new Error(`unexpected request: ${url}`)
    },
  })
  const client = createClient(rec.transport)
  const items = await client.list('ohmyinspire', 'template', { page: 1, pageSize: 20, mode: 'prototype' })
  assert.equal(items.length, 1)
  assert.equal(items[0]!.ref.digest, `sha256:${bareDigest}`)
  assert.equal(items[0]!.ref.version, assetSnapshotId)
  assert.equal(items[0]!.ref.publisherId, 'ohmyinspire')
  // 站点根相对路径必须补成绝对地址，否则画布无法做信任校验
  assert.equal(items[0]!.previewUrl, 'https://design-prompt.example.com/gpt-image-2/case630.webp')
  // 匿名目录没有 snapshot/publisher 参数
  const listCall = rec.calls.find(call => call.url.includes('/catalog/templates') && !call.url.includes('page_size=1'))!
  assert.doesNotMatch(listCall.url, /snapshot=|publisher_id=/)
})

test('匿名目录的预览视频不充当封面，静图和悬停视频分开', async () => {
  const poster = 'https://storage.baizhi.cloud/users/1/objects/poster/current'
  const video = 'https://storage.baizhi.cloud/users/1/objects/video/current'
  const rec = recorder({
    remote: (url) => {
      if (url.startsWith(`${anonBase}/catalog/templates?page=1&page_size=1`)) return jsonResponse({ items: [], asset_snapshot_id: assetSnapshotId })
      if (url.startsWith(`${anonBase}/catalog/templates`)) {
        return jsonResponse({
          items: [{
            id: 'ltx-video',
            name: 'LTX',
            content_digest: bareDigest,
            asset_snapshot_id: assetSnapshotId,
            preview: { type: 'video', path: 'preview.mp4' },
            preview_url: '/openapi/v1/catalog/previews/ltx-video/preview.mp4',
            card_preview: { type: 'video', poster_url: poster, video_url: video, width: 960, height: 700 },
          }, {
            id: 'html-deck',
            name: 'Deck',
            content_digest: bareDigest,
            asset_snapshot_id: assetSnapshotId,
            preview: { type: 'html', path: 'example.html' },
            preview_url: '/openapi/v1/catalog/previews/html-deck/example.html',
            card_preview: { poster_url: poster, video_url: video },
          }],
          asset_snapshot_id: assetSnapshotId,
        })
      }
      throw new Error(`unexpected request: ${url}`)
    },
  })
  const items = await createClient(rec.transport).list('ohmyinspire', 'template', { page: 1, pageSize: 20, mode: 'prototype' })
  assert.equal(items[0]!.previewUrl, poster)
  assert.equal(items[0]!.previewVideoUrl, video)
  assert.equal(items[1]!.previewUrl, poster)
  assert.equal(items[1]!.previewVideoUrl, video)
  assert.equal(items.some(item => item.previewUrl?.endsWith('.mp4') || item.previewUrl?.endsWith('.html')), false)
})

test('匿名目录的 taxonomy 直接返回空词表', async () => {
  const rec = recorder({ remote: () => { throw new Error('taxonomy 不应发起请求') } })
  const client = createClient(rec.transport)
  assert.deepEqual(await client.taxonomy('ohmyinspire'), { modes: [], categories: [], mode_categories: [], resource_categories: [] })
  assert.equal(rec.calls.length, 0)
})

test('匿名目录下载按详情给的相对地址取包，且不带 Authorization', async () => {
  const rec = recorder({
    remote: (url, headers) => {
      if (url.startsWith(`${anonBase}/catalog/templates?page=1&page_size=1`)) return jsonResponse({ items: [], asset_snapshot_id: assetSnapshotId })
      if (url.startsWith(`${anonBase}/catalog/templates/ltx-video?`)) {
        return jsonResponse({
          id: 'ltx-video',
          content_digest: bareDigest,
          asset_snapshot_id: assetSnapshotId,
          downloadable: true,
          download_url: '/openapi/v1/catalog/templates/ltx-video/download',
        })
      }
      if (url === 'https://design-prompt.example.com/openapi/v1/catalog/templates/ltx-video/download') {
        assert.equal(headers.get('authorization'), null)
        return new Response('PK\u0003\u0004', { status: 200, headers: { 'content-type': 'application/zip' } })
      }
      throw new Error(`unexpected request: ${url}`)
    },
  })
  const client = createClient(rec.transport)
  const archive = await client.download('ohmyinspire', { kind: 'template', id: 'ltx-video', version: assetSnapshotId, digest: `sha256:${bareDigest}` })
  assert.equal(archive.bytes.byteLength, 4)
})

test('匿名目录的媒体地址不需要 token，且只按 origin 放行', async () => {
  const rec = recorder({
    remote: (url) => {
      if (url === `${anonBase}/catalog/templates?page=1&page_size=1`) return jsonResponse({ items: [], asset_snapshot_id: assetSnapshotId })
      throw new Error(`unexpected request: ${url}`)
    },
  })
  const client = createClient(rec.transport)
  const preview = await client.mediaUrl('https://design-prompt.example.com/gpt-image-2/case630.webp')
  assert.equal(preview.url, 'https://design-prompt.example.com/gpt-image-2/case630.webp')
  assert.equal(preview.expiresAt, '')
  const cover = await client.mediaUrl('https://storage.baizhi.cloud/users/1/objects/abc/current')
  assert.equal(cover.url, 'https://storage.baizhi.cloud/users/1/objects/abc/current')
  assert.equal(await client.isTrustedUrl('https://design-prompt.example.com/gpt-image-2/case630.webp'), true)
  assert.equal(await client.isTrustedUrl('https://evil.example.com/gpt-image-2/case630.webp'), false)
  assert.equal(rec.tokens.length, 0)
})

test('账号切换后匿名探测结论一起作废', async () => {
  let anonymousCalls = 0
  const rec = recorder({
    token: async () => { throw new Error('design_unauthorized') },
    remote: (url) => {
      if (url === `${hubBase}/catalog/snapshot`) throw new Error('hub 不应在没有 token 时被请求')
      anonymousCalls += 1
      return anonymousHandlers()(url)
    },
  })
  const client = createClient(rec.transport)
  await client.available()
  assert.equal(anonymousCalls, 1)
  await client.available()
  assert.equal(anonymousCalls, 1, '探测结论应被复用')
  client.reset?.()
  await client.available()
  assert.equal(anonymousCalls, 2, 'reset 后必须重新探测匿名目录')
})

test('风格静图接受对象存储的无后缀地址，但不把视频和网页当图片', async () => {
  const image = 'https://storage.baizhi.cloud/users/1/objects/style/current'
  const previews = [
    { preview: { url: image, alt: 'Style' } },
    { preview_url: image + '?version=2' },
    { preview: { url: image, type: 'video' } },
    { preview: { url: image, type: 'html' } },
    { preview: { url: '/style/preview.mp4' } },
    { preview: { url: '/style/preview.html' } },
    { preview: { url: '/style/cover.webp?version=2' } },
  ]
  const rec = recorder({ remote: url => {
    if (url.includes('/catalog/templates')) return jsonResponse({ items: [], asset_snapshot_id: assetSnapshotId })
    return jsonResponse({ items: previews.map((preview, i) => ({ id: `style-${i}`, content_digest: bareDigest, ...preview })) })
  } })
  const items = await createClient(rec.transport).list('ohmyinspire', 'style')
  assert.equal(items[0]?.previewUrl, image)
  assert.equal(items[1]?.previewUrl, image + '?version=2')
  for (const item of items.slice(2, 6)) assert.equal(item.previewUrl, undefined)
  assert.equal(items[6]?.previewUrl, 'https://design-prompt.example.com/style/cover.webp?version=2')
})

test('匿名系统列表从详情 metadata 补全色板和分类，同快照复用并在 reset 后重读', async () => {
  let detailCalls = 0
  const summary = { id: 'airbnb', name: 'Airbnb', content_digest: bareDigest }
  const rec = recorder({ remote: url => {
    if (url.includes('/catalog/templates')) return jsonResponse({ items: [], asset_snapshot_id: assetSnapshotId })
    if (new URL(url).pathname.endsWith('/airbnb')) {
      detailCalls += 1
      return jsonResponse({ ...summary, metadata: { category: 'E-Commerce & Retail', colors: ['#ffffff', '#222222', 123], capabilities: ['components', false] } })
    }
    return jsonResponse({ items: [summary] })
  } })
  const client = createClient(rec.transport)
  const [first, concurrent] = await Promise.all([client.list('ohmyinspire', 'design-system'), client.list('ohmyinspire', 'design-system')])
  assert.equal(first[0]?.category, 'E-Commerce & Retail')
  assert.deepEqual(first[0]?.colors, ['#ffffff', '#222222'])
  assert.deepEqual(first[0]?.capabilities, ['components'])
  assert.deepEqual(first, concurrent)
  await client.list('ohmyinspire', 'design-system')
  assert.equal(detailCalls, 1)
  client.reset?.()
  await client.list('ohmyinspire', 'design-system')
  assert.equal(detailCalls, 2)
})

test('系统已有顶层色板和分类时不额外读详情，详情同样优先采用顶层字段', async () => {
  const value = { id: 'airbnb', content_digest: bareDigest, category: 'product', colors: ['#ffffff'], capabilities: ['design-tokens'], metadata: { category: 'other', colors: ['#000000'], capabilities: ['components'] } }
  let detailCalls = 0
  const rec = recorder({ remote: url => {
    if (url.includes('/catalog/templates')) return jsonResponse({ items: [], asset_snapshot_id: assetSnapshotId })
    if (new URL(url).pathname.endsWith('/airbnb')) { detailCalls += 1; return jsonResponse(value) }
    return jsonResponse({ items: [value] })
  } })
  const client = createClient(rec.transport)
  const items = await client.list('ohmyinspire', 'design-system')
  assert.equal(detailCalls, 0)
  const detail = await client.detail('ohmyinspire', 'design-system', 'airbnb')
  assert.equal(detail.category, 'product')
  assert.deepEqual(detail.colors, ['#ffffff'])
  assert.deepEqual(detail.capabilities, ['design-tokens'])
  assert.deepEqual(items[0]?.colors, detail.colors)
})

test('系统展示详情限制并发，失败不缓存且不忽略摘要不匹配', async () => {
  let active = 0
  let maxActive = 0
  let mismatch = true
  const summaries = Array.from({ length: 14 }, (_, i) => ({ id: `system-${i}`, content_digest: bareDigest }))
  const rec = recorder({ remote: async url => {
    if (url.includes('/catalog/templates')) return jsonResponse({ items: [], asset_snapshot_id: assetSnapshotId })
    const id = new URL(url).pathname.split('/').at(-1)!
    if (id.startsWith('system-')) {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise<void>(resolve => setImmediate(resolve))
      active -= 1
      return jsonResponse({ id, content_digest: mismatch ? 'd'.repeat(64) : bareDigest, metadata: { category: 'product', colors: ['#ffffff'] } })
    }
    return jsonResponse({ items: summaries })
  } })
  const client = createClient(rec.transport)
  await assert.rejects(client.list('ohmyinspire', 'design-system'), /resource_version_mismatch|设计资源内容已变化/)
  await new Promise<void>(resolve => setImmediate(resolve))
  mismatch = false
  const items = await client.list('ohmyinspire', 'design-system')
  assert.equal(items.length, 14)
  assert.ok(items.every(item => item.colors?.length === 1))
  assert.ok(maxActive <= 6)
})
