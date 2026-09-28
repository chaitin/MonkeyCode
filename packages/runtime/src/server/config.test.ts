import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentModel, CreateUserModelInput, GatewayKey, ModelDirectory, UserModelInput } from '@monkeyai/protocol'
import { AgentApi } from './api.ts'
import { ConfigSync, validateDirectory } from '../sync/config-sync.ts'
import { gatewayModel, upstreamModel } from '@monkeyai/protocol/model-gateway'
import { ModelRegistry, validateThinking } from '../models.ts'
import { LocalConfig } from '../store/local-config.ts'

const owner = '00000000-0000-4000-8000-000000000010'
const other = '00000000-0000-4000-8000-000000000020'
const model = (id: string, protocol: AgentModel['protocol'], ownership_type: AgentModel['ownership_type'], ownerId: string): AgentModel => ({
  id,
  model: `gateway-${id}`,
  display_name: 'Same name',
  protocol,
  kind: 'text',
  ownership_type,
  user: { id: ownerId, name: ownerId === owner ? 'Me' : 'Colleague' },
  context_window_tokens: 128000,
  max_output_tokens: 8192,
  supports_vision: true,
  credit_multiplier: 1,
})
const input: UserModelInput = {
  model_id: 'upstream-name',
  display_name: 'Same name',
  protocol: 'openai_responses',
  base_url: 'https://upstream.invalid/v1',
  api_key: 'synthetic-upstream-key',
  advanced_config: { context_window_tokens: 64000, max_output_tokens: 4096, supports_vision: false },
}

function fixture(t: TestContext) {
  const profile = mkdtempSync(join(tmpdir(), 'monkeyai-config-test-'))
  let directory: ModelDirectory = {
    version: 'v1',
    model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
    models: [model('system', 'openai_chat_completions', 'system', other), model('own', 'openai_responses', 'user', owner), model('shared', 'anthropic', 'user', other)],
  }
  let key: GatewayKey | null = null
  let fail = false
  let reject: ((request: { path: string; method: string; body?: any }) => boolean) | null = null
  const responseModel = (item: any) => item
  const requests: { path: string; method: string; body?: any; etag: string | null }[] = []
  const edits = new Map<string, UserModelInput>([['own', { ...input }]])
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    const path = new URL(url).pathname
    const headers = new Headers(options.headers)
    assert.equal(headers.get('authorization'), 'Bearer synthetic-oauth')
    const method = options.method ?? 'GET'
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : undefined
    requests.push({ path, method, body, etag: headers.get('if-none-match') })
    if (fail) return new Response('synthetic-upstream-key', { status: 503 })
    if (reject?.({ path, method, body })) return new Response('synthetic-upstream-key', { status: 400 })
    if (path === '/api/v1/api-keys' || path.endsWith('/rotate'))
      return Response.json({ id: 'key-id', api_key: 'synthetic-gateway-key', key_prefix: 'prefix', scopes: ['model:invoke'], expires_at: '2099-01-01T00:00:00Z' })
    if (path === '/api/v1/models' && method === 'GET')
      return headers.get('if-none-match') === directory.version ? new Response(null, { status: 304 }) : Response.json({ ...directory, models: directory.models.map(responseModel) }, { headers: { etag: directory.version } })
    if (path.startsWith('/api/v1/models')) {
      const id = method === 'POST' ? `created-${requests.length}` : path.split('/').at(-1)!
      if (method === 'GET') {
        const edit = edits.get(id)
        const entry = directory.models.find(item => item.id === id)
        return edit
          ? Response.json(responseModel({ ...edit, api_key: undefined, id, ownership_type: entry?.ownership_type ?? 'user', user: { id: entry?.user?.id ?? owner, name: 'Owner' }, api_key_configured: true }))
          : new Response(null, { status: 404 })
      }
      if (method === 'DELETE') {
        directory.models = directory.models.filter((m) => m.id !== id)
        edits.delete(id)
        directory.version += 'd'
        return new Response(null, { status: 204 })
      }
      const old = edits.get(id)
      edits.set(id, { ...body, api_key: body.api_key || old?.api_key })
      directory.models = [...directory.models.filter((m) => m.id !== id), { ...model(id, body.protocol, 'user', owner), display_name: body.display_name }]
      directory.version += 'u'
      return Response.json(responseModel({ ...body, api_key: undefined, id, ownership_type: 'user', user: { id: owner, name: 'Owner' }, api_key_configured: true }))
    }
    throw new Error('Unexpected request ' + path)
  })
  const api = new AgentApi('https://server.invalid', async () => 'synthetic-oauth')
  const keys = {
    get: () => key,
    set: async (value: GatewayKey | null) => {
      key = value
    },
  }
  const sync = new ConfigSync({ api, userId: owner, deviceName: 'test', keys })
  const local = new LocalConfig(profile, Buffer.alloc(32, 7))
  const registry = new ModelRegistry(local, sync)
  t.after(() => {
    sync.stop()
    rmSync(profile, { recursive: true, force: true })
  })
  return {
    profile,
    sync,
    local,
    registry,
    requests,
    edits,
    keys,

    setFail: (value: boolean) => {
      fail = value
    },
    setReject: (value: typeof reject) => {
      reject = value
    },
    setDirectory: (value: ModelDirectory) => {
      directory = value
    },
  }
}

