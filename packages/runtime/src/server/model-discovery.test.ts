import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { InvalidParams, MONKEYAI_METHODS } from '@monkeyai/protocol/methods'
import type { DiscoverModelsInput, ModelTestResult, TestModelInput } from '@monkeyai/protocol'
import { Runtime } from '../runtime.ts'
import type { Engine } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { DiscoveryError, discoverModels, testModelRequest, upstreamModelsUrl, upstreamRequestUrl } from './model-discovery.ts'

const KEY = 'synthetic-upstream-key'
const openai: DiscoverModelsInput = { protocol: 'openai_chat_completions', base_url: 'https://upstream.invalid/v1/', api_key: KEY }

function fakeFetch(respond: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ url, init })
    return respond(new URL(url), init)
  }) as typeof globalThis.fetch
  return { calls, fetchImpl }
}

test('OpenAI-compatible providers are listed from {base_url}/models with the key as a bearer token', async () => {
  const { calls, fetchImpl } = fakeFetch(() => Response.json({ object: 'list', data: [
    { id: 'gpt-4o', object: 'model', created: 1, owned_by: 'system' },
    { id: 'gpt-4o' },
    { id: 'custom-x', name: 'Custom X', context_length: 32000, top_provider: { max_completion_tokens: 4096 }, architecture: { input_modalities: ['text', 'image'] } },
    { id: ' mystery ' },
    { id: '' },
    'garbage',
  ] }))
  const models = await discoverModels(openai, fetchImpl)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://upstream.invalid/v1/models')
  assert.equal(new Headers(calls[0].init.headers).get('authorization'), `Bearer ${KEY}`)
  assert.equal(calls[0].init.redirect, 'error', 'a redirect must not carry the key to another host')
  assert.deepEqual(models, [
    { id: 'gpt-4o', context_window_tokens: 128000, max_output_tokens: 16384, supports_vision: true },
    { id: 'custom-x', display_name: 'Custom X', context_window_tokens: 32000, max_output_tokens: 4096, supports_vision: true },
    { id: 'mystery' },
  ])
  assert.equal(upstreamModelsUrl('openai_responses', 'https://upstream.invalid/v1'), 'https://upstream.invalid/v1/models')
})

test('Anthropic is listed under /v1/models with its own headers and follows has_more pagination', async () => {
  const sonnet = 'claude-sonnet-4-20250514', haiku = 'claude-haiku-3-5-20241022'
  const { calls, fetchImpl } = fakeFetch((url) => Response.json(url.searchParams.get('after_id')
    ? { data: [{ type: 'model', id: haiku, display_name: 'Claude Haiku 3.5' }], has_more: false, first_id: haiku, last_id: haiku }
    : { data: [{ type: 'model', id: sonnet, display_name: 'Claude Sonnet 4' }], has_more: true, first_id: sonnet, last_id: sonnet }))
  const models = await discoverModels({ protocol: 'anthropic', base_url: 'https://api.anthropic.invalid', api_key: KEY }, fetchImpl)
  assert.deepEqual(calls.map((call) => call.url), [
    'https://api.anthropic.invalid/v1/models?limit=1000',
    `https://api.anthropic.invalid/v1/models?limit=1000&after_id=${sonnet}`,
  ])
  const headers = new Headers(calls[0].init.headers)
  assert.equal(headers.get('x-api-key'), KEY)
  assert.equal(headers.get('anthropic-version'), '2023-06-01')
  assert.equal(headers.get('authorization'), null)
  assert.deepEqual(models.map((model) => [model.id, model.display_name, model.context_window_tokens]), [[sonnet, 'Claude Sonnet 4', 200000], [haiku, 'Claude Haiku 3.5', 200000]])
  assert.equal(upstreamModelsUrl('anthropic', 'https://api.anthropic.invalid/v1/'), 'https://api.anthropic.invalid/v1/models')
  // 服务端把 has_more 卡在 true 且 last_id 不变时不能原地打转
  const stuck = fakeFetch(() => Response.json({ data: [{ id: 'a' }], has_more: true, last_id: 'a' }))
  assert.deepEqual(await discoverModels({ protocol: 'anthropic', base_url: 'https://api.anthropic.invalid/v1', api_key: KEY }, stuck.fetchImpl), [{ id: 'a' }])
  assert.equal(stuck.calls.length, 2)
})

