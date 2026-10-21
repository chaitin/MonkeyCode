import assert from 'node:assert/strict'
import test from 'node:test'
import { createHmac } from 'node:crypto'
import type { DesignResourcesConfig } from '@monkeyai/protocol'
import { readDesignDebugConfig, signRespubToken, normalizeDebugBase } from '../src/config.ts'
import { createDesignTransport } from '../src/catalog/transport.ts'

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

test('调试传输覆盖 respub base 与 publisher，并本地签发 respub token', async () => {
  const config = readDesignDebugConfig({ allowed: true, env: env() })!
  const calls: { kind: string; value: string }[] = []
  let serverConfig: DesignResourcesConfig = {
    schema_version: 1,
    respub: null,
    monkeyai: { base_url: 'https://demo.example.com/api/v1/design-resources', available: true, snapshot: { publisher_id: 'pub-local', release_id: 'rel', schema_version: 1, digest_schema: 'design-content-v1' } },
  }
  const transport = createDesignTransport({
    request: async <T>(method: string): Promise<T> => {
      calls.push({ kind: method, value: method })
      if (method === '_monkeyai/design/resources/config') return serverConfig as T
      return { token: 'server-token', expires_at: '2030-01-01T00:00:00Z' } as T
    },
    endpoint: () => null,
    debug: config,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ kind: 'fetch', value: String(input) })
      assert.equal(String(input), `${base}/catalog/snapshot`)
      assert.match(new Headers(init?.headers).get('Authorization') ?? '', /^Bearer /)
      return new Response(JSON.stringify(snapshotBody()), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch,
  })

  const resolved = await transport.config()
  assert.equal(resolved.respub?.base_url, base)
  assert.equal(resolved.publisher_id, 'pub-debug')
  assert.equal(resolved.monkeyai.base_url, 'https://demo.example.com/api/v1/design-resources')

  const token = await transport.token('respub', false)
  assert.equal(token.token.split('.').length, 3)
  assert.equal(calls.filter(call => call.kind === '_monkeyai/design/resources/token').length, 0, 'respub token is signed locally')

  const media = await transport.token('monkeyai-media', false)
  assert.equal(media.token, 'server-token', 'local media still comes from the control plane')
})

test('调试传输在服务端 config 不可用时仍可直连 hub', async () => {
  const config = readDesignDebugConfig({ allowed: true, env: env() })!
  const transport = createDesignTransport({
    request: async <T>(method: string): Promise<T> => {
      if (method === '_monkeyai/design/resources/config') throw new Error('offline')
      throw new Error('unexpected')
    },
    endpoint: () => null,
    debug: config,
    fetch: (async () => new Response(JSON.stringify(snapshotBody('hub-pub')), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch,
  })
  const resolved = await transport.config()
  assert.equal(resolved.publisher_id, 'hub-pub')
  assert.equal(resolved.monkeyai.available, false, 'local channel stays unavailable without server config')
})