test('same names preserve distinct identities, ownership and opaque gateway model values', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  assert.equal(f.sync.status().state, 'ok')
  assert.deepEqual(
    f.registry.list().map((m) => m.source),
    ['system', 'mine', 'shared'],
  )
  for (const [id, type] of [
    ['system', 'openai-chat'],
    ['own', 'openai-responses'],
    ['shared', 'anthropic'],
  ]) {
    const config = f.registry.runtimeConfig(id)!
    assert.equal(config.model, `gateway-${id}@${id}`)
    assert.equal(config.type, type)
    assert.equal(config.base_url, 'https://gateway.invalid/v1')
    assert.equal(config.api_key, 'synthetic-gateway-key')
  }
  assert.equal(f.registry.runtimeConfig('Same name'), null)
  assert.equal(JSON.stringify(f.registry.list()).includes('synthetic-gateway-key'), false)
  assert.deepEqual(readdirSync(f.profile), [])
})

test('gateway model is upstream@id for every directory format and thinking follows the upstream model', async (t) => {
  const f = fixture(t)
  f.setDirectory({
    version: 'v2',
    model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
    models: [
      { ...model('bare', 'anthropic', 'system', other), model: 'deepseek-reasoner' },
      { ...model('joined', 'anthropic', 'system', other), model: 'deepseek-reasoner@joined' },
      { ...model('legacy', 'anthropic', 'system', other), model: 'legacy' },
      { ...model('versioned', 'anthropic', 'system', other), model: 'gemini-1.5-pro@001' },
    ],
  })
  await f.sync.refresh()
  assert.equal(f.registry.runtimeConfig('bare')?.model, 'deepseek-reasoner@bare')
  assert.equal(f.registry.runtimeConfig('joined')?.model, 'deepseek-reasoner@joined')
  assert.equal(f.registry.runtimeConfig('legacy')?.model, 'legacy', 'a directory that only carries the id has no upstream name to prepend')
  assert.equal(f.registry.runtimeConfig('versioned')?.model, 'gemini-1.5-pro@001@versioned', 'an @ inside the upstream name is not a suffix')
  assert.equal(upstreamModel({ id: 'joined', model: 'deepseek-reasoner@joined' }), 'deepseek-reasoner')
  assert.equal(upstreamModel({ id: 'versioned', model: 'gemini-1.5-pro@001' }), 'gemini-1.5-pro@001')
  assert.equal(gatewayModel({ id: 'joined', model: 'deepseek-reasoner@joined' }), 'deepseek-reasoner@joined')
  assert.deepEqual(f.registry.runtimeConfig('joined', { enabled: true, effort: 'xhigh' })?.thinking, { enabled: true, effort: 'xhigh' }, 'DeepSeek through the Anthropic protocol keeps its own efforts')
  assert.throws(() => f.registry.runtimeConfig('versioned', { enabled: true, effort: 'xhigh' }))
  assert.equal(JSON.stringify(f.registry.list()).includes('@bare'), false, 'the listing keeps the directory value; only the engine config is rewritten')
})

test('invocation thinking stays independent from the model directory and otherwise defaults to medium', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  const requestCount = f.requests.length
  for (const [id, thinking] of [
    ['system', { enabled: true, effort: 'xhigh' }],
    ['own', { enabled: false }],
    ['shared', { enabled: true, effort: 'max' }],
  ] as const) {
    assert.deepEqual(f.registry.runtimeConfig(id, thinking)?.thinking, thinking)
    assert.deepEqual(f.registry.runtimeConfig(id)?.thinking, { enabled: true, effort: 'medium' })
    assert.equal('thinking' in f.registry.list().find((m) => m.id === id)!, false)
  }
  assert.deepEqual(f.registry.runtimeConfig('own', { enabled: true })?.thinking, { enabled: true, effort: 'medium' })
  assert.throws(() => validateThinking('anthropic', { enabled: true, effort: 'xhigh' }))
  assert.throws(() => validateThinking('openai_responses', { enabled: true, effort: 'max' }))
  assert.equal(f.requests.length, requestCount)
  assert.deepEqual(readdirSync(f.profile), [])
})

