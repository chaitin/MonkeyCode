import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as acp from '@agentclientprotocol/sdk'
import { Runtime } from '../runtime.ts'
import type { Engine, EngineCreateSessionParams, EngineResourceConfig } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { AgentApi } from './api.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { ResourceSync } from '../sync/resources.ts'

// 服务端删掉或重建资源后，客户端目录最多要 5 分钟才刷新；这期间新建会话拿旧 id 去 resolve 会被 404。
// 运行时应当先同步一次目录再重试，而不是把 HTTP 404 原样抛给界面。

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'monkeyai-resolve-retry-'))
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const owner = randomUUID(), expertId = 'expert-1'
  let generation = 1, alwaysMissing = false
  const ruleId = (n: number) => 'rule-' + n
  const requests: string[] = []
  const resolutions: { expert_id?: string; rule_ids?: string[] }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    const path = new URL(url).pathname, method = options.method ?? 'GET'
    requests.push(`${method} ${path}`)
    if (path === '/api/v1/models') return Response.json({ version: 'models', model_gateway: { base_url: 'https://server.invalid/v1', authentication: 'api_key' }, models: [{ id: 'model', model: 'wire-model', display_name: 'Model', protocol: 'anthropic', ownership_type: 'user', user: { id: owner, name: 'Owner' }, context_window_tokens: 2000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }] })
    if (path === '/api/v1/rules') return Response.json({ version: 'rules-' + generation, rules: [{ id: ruleId(generation), name: 'Team rule', content: 'Always apply.', sha256: 'sha-' + generation, required: true, ownership_type: 'system', revision: generation }] })
    if (path === '/api/v1/skills') return Response.json({ version: 'skills', skills: [] })
    if (path === '/api/v1/experts') return Response.json({ version: 'experts', experts: [{ id: expertId, name: 'Server expert', version: 'v1', ownership_type: 'system', revision: 1, manifest_path: `/api/v1/experts/${expertId}/manifest`, available: true, issues: [] }] })
    if (path === `/api/v1/experts/${expertId}/manifest`) return Response.json({ expert_id: expertId, name: 'Server expert', version: 'v1', prompt: 'Expert instructions', default_model_id: 'model', rules: [], skills: [], connectors: [], available: true, issues: [] })
    if (path === '/api/v1/connectors') return Response.json({ version: 'connectors', connectors: [] })
    if (path === '/api/v1/resources/resolve') {
      const input = JSON.parse(options.body as string) as { expert_id?: string; rule_ids?: string[] }
      resolutions.push(input)
      // 服务端只认识当前这一代的规则 id，旧 id 一律 404
      if (alwaysMissing || (input.rule_ids ?? []).some((id) => id !== ruleId(generation))) return new Response(null, { status: 404 })
      return Response.json({ expert_id: input.expert_id ?? '', prompt: '', version: 'resolved', available: true, rules: [], skills: [], connectors: [], issues: [] })
    }
    throw new Error(`Unexpected fixture request: ${method} ${path}`)
  })
  const api = new AgentApi('https://server.invalid', async () => 'access-token')
  const resources = new ResourceSync({ userId: owner, profileDir: root, api })
  const sync = new ConfigSync({ api, resources, userId: owner, deviceName: 'test', keys: { get: () => ({ id: 'key', api_key: 'gateway-secret', key_prefix: 'prefix', scopes: ['model:invoke', 'mcp:invoke'], expires_at: null }), set: async () => {} } })
  await sync.refresh()
  const created: EngineCreateSessionParams[] = []
  const configs = new Map<string, EngineResourceConfig>()
  const info = { name: 'test', version: '1', protocolVersion: '1', capabilities: [] }
  const engine = Object.assign(new EventEmitter(), {
    info,
    start: async () => info,
    stop: async () => {},
    listExperts: async () => [],
    destroySession: async () => {},
    deleteSession: async () => false,
    createSession: async (params: EngineCreateSessionParams) => {
      created.push(params)
      const sessionId = randomUUID()
      configs.set(sessionId, params.resourceConfig)
      return { sessionId, model: 'wire-model', expertId: params.expertId, contextWindow: 32000, resources: { revision: params.resourceConfig.revision, state_version: 1, items: [] } }
    },
    updateResources: async (id: string, config: EngineResourceConfig) => { configs.set(id, config) },
    listResources: async (id: string) => ({ revision: configs.get(id)!.revision, state_version: configs.get(id)!.revision + 1, items: [] }),
    switchModel: async () => ({ model: 'wire-model', contextWindow: 32000 }),
  }) as unknown as Engine
  const runtime = new Runtime({ engine, profileDir: root, local: new LocalConfig(root, Buffer.alloc(32, 1)), configSync: sync, resourceSync: resources })
  const connection = acp.client({ name: 'resolve-retry' }).connect(runtime.app)
  t.after(async () => {
    connection.close()
    await runtime.shutdown()
    rmSync(root, { recursive: true, force: true })
  })
  await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
  const create = () => connection.agent.request(acp.methods.agent.session.new, { cwd: workspace, mcpServers: [], _meta: { model: 'model', profile: expertId } }) as Promise<{ sessionId: string }>
  const ruleFetches = () => requests.filter((r) => r === 'GET /api/v1/rules').length
  const detail = (error: unknown) => String((error as { data?: { details?: string } }).data?.details ?? (error as Error).message)
  return {
    create, ruleFetches, detail, requests, resolutions, created, ruleId,
    setGeneration: (value: number) => { generation = value },
    setAlwaysMissing: (value: boolean) => { alwaysMissing = value },
  }
}

test('a 404 from resource resolution syncs the catalog and retries once; a persistent 404 becomes a readable error', async (t) => {
  const { create, ruleFetches, detail, resolutions, created, ruleId, setGeneration, setAlwaysMissing } = await setup(t)
  // 服务端把团队规则重建成了新 id，客户端还没到下一次轮询
  setGeneration(2)
  const fetchesBefore = ruleFetches()
  const session = await create()
  assert.ok(session.sessionId)
  assert.equal(resolutions.length, 2, 'the first resource update reuses the resolution made for session/new')
  assert.deepEqual(resolutions.slice(0, 2).map((r) => r.rule_ids), [[ruleId(1)], [ruleId(2)]], 'the retry sends the freshly synced rule id')
  assert.equal(ruleFetches(), fetchesBefore + 1, 'exactly one catalog sync happens between the two attempts')
  assert.equal(created.length, 1)
  const rules = JSON.stringify(created[0].resourceConfig.rules)
  assert.ok(rules.includes(ruleId(2)) && !rules.includes(ruleId(1)), 'the engine receives the current rule, not the stale one')

  // 同步之后仍然 404：只重试一次，并给出可读的提示而不是 HTTP 原文
  setAlwaysMissing(true)
  const attempts = resolutions.length
  await assert.rejects(create(), (error: unknown) => /HTTP 404/.test(detail(error)) && /重新选择/.test(detail(error)))
  assert.equal(resolutions.length, attempts + 2, 'one retry, then give up')
  assert.equal(created.length, 1, 'no engine session is created for the failed attempt')
})

test('creating a session with a server expert resolves connections once and confirms the expert without refetching', async (t) => {
  const { create, requests, resolutions } = await setup(t)
  const manifests = () => requests.filter((r) => r.endsWith('/manifest')).length
  await create()
  assert.equal(resolutions.length, 1, 'session/new and its first resource update share one resolution')
  assert.equal(manifests(), 1)
  await create()
  assert.equal(resolutions.length, 2)
  assert.equal(manifests(), 1, 'a prepared expert version is not fetched again')
})