test('provider failures are reported by reason without echoing the key', async () => {
  const attempt = async (respond: () => Response | Promise<Response>): Promise<DiscoveryError> => {
    try {
      await discoverModels(openai, fakeFetch(respond).fetchImpl)
    } catch (error) {
      assert.ok(error instanceof DiscoveryError, String(error))
      assert.doesNotMatch(error.message, new RegExp(KEY))
      return error
    }
    assert.fail('expected the discovery to fail')
  }
  assert.equal((await attempt(() => new Response(KEY, { status: 401 }))).reason, 'upstream_unauthorized')
  assert.equal((await attempt(() => new Response('', { status: 403 }))).reason, 'upstream_unauthorized')
  assert.equal((await attempt(() => new Response('', { status: 404 }))).reason, 'upstream_models_unsupported')
  const failure = await attempt(() => new Response('', { status: 500 }))
  assert.equal(failure.reason, 'upstream_error')
  assert.equal(failure.status, 500)
  assert.equal(failure.message, 'GET https://upstream.invalid/v1/models: HTTP 500')
  assert.equal((await attempt(() => { throw new TypeError('fetch failed') })).reason, 'upstream_unreachable')
  assert.equal((await attempt(() => new Response('<html>login</html>', { status: 200 }))).reason, 'upstream_invalid_response')
  assert.equal((await attempt(() => Response.json({ object: 'list' }))).reason, 'upstream_invalid_response')
  assert.equal((await attempt(() => new Response('{}', { headers: { 'content-length': String(5 * 1024 * 1024) } }))).reason, 'upstream_invalid_response')
  assert.equal((await attempt(() => new Response('['.padEnd(4 * 1024 * 1024 + 1, ' ')))).reason, 'upstream_invalid_response')
})

test('discovery input follows the personal model rules for protocol, URL and key', async () => {
  const reject = (input: DiscoverModelsInput, reason: string) =>
    assert.rejects(discoverModels(input, fakeFetch(() => { throw new Error('must not fetch') }).fetchImpl), (error: unknown) => error instanceof InvalidParams && error.reason === reason)
  await reject({ ...openai, protocol: 'image_generation' as never }, 'invalid_protocol')
  await reject({ ...openai, base_url: 'ftp://upstream.invalid' }, 'invalid_base_url')
  await reject({ ...openai, base_url: 'https://user:pass@upstream.invalid/v1' }, 'invalid_base_url')
  await reject({ ...openai, base_url: 'not a url' }, 'invalid_base_url')
  await reject({ ...openai, api_key: '  ' }, 'missing_api_key')
})

test('a real provider over HTTP receives the key as a header and a cross-host redirect is refused', async (t: TestContext) => {
  const received: { path: string; authorization: string | undefined }[] = []
  const elsewhere: string[] = []
  // 第二个服务代表跳转目标：密钥绝不能跟到这里
  const decoy = createServer((request, response) => {
    elsewhere.push(request.url ?? '')
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'leaked' }] }))
  })
  const provider = createServer((request, response) => {
    received.push({ path: request.url ?? '', authorization: request.headers.authorization })
    if (request.url === '/moved/models') {
      const target = decoy.address() as AddressInfo
      response.writeHead(302, { location: `http://127.0.0.1:${target.port}/v1/models` }).end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-4o' }, { id: 'local-llm', max_model_len: 8192 }] }))
  })
  const listen = (server: ReturnType<typeof createServer>) => new Promise<AddressInfo>((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address() as AddressInfo)))
  const [address] = await Promise.all([listen(provider), listen(decoy)])
  t.after(async () => {
    await Promise.all([provider, decoy].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  })
  const base = `http://127.0.0.1:${address.port}`
  const models = await discoverModels({ protocol: 'openai_chat_completions', base_url: base + '/v1', api_key: KEY })
  assert.deepEqual(received, [{ path: '/v1/models', authorization: `Bearer ${KEY}` }], 'the key travels as a header, never in the query string')
  assert.deepEqual(models, [
    { id: 'gpt-4o', context_window_tokens: 128000, max_output_tokens: 16384, supports_vision: true },
    { id: 'local-llm', context_window_tokens: 8192 },
  ])
  await assert.rejects(discoverModels({ protocol: 'openai_chat_completions', base_url: base + '/moved', api_key: KEY }), (error: unknown) => error instanceof DiscoveryError && error.reason === 'upstream_unreachable')
  assert.deepEqual(elsewhere, [], 'a redirect never carries the key to another host')
})