test('a saved model is tested through the gateway, using the gateway key and the upstream@id wire name', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  assert.deepEqual(f.registry.gatewayTarget('own'), {
    protocol: 'openai_responses',
    base_url: 'https://gateway.invalid/v1',
    api_key: 'synthetic-gateway-key',
    model_id: 'gateway-own@own',
  })
  // 生图模型不参与对话，也不能试调用；不存在的 id 同样没有目标
  assert.equal(f.registry.gatewayTarget('missing'), null)
})

test('POST creates duplicate names, PUT retains blank keys and stable references, DELETE targets one id', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  const a = await f.sync.saveModel(null, input)
  const b = await f.sync.saveModel(null, input)
  assert.notEqual(a.id, b.id)
  f.local.setDefaultModel(a.id)
  await f.sync.saveModel(a.id, { ...input, display_name: 'Renamed', api_key: '' })
  assert.equal(f.registry.defaultId(), a.id)
  assert.equal(f.edits.get(a.id)?.api_key, 'synthetic-upstream-key')
  assert.equal(f.registry.runtimeConfig(a.id)?.model, `gateway-${a.id}@${a.id}`)
  const edit = await f.sync.getModel(a.id)
  assert.equal(edit.model_id, 'upstream-name')
  assert.equal('api_key' in edit, false)
  await f.sync.deleteModel(a.id)
  assert.equal(
    f.registry.list().some((m) => m.id === a.id),
    false,
  )
  assert.equal(
    f.registry.list().some((m) => m.id === b.id),
    true,
  )
  assert.equal(
    readdirSync(f.profile).some((name) => name.endsWith('.db')),
    false,
  )
  assert.equal(f.requests.find((r) => r.method === 'POST' && r.path === '/api/v1/models')?.body.model_id, 'upstream-name')
})

test('batch creation validates every input first, reports each result and refreshes the directory once', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  const creating = input as CreateUserModelInput
  const posts = () => f.requests.filter((r) => r.method === 'POST' && r.path === '/api/v1/models').length
  await assert.rejects(f.sync.createModels([creating, { ...creating, api_key: '' }]), /API key is required/)
  assert.equal(posts(), 0, 'one invalid entry blocks the whole batch before any request')
  await assert.rejects(f.sync.createModels([]), /1–50/)
  f.setReject((request) => request.method === 'POST' && request.body?.display_name === 'Second')
  const before = f.requests.length
  const results = await f.sync.createModels([creating, { ...creating, display_name: 'Second' }, { ...creating, display_name: 'Third', model_id: ' third-upstream ' }])
  const after = f.requests.slice(before)
  assert.deepEqual(after.map((r) => [r.method, r.path]), [['POST', '/api/v1/models'], ['POST', '/api/v1/models'], ['POST', '/api/v1/models'], ['GET', '/api/v1/models']])
  assert.equal(after[2].body.model_id, 'third-upstream', 'inputs are normalised like single saves')
  assert.deepEqual(results.map((r) => [r.index, typeof r.id, r.error ? 'failed' : 'ok']), [[0, 'string', 'ok'], [1, 'undefined', 'failed'], [2, 'string', 'ok']])
  assert.match(results[1].error!, /HTTP 400/)
  assert.doesNotMatch(results[1].error!, /synthetic-upstream-key/)
  assert.ok(f.registry.list().some((m) => m.display_name === 'Third'), 'the refreshed directory carries the new models')
})

test('ETags are coupled to memory documents and a cold runtime fetches a full directory', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  await f.sync.refresh()
  assert.deepEqual(
    f.requests.filter((r) => r.path === '/api/v1/models').map((r) => r.etag),
    [null, 'v1'],
  )
  const cold = new ConfigSync({ api: new AgentApi('https://server.invalid', async () => 'synthetic-oauth'), userId: owner, deviceName: 'test', keys: f.keys })
  await cold.refresh()
  assert.equal(f.requests.filter((r) => r.path === '/api/v1/models').at(-1)?.etag, null)
  cold.stop()
})

test('failed writes do not queue local changes or leak secrets in errors', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  f.setFail(true)
  await assert.rejects(f.sync.saveModel(null, input), (error) => error instanceof Error && error.message.includes('503') && !error.message.includes(input.api_key!))
  assert.equal(f.registry.list().length, 3)
  assert.deepEqual(readdirSync(f.profile), [])
})

