import assert from 'node:assert/strict'
import test from 'node:test'
import { createHmac } from 'node:crypto'
import type { DesignResourcesConfig } from '@monkeyai/protocol'
import { readDesignDebugConfig, signRespubToken, normalizeDebugBase } from '../src/config.ts'
import { createDesignTransport, createDesignResourceClient } from '../src/catalog/transport.ts'

const base = 'https://hub.monkeycode-ai.com/api/design'
const secret = 'fixture-secret'

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { MONKEYAI_DESIGN_RESPUB_BASEURL: base, MONKEYAI_DESIGN_RESPUB_JWT_SECRET: secret, ...overrides }
}

function snapshotBody(publisher = 'pub-debug') {
  return { code: 0, message: '', data: { publisher_id: publisher, revision: 'a'.repeat(64), schema_version: 1, digest_schema: 'design-content-v1' } }
}

test('debug 配置只在允许且非 production 时读取', () => {
  assert.equal(readDesignDebugConfig({ allowed: false, env: env() }), null)
  assert.equal(readDesignDebugConfig({ allowed: true, env: env({ NODE_ENV: 'production' }) }), null)
  assert.equal(readDesignDebugConfig({ allowed: true, env: {} }), null)
  assert.equal(readDesignDebugConfig({ allowed: true, env: { MONKEYAI_DESIGN_RESPUB_JWT_SECRET: secret } }), null)
  assert.throws(() => readDesignDebugConfig({ allowed: true, env: { MONKEYAI_DESIGN_RESPUB_BASEURL: base } }), /JWT_SECRET is required/)
})

test('debug base 归一化尾斜杠并拒绝非法地址', () => {
  const config = readDesignDebugConfig({ allowed: true, env: env({ MONKEYAI_DESIGN_RESPUB_BASEURL: `${base}/` }) })!
  assert.equal(config.baseUrl, base)
  assert.equal(config.instanceId, 'debug-instance')
  assert.equal(config.clientId, 'debug-desktop')
  for (const invalid of ['', '/api/design', 'ftp://hub/api/design', 'https://hub', 'https://hub/', 'https://u:p@hub/api', 'https://hub/api?x=1', 'https://hub/api#f']) {
    assert.throws(() => normalizeDebugBase(invalid), /MONKEYAI_DESIGN_RESPUB_BASEURL/)
  }
  const legacy = readDesignDebugConfig({ allowed: true, env: { MONKEYAI_DESIGN_RESPUB_URL: base, MONKEYAI_DESIGN_RESPUB_JWT_SECRET: secret } })!
  assert.equal(legacy.baseUrl, base)
})

test('本地签发的 token 使用 HS256、respub-design audience 与 10 分钟有效期', () => {
  const config = readDesignDebugConfig({ allowed: true, env: env({ MONKEYAI_DESIGN_RESPUB_INSTANCE_ID: 'inst', MONKEYAI_DESIGN_RESPUB_CLIENT_ID: 'client' }) })!
  const now = Date.UTC(2026, 0, 2, 3, 4, 5)
  const signed = signRespubToken(config, now)
  const [header, payload, signature] = signed.token.split('.')
  assert.deepEqual(JSON.parse(Buffer.from(header!, 'base64url').toString('utf8')), { alg: 'HS256', typ: 'JWT' })
  const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8'))
  assert.deepEqual(claims, { iss: 'monkeyai', aud: 'respub-design', instance_id: 'inst', client_id: 'client', iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 600 })
  assert.equal(signature, createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url'))
  assert.equal(signed.expires_at, '2026-01-02T03:14:05Z')
})

test('debug 模式用配置的 base 直连 hub，respub token 本地签发', async () => {
  const config = readDesignDebugConfig({ allowed: true, env: env() })!
  const calls: { kind: string; value: string }[] = []
  const client = createDesignResourceClient({
    request: async <T>(method: string): Promise<T> => {
      calls.push({ kind: method, value: method })
      // 本地渠道仍来自服务端 config；debug 只替换云端。
      return {
        schema_version: 1,
        respub: null,
        monkeyai: { base_url: 'https://demo.example.com/api/v1/design-resources', available: true, snapshot: { publisher_id: 'pub-local', release_id: 'rel', schema_version: 1, digest_schema: 'design-content-v1' } },
      } as T
    },
    endpoint: () => ({ httpBase: 'http://127.0.0.1:1234', token: 'local' }),
    debug: config,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ kind: 'fetch', value: url })
      if (url.startsWith(base)) {
        assert.equal(url, `${base}/catalog/snapshot`)
        assert.match(new Headers(init?.headers).get('Authorization') ?? '', /^Bearer /)
        return new Response(JSON.stringify(snapshotBody('hub-pub')), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      // 本地桥接：由 runtime 注入 Bearer
      const data = url.includes('/design-resources/catalog/snapshot')
        ? { publisher_id: 'pub-local', release_id: 'rel', schema_version: 1, digest_schema: 'design-content-v1' }
        : {}
      return new Response(JSON.stringify({ code: 0, data }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch,
  })

  const snapshot = await client.snapshot('respub')
  assert.equal(snapshot.source.baseUrl, base)
  assert.equal(snapshot.source.publisherId, 'hub-pub', '云端发布者来自快照响应')
  assert.equal(calls.filter(call => call.kind === '_monkeyai/design/resources/token').length, 0, 'respub token is signed locally')
  assert.equal(calls.filter(call => call.kind === '_monkeyai/design/resources/config').length, 0, '云端可用时不请求 config')

  // 本地媒体仍走控制面签发
  const media = await client.media('monkeyai', { kind: 'template', id: 'x', version: 'release:rel', digest: `sha256:${'a'.repeat(64)}` }, 'cover.png')
  assert.ok(media.url.startsWith('https://demo.example.com/'))
})

test('debug 模式下服务端 config 不可用也能直连 hub', async () => {
  const config = readDesignDebugConfig({ allowed: true, env: env() })!
  const client = createDesignResourceClient({
    request: async () => { throw new Error('offline') },
    endpoint: () => null,
    debug: config,
    fetch: (async () => new Response(JSON.stringify(snapshotBody('hub-pub')), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch,
  })
  const snapshot = await client.snapshot('respub')
  assert.equal(snapshot.source.publisherId, 'hub-pub')
  assert.deepEqual(await client.available(), { respub: true, monkeyai: false })
})