test('a test request uses each protocol’s own endpoint and minimal body', async () => {
  const sent: { url: string; body: any; headers: Headers }[] = []
  const record = (url: URL, init: RequestInit) => {
    sent.push({ url: url.toString(), body: JSON.parse(String(init.body)), headers: new Headers(init.headers) })
    return Response.json({ model: 'echoed-model', choices: [{ message: { content: 'pong' } }] })
  }
  const run = async (protocol: TestModelInput['protocol'], base: string) => {
    const { fetchImpl } = fakeFetch(record)
    return testModelRequest({ protocol, base_url: base, api_key: KEY, model_id: ' target-model ' }, fetchImpl)
  }
  assert.deepEqual(await run('openai_chat_completions', 'https://upstream.invalid/v1'), { ok: true, model: 'echoed-model' })
  await run('openai_responses', 'https://upstream.invalid/v1/')
  await run('anthropic', 'https://api.anthropic.invalid')
  assert.deepEqual(sent.map((call) => call.url), [
    'https://upstream.invalid/v1/chat/completions',
    'https://upstream.invalid/v1/responses',
    'https://api.anthropic.invalid/v1/messages',
  ])
  assert.deepEqual(sent.map((call) => call.body.model), ['target-model', 'target-model', 'target-model'])
  assert.deepEqual(sent[0].body, { model: 'target-model', messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 })
  assert.deepEqual(sent[1].body, { model: 'target-model', input: 'ping', max_output_tokens: 16 })
  assert.deepEqual(sent[2].body, { model: 'target-model', max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] })
  assert.equal(sent[2].headers.get('x-api-key'), KEY)
  assert.equal(sent[0].headers.get('authorization'), `Bearer ${KEY}`)
  for (const call of sent) assert.equal(call.headers.get('content-type'), 'application/json')
  assert.equal(upstreamRequestUrl('anthropic', 'https://api.anthropic.invalid/v1/'), 'https://api.anthropic.invalid/v1/messages')
})

test('a rejected output cap is retried once without it, and Anthropic is not retried', async () => {
  const bodies: any[] = []
  const { fetchImpl, calls } = fakeFetch((_url, init) => {
    const body = JSON.parse(String(init.body))
    bodies.push(body)
    return 'max_tokens' in body || 'max_output_tokens' in body
      ? Response.json({ error: { message: 'Unsupported parameter: max_tokens' } }, { status: 400 })
      : Response.json({ model: 'o-series' })
  })
  assert.deepEqual(await testModelRequest({ ...openai, model_id: 'o-series' }, fetchImpl), { ok: true, model: 'o-series' })
  assert.equal(calls.length, 2)
  assert.equal('max_tokens' in bodies[1], false, 'the retry drops the cap the provider refused')
  const anthropic = fakeFetch(() => Response.json({ error: { message: 'max_tokens: must be >= 1' } }, { status: 400 }))
  const result = await testModelRequest({ protocol: 'anthropic', base_url: 'https://api.anthropic.invalid', api_key: KEY, model_id: 'claude' }, anthropic.fetchImpl)
  assert.equal(anthropic.calls.length, 1, 'Anthropic requires max_tokens, so dropping it is not a useful retry')
  assert.deepEqual(result, { ok: false, reason: 'upstream_request_rejected', message: 'max_tokens: must be >= 1' })
})