test('invalid create and editing other users cannot mutate the server', async (t) => {
  const f = fixture(t)
  await assert.rejects(f.sync.saveModel(null, { ...input, api_key: '' }))
  await assert.rejects(f.sync.saveModel(null, { ...input, advanced_config: { ...input.advanced_config, max_output_tokens: 0 } }))
  await f.sync.refresh()
  await assert.rejects(f.sync.saveModel('shared', input))
  assert.equal(
    f.requests.some((r) => r.method === 'PUT'),
    false,
  )
})

test('a malformed replacement does not commit its ETag or partial models', async (t) => {
  const f = fixture(t)
  await f.sync.refresh()
  f.setDirectory({
    version: 'v2',
    model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
    models: [model('first', 'anthropic', 'system', other), model('first', 'anthropic', 'system', other)],
  })
  await f.sync.refresh()
  assert.equal(f.sync.status().state, 'error')
  assert.equal(f.sync.status().version, 'v1')
  assert.deepEqual(
    f.registry.list().map((m) => m.id),
    ['system', 'own', 'shared'],
  )
})

test('image models are retained in directory order but excluded from chat model selection', async (t) => {
  const f = fixture(t)
  const image = (id: string): AgentModel => ({
    id,
    model: `image-router@${id}`,
    display_name: id,
    protocol: 'image_generation',
    kind: 'image',
    ownership_type: 'system',
    user: { id: other, name: 'Admin' },
    context_window_tokens: 0,
    max_output_tokens: 0,
    supports_vision: false,
    credit_multiplier: 1,
    image_config: { qualities: ['1K'], aspect_ratios: ['1:1'], default_quality: '1K', default_aspect_ratio: '1:1', operations: ['generate', 'edit'] },
    image_pricing: { base_credits_per_image: '1' },
  })
  f.setDirectory({ version: 'images', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [model('text', 'anthropic', 'system', other), image('image-first'), image('image-second')] })
  await f.sync.refresh()
  assert.equal(f.sync.imageModel()?.id, 'image-first')
  assert.deepEqual(f.registry.list().map(item => item.id), ['text', 'image-first', 'image-second'])
  assert.deepEqual(f.registry.chatModels().map(item => item.id), ['text'])
  assert.equal(f.registry.runtimeConfig('image-first'), null)
})

test('gateway keys rotate before expiry and logout clears credentials before further refreshes', async (t) => {
  const f = fixture(t)
  await f.keys.set({ id: 'old-key', api_key: 'old-secret', key_prefix: 'old', scopes: [], expires_at: new Date(Date.now() + 60_000).toISOString() })
  await f.sync.refresh()
  assert.equal(
    f.requests.some((r) => r.path === '/api/v1/api-keys/old-key/rotate' && r.method === 'POST'),
    true,
  )
  assert.equal(f.registry.runtimeConfig('own')?.api_key, 'synthetic-gateway-key')
  await f.sync.revokeKey()
  assert.equal(f.keys.get(), null)
  assert.equal(f.registry.runtimeConfig('own'), null)
  const before = f.requests.length
  await f.sync.refresh()
  assert.equal(f.requests.length, before)
})

test('failed gateway credential persistence never publishes a usable model configuration', async (t) => {
  const f = fixture(t)
  const sync = new ConfigSync({
    api: new AgentApi('https://server.invalid', async () => 'synthetic-oauth'),
    userId: owner,
    deviceName: 'test',
    keys: {
      get: () => null,
      set: async () => {
        throw new Error('storage unavailable')
      },
    },
  })
  await sync.refresh()
  assert.equal(sync.status().state, 'error')
  assert.equal(new ModelRegistry(f.local, sync).runtimeConfig('own'), null)
  sync.stop()
})

test('user-shaped model responses load and preserve system, mine and shared ownership through edits', async t => {
  const f = fixture(t)
  await f.sync.refresh()
  assert.equal(f.sync.status().state, 'ok')
  const list = f.registry.list()
  assert.deepEqual(list.map(model => model.source), ['system', 'mine', 'shared'])
  assert.deepEqual(list.map(model => model.user?.id), [other, owner, other])
  assert.equal(list[0].user.id, other)
  assert.equal(list[1].user.id, owner)
  assert.deepEqual(list[2].user, { id: other, name: 'Colleague' })
  assert.equal(f.registry.runtimeConfig('own')?.model, 'gateway-own@own')
  assert.equal((await f.sync.getModel('own')).user?.id, owner)
  const saved = await f.sync.saveModel('own', { ...input, display_name: 'Updated', api_key: '' })
  assert.equal(saved.user?.id, owner)
  assert.equal(f.registry.list().find(model => model.id === 'own')?.source, 'mine')
  f.edits.set('shared', input)
  const writes = f.requests.filter(request => request.method === 'PUT').length
  await assert.rejects(f.sync.saveModel('shared', input), /not owned/)
  assert.equal(f.requests.filter(request => request.method === 'PUT').length, writes, 'another user’s nested identity never grants edit access')
})

