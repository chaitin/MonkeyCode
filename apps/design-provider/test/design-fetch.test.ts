/**
 * [INPUT]: 依赖设计资源传输、请求日志包装与注入的 fetch、时钟。
 * [OUTPUT]: 验证正常请求与缓存命中静默、失败与慢请求可诊断，日志不泄露凭据且不消费响应正文。
 * [POS]: 设计资源日志回归；覆盖 hub 和本机桥接，不访问真实网络。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDesignFetchTrace, type DesignFetchInit } from '../src/catalog/design-fetch.ts'
import { createDesignTransport } from '../src/catalog/transport.ts'
import { readDesignDebugConfig } from '../src/config.ts'

function recorder(step = 12) {
  const lines: string[] = []
  let clock = 1000
  return {
    lines,
    log: (line: string) => lines.push(line),
    now: () => (clock += step),
    parsed: () => lines.map(line => JSON.parse(line) as Record<string, unknown>),
  }
}

const okFetch = (async () => new Response(JSON.stringify({ code: 0, data: { publisher_id: 'pub', revision: 'a'.repeat(64), schema_version: 1, digest_schema: 'design-content-v1' } }), { status: 200, headers: { 'content-length': '320', 'content-type': 'application/json' } })) as typeof fetch

test('快速成功请求不输出日志，保留响应与正文', async () => {
  const rec = recorder()
  const response = new Response('{"items":[]}', { status: 200 })
  const traced = createDesignFetchTrace(async () => response, { log: rec.log, now: rec.now })
  const result = await traced('https://hub.monkeycode-ai.com/api/design/catalog/design-systems')
  assert.equal(result, response)
  assert.equal(result.bodyUsed, false)
  assert.deepEqual(await result.json(), { items: [] })
  assert.deepEqual(rec.lines, [])
})

test('慢请求只输出一条结束日志且只含有白名单字段', async () => {
  const rec = recorder(1000)
  const traced = createDesignFetchTrace(okFetch, { log: rec.log, now: rec.now })
  await traced('https://hub.monkeycode-ai.com/api/design/catalog/snapshot?token=secret&publisher_id=p1', { headers: { Authorization: 'Bearer secret' } })
  assert.deepEqual(rec.parsed(), [{ id: 1, method: 'GET', origin: 'https://hub.monkeycode-ai.com', pathname: '/api/design/catalog/snapshot', attempt: 1, event: 'end', phase: 'headers', status: 200, duration_ms: 1000, size_bytes: 320 }])
  const dumped = rec.lines.join('\n')
  assert.doesNotMatch(dumped, /token=secret/)
  assert.doesNotMatch(dumped, /Bearer/)
  assert.doesNotMatch(dumped, /publisher_id/)
})

test('不足 1 秒的成功请求静默，未知响应长度不记录为零', async () => {
  const fast = recorder(999)
  await createDesignFetchTrace(okFetch, fast)('https://hub.example.com/api/design/catalog/snapshot')
  assert.deepEqual(fast.lines, [])
  for (const length of [undefined, '', 'invalid', '0']) {
    const rec = recorder(1000)
    const traced = createDesignFetchTrace(async () => new Response('{}', { headers: length === undefined ? {} : { 'content-length': length } }), rec)
    await traced('https://hub.example.com/api/design/catalog/snapshot')
    const [end] = rec.parsed()
    assert.equal(rec.lines.length, 1)
    assert.equal(Object.hasOwn(end!, 'size_bytes'), length === '0')
    if (length === '0') assert.equal(end!.size_bytes, 0)
  }
})

test('快速 HTTP 失败仍输出单条结束日志', async () => {
  for (const status of [401, 403, 404, 500, 503]) {
    const rec = recorder()
    const response = new Response('failure', { status })
    const result = await createDesignFetchTrace(async () => response, rec)('https://hub.example.com/api/design/catalog/snapshot')
    assert.equal(result, response)
    assert.equal(result.bodyUsed, false)
    assert.deepEqual(rec.parsed(), [{ id: 1, method: 'GET', origin: 'https://hub.example.com', pathname: '/api/design/catalog/snapshot', attempt: 1, event: 'end', phase: 'headers', status, duration_ms: 12 }])
  }
})

test('attempt 只用于日志，不传给 fetch；401 重试记为 attempt 2', async () => {
  const rec = recorder()
  const seen: RequestInit[] = []
  const traced = createDesignFetchTrace((async (_input, init) => { seen.push(init ?? {}); return new Response('', { status: 401 }) }) as typeof fetch, { log: rec.log, now: rec.now })
  await traced('https://hub.example.com/api/design/catalog/snapshot', { attempt: 1 } satisfies DesignFetchInit)
  await traced('https://hub.example.com/api/design/catalog/snapshot', { attempt: 2 } satisfies DesignFetchInit)
  assert.equal(Object.hasOwn(seen[0]!, 'attempt'), false)
  assert.equal(Object.hasOwn(seen[1]!, 'attempt'), false)
  assert.deepEqual(rec.parsed().map(line => line.attempt), [1, 2])
})

test('网络失败与超时只记录安全分类，原始异常仍交回调用方', async () => {
  for (const name of ['TypeError', 'TimeoutError']) {
    const rec = recorder()
    const error = Object.assign(new Error('fetch failed for https://hub.example.com/secret?token=x'), { name })
    const traced = createDesignFetchTrace(async () => { throw error }, rec)
    await assert.rejects(traced('https://hub.example.com/api/design/catalog/snapshot'), caught => caught === error)
    assert.deepEqual(rec.parsed(), [{ id: 1, method: 'GET', origin: 'https://hub.example.com', pathname: '/api/design/catalog/snapshot', attempt: 1, event: 'end', phase: 'error', reason: name === 'TimeoutError' ? 'timeout' : 'network', duration_ms: 12 }])
    assert.doesNotMatch(rec.lines.join('\n'), /token=x/)
  }
})

test('只包 development；关闭时完全透传且不输出', async () => {
  const rec = recorder()
  const transport = createDesignTransport({
    request: async <T>() => ({}) as T,
    endpoint: () => null,
    fetch: okFetch,
    log: rec.log,
  })
  await transport.remote('https://hub.example.com/api/design/catalog/snapshot')
  assert.deepEqual(rec.lines, [])
})

test('development 传输在 hub 与本地桥接仅记录失败，成功请求静默', async () => {
  const rec = recorder()
  const debug = readDesignDebugConfig({ allowed: true, env: { MONKEYAI_DESIGN_RESPUB_BASEURL: 'https://hub.example.com/api/design', MONKEYAI_DESIGN_RESPUB_JWT_SECRET: 's' } })!
  const transport = createDesignTransport({
    request: async <T>(method: string) => {
      if (method === '_monkeyai/design/resources/config') {
        return {
          schema_version: 1, respub: null,
          monkeyai: { base_url: 'https://demo.example.com/api/v1/design-resources', available: true, snapshot: { publisher_id: 'pub', release_id: 'rel', schema_version: 1, digest_schema: 'design-content-v1' } },
        } as T
      }
      return { token: 'server', expires_at: '2030-01-01T00:00:00Z' } as T
    },
    endpoint: () => ({ httpBase: 'http://127.0.0.1:1234', token: 'local' }),
    debug,
    development: true,
    log: rec.log,
    note: () => {},
    fetch: async input => new Response('{}', { status: String(input).includes('failure') ? 503 : 200 }),
  })
  // 两条路径的成功请求都静默，失败都保留诊断。
  await transport.remote('https://hub.example.com/api/design/catalog/snapshot')
  await transport.monkeyAI('/catalog/snapshot?snapshot=release:rel')
  assert.deepEqual(rec.lines, [])
  await transport.remote('https://hub.example.com/api/design/catalog/snapshot?failure=1')
  await transport.monkeyAI('/catalog/snapshot?snapshot=release:rel&failure=1')
  const ends = rec.parsed()
  assert.equal(ends.length, 2)
  assert.ok(ends.some(line => line.origin === 'https://hub.example.com' && line.pathname === '/api/design/catalog/snapshot'))
  assert.ok(ends.some(line => line.origin === 'http://127.0.0.1:1234' && line.pathname === '/design-resources/catalog/snapshot'))
  assert.equal(ends.every(line => line.event === 'end' && line.attempt === 1 && line.status === 503), true)
})

test('development 下重复 token 缓存命中不刷日志，强制刷新仍有诊断', async () => {
  const notes: string[] = []
  let calls = 0
  const transport = createDesignTransport({
    endpoint: () => null,
    development: true,
    note: line => notes.push(line),
    request: async <T>() => ({ token: `t${++calls}`, expires_at: new Date(Date.now() + 600_000).toISOString() }) as T,
  })
  await transport.token('respub')
  assert.equal(notes.length, 2)
  notes.length = 0
  for (let count = 0; count < 50; count++) assert.equal((await transport.token('respub')).token, 't1')
  assert.equal(calls, 1)
  assert.equal(notes.length, 0)
  assert.equal((await transport.token('respub', true)).token, 't2')
  assert.equal(calls, 2)
  assert.equal(notes.length, 2)
  assert.ok(notes.some(line => line.includes('forced refresh')))
})

test('config 端点失败时用缓存配置，token 也优先用缓存', async () => {
  const notes: string[] = []
  let configCalls = 0
  let tokenCalls = 0
  let configDown = false
  const transport = createDesignTransport({
    endpoint: () => null,
    note: line => notes.push(line),
    fetch: (async () => new Response('{}', { status: 200 })) as typeof fetch,
    request: async <T>(method: string): Promise<T> => {
      if (method === '_monkeyai/design/resources/config') {
        configCalls += 1
        if (configDown) throw Object.assign(new Error('design_unsupported'), { data: { reason: 'design_unsupported' } })
        return { schema_version: 1, publisher_id: 'pub', respub: { base_url: 'https://hub.example.com/api/design' }, monkeyai: { base_url: 'https://demo.example.com/api/v1/design-resources', available: false, snapshot: null } } as T
      }
      tokenCalls += 1
      return { token: `t${tokenCalls}`, expires_at: new Date(Date.now() + 600_000).toISOString() } as T
    },
  })

  const first = await transport.config()
  assert.equal(first.publisher_id, 'pub')
  const token = await transport.token('respub', false)
  assert.equal(token.token, 't1')
  // 未过期时再取一次不应该打服务端
  assert.equal((await transport.token('respub', false)).token, 't1')
  assert.equal(tokenCalls, 1)

  // config 端点挂了：仍返回缓存配置
  configDown = true
  const cached = await transport.config()
  assert.equal(cached.respub?.base_url, 'https://hub.example.com/api/design')
  assert.equal(configCalls, 2)
  assert.ok(notes.some(line => line.includes('using cached config')), notes.join('\n'))
})

test('hub 返回 401/403 时作废缓存，下一次重新请求 config', async () => {
  for (const status of [401, 403]) {
    const notes: string[] = []
    let configCalls = 0
    const transport = createDesignTransport({
      endpoint: () => null,
      note: line => notes.push(line),
      fetch: (async () => new Response('', { status })) as typeof fetch,
      request: async <T>(method: string): Promise<T> => {
        if (method === '_monkeyai/design/resources/config') {
          configCalls += 1
          return { schema_version: 1, publisher_id: 'pub', respub: { base_url: 'https://hub.example.com/api/design' }, monkeyai: { base_url: '', available: false, snapshot: null } } as T
        }
        return { token: 't', expires_at: new Date(Date.now() + 600_000).toISOString() } as T
      },
    })
    await transport.config()
    await transport.token('respub', false)
    const response = await transport.remote('https://hub.example.com/api/design/catalog/snapshot')
    assert.equal(response.status, status)
    assert.ok(notes.some(line => line.includes(`hub HTTP ${status}`)), notes.join('\n'))
    await transport.config()
    assert.equal(configCalls, 2, 'cache must be dropped after the hub rejects credentials')
  }
})

test('config 与 token 都失败且无缓存时照常抛出', async () => {
  const transport = createDesignTransport({
    endpoint: () => null,
    note: () => {},
    request: async () => { throw Object.assign(new Error('design_unsupported'), { data: { reason: 'design_unsupported' } }) },
  })
  await assert.rejects(transport.config(), /design_unsupported/)
  await assert.rejects(transport.token('respub', false), /design_unsupported/)
})