test('a model that cannot be called is a normal result with a classified reason and no key in the text', async () => {
  const attempt = async (respond: () => Response | Promise<Response>) => {
    const result = await testModelRequest({ ...openai, model_id: 'target-model' }, fakeFetch(respond).fetchImpl)
    assert.equal(result.ok, false)
    assert.doesNotMatch(result.message ?? '', new RegExp(KEY))
    return result
  }
  assert.equal((await attempt(() => new Response(KEY, { status: 401 }))).reason, 'upstream_unauthorized')
  assert.equal((await attempt(() => Response.json({ error: { message: 'model not found' } }, { status: 404 }))).reason, 'upstream_model_not_found')
  assert.equal((await attempt(() => new Response('', { status: 429 }))).reason, 'upstream_rate_limited')
  assert.equal((await attempt(() => new Response('', { status: 503 }))).reason, 'upstream_unavailable')
  assert.equal((await attempt(() => new Response('', { status: 418 }))).reason, 'upstream_error')
  assert.equal((await attempt(() => { throw new TypeError('fetch failed') })).reason, 'upstream_unreachable')
  assert.equal((await attempt(() => new Response('<html>hi</html>'))).reason, 'upstream_invalid_response')
  // 服务商回显了请求里的密钥也不能传出去
  const leaky = await attempt(() => Response.json({ error: { message: `bad key ${KEY} for model` } }, { status: 403 }))
  assert.equal(leaky.message, 'bad key *** for model')
  const noisy = await attempt(() => Response.json({ error: { message: 'x'.repeat(400) } }, { status: 400 }))
  assert.equal(noisy.message!.length, 201, 'provider text is truncated for display')
  // 错误响应体不是 JSON 时退回状态码那一行，而不是把 HTML 当成说明
  assert.equal((await attempt(() => new Response('<html>nginx</html>', { status: 502 }))).message, 'POST https://upstream.invalid/v1/chat/completions: HTTP 502')
  await assert.rejects(testModelRequest({ ...openai, model_id: '  ' }, fakeFetch(() => { throw new Error('must not fetch') }).fetchImpl), (error: unknown) => error instanceof InvalidParams && error.reason === 'missing_model_id')
})

test('the runtime serves discovery over ACP without a server catalog and maps failures to reason codes', async (t: TestContext) => {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-discovery-'))
  const engine = Object.assign(new EventEmitter(), {
    info: { name: 'test', version: '1', protocolVersion: '1', capabilities: [] },
    start: async () => ({ name: 'test', version: '1', protocolVersion: '1', capabilities: [] }),
    stop: async () => {},
    listExperts: async () => [],
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: profile, local: new LocalConfig(profile, Buffer.alloc(32, 1)) })
  const connection = acp.client({ name: 'test-ui' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(profile, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  let status = 200
  const paths: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    paths.push(new URL(url).pathname)
    return status === 200 ? Response.json({ data: [{ id: 'gpt-4o' }], model: 'gpt-4o' }) : new Response(KEY, { status })
  })
  const method = MONKEYAI_METHODS.configModelsDiscover.name
  const result = await connection.agent.request<{ models: { id: string }[] }>(method, openai)
  assert.deepEqual(result.models.map((model) => model.id), ['gpt-4o'])
  assert.deepEqual(paths, ['/v1/models'])
  status = 401
  await assert.rejects(connection.agent.request(method, openai), (error: { code?: number; data?: { reason?: string; details?: string } }) =>
    error.code === -32603 && error.data?.reason === 'upstream_unauthorized' && typeof error.data.details === 'string' && !error.data.details.includes(KEY))
  await assert.rejects(connection.agent.request(method, { ...openai, base_url: 'ftp://upstream.invalid' }), (error: { code?: number; data?: { reason?: string } }) => error.code === -32602 && error.data?.reason === 'invalid_base_url')
  await assert.rejects(connection.agent.request(method, { ...openai, protocol: 'image_generation' }), (error: { code?: number; data?: { reason?: string } }) => error.code === -32602 && error.data?.reason === 'invalid_protocol')

  // 试调用：调不通是正常返回，不是 ACP 错误；只有输入不合法才报参数错误
  const test = MONKEYAI_METHODS.configModelsTest.name
  const call = (params: unknown) => connection.agent.request<ModelTestResult>(test, params)
  const rejected = await call({ ...openai, model_id: 'gpt-4o' })
  assert.deepEqual(rejected, { ok: false, reason: 'upstream_unauthorized', message: 'POST https://upstream.invalid/v1/chat/completions: HTTP 401' })
  assert.equal(paths.at(-1), '/v1/chat/completions')
  status = 200
  assert.deepEqual(await call({ ...openai, model_id: 'gpt-4o' }), { ok: true, model: 'gpt-4o' })
  await assert.rejects(call({ ...openai, model_id: '' }), (error: { code?: number; data?: { reason?: string } }) => error.code === -32602 && error.data?.reason === 'missing_model_id')
  await assert.rejects(call({ ...openai, model_id: 'gpt-4o', api_key: '' }), (error: { code?: number; data?: { reason?: string } }) => error.code === -32602 && error.data?.reason === 'missing_api_key')
  // 这个运行时没有服务端目录，所以按 id 测已保存模型时没有可用目标
  await assert.rejects(call({ id: 'saved-model' }), (error: { code?: number; data?: { reason?: string } }) => error.code === -32602 && error.data?.reason === 'model_unavailable')
})