test('model responses use user identity and reject broken identities', () => {
  const item: any = { ...model('example', 'anthropic', 'user', other), user: { id: other, name: 'Colleague' } }
  const directory = { version: 'v1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [item] }
  const before = JSON.stringify(directory)
  assert.equal(validateDirectory(directory).models[0].user?.id, other)
  assert.equal(JSON.stringify(directory), before)
  assert.equal(validateDirectory({ ...directory, models: [{ ...item, user: null }] }).models.length, 1, '系统模型可以不带所有者')
  const skipped: string[] = []
  const tolerant = validateDirectory({ ...directory, models: [{ ...item, id: 'team', ownership_type: 'team' }, { ...item, id: 'bad-user', user: { id: 7 } }, { ...item, id: 'no-owner', ownership_type: undefined }, item] }, owner, (id, reason) => skipped.push(`${id}:${reason}`))
  assert.deepEqual(tolerant.models.map(m => m.id), ['team', 'example'], '服务端新增的归属类型不会让整份目录失效')
  assert.deepEqual(skipped, ['bad-user:user.id', 'no-owner:ownership_type'])
  assert.throws(() => validateDirectory({ ...directory, models: [{ ...item, id: '' }] }), /entry #1: id/)
  assert.throws(() => validateDirectory({ ...directory, models: [item, { ...item, model: 'gateway-duplicate' }] }), /entry #2: id/)
})

test('image models stay in the directory while unknown kinds and protocols are dropped one by one', () => {
  const text = model('text', 'anthropic', 'system', owner)
  // 服务端的生图模型：kind 为 image、协议 image_generation，上下文和最大输出都是 0
  const image: any = { ...model('image', 'image_generation' as any, 'system', owner), kind: 'image', context_window_tokens: 0, max_output_tokens: 0 }
  // 旧服务端可能不带 kind，只能靠协议认出来
  const legacyImage: any = { ...model('legacy-image', 'image_generation' as any, 'system', owner), kind: undefined, context_window_tokens: 0, max_output_tokens: 0 }
  const future: any = { ...model('future', 'openai_chat_completions', 'system', owner), kind: 'audio' }
  const brokenImage: any = { ...image, id: 'broken-image', credit_multiplier: -1 }
  const freeImage: any = { ...image, id: 'free-image', credit_multiplier: 0, image_config: { operations: ['generate', 'inpaint'] } }
  const skipped: string[] = []
  const directory = { version: 'v1', model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' }, models: [image, text, legacyImage, future, brokenImage, freeImage] }
  const result = validateDirectory(directory, owner, (id, reason) => skipped.push(`${id}:${reason}`))
  assert.deepEqual(result.models.map(m => m.id), ['image', 'text', 'legacy-image', 'free-image'], '生图模型留在目录里；免费模型和新增的生图操作不影响可用性')
  assert.deepEqual(skipped, ['future:kind audio', 'broken-image:capabilities'], '只有不认识的类型和用不了的非对话模型被丢掉')
  skipped.length = 0
  const chat = validateDirectory({ ...directory, models: [{ ...text, id: 'broken', max_output_tokens: 0 }, { ...text, id: 'free', credit_multiplier: 0 }, text] }, owner, (id, reason) => skipped.push(`${id}:${reason}`))
  assert.deepEqual(chat.models.map(m => m.id), ['free', 'text'], '容量非法的对话模型只跳过自身，其余模型照常可用')
  assert.deepEqual(skipped, ['broken:capabilities max_output_tokens'])
})

test('image models never become a conversation model', async (t) => {
  const f = fixture(t)
  f.setDirectory({
    version: 'v2',
    model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
    models: [{ ...model('poster', 'image_generation' as any, 'system', owner), kind: 'image', context_window_tokens: 0, max_output_tokens: 0 } as any, model('chat', 'anthropic', 'system', owner)],
  })
  await f.sync.refresh()
  assert.deepEqual(f.registry.list().map(m => m.id), ['poster', 'chat'], '目录照常展示生图模型')
  assert.deepEqual(f.registry.chatModels().map(m => m.id), ['chat'])
  assert.equal(f.registry.defaultId(), 'chat', '默认模型不会落到生图模型上')
  assert.equal(f.registry.runtimeConfig('poster'), null, '生图模型给不出引擎配置，会话也就选不到它')
  assert.ok(f.registry.runtimeConfig('chat'))
})
