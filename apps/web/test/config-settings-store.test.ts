/**
 * [INPUT]: 依赖真实设置 store、配置回执、可延迟的正文读取与会话思考档位适配。
 * [OUTPUT]: 验证初次读取期间的通知、本机诊断与配置快照分流、迟到诊断读取保留日志开关回执、广播与回执共享快照、配置保存后的读取失败、后续单项偏好修改及旧设备写入保护、并发默认选库、批量结果、默认目标预算及账号切换；凭证记忆与其他偏好串行保存。远程规则及模型写入在配置读取完成前返回回执。
 * [POS]: 配置回执到界面的接线回归；不将显示同步失败当作写入失败。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { CreateUserModelInput, ModelCreateResult, DefaultResourceChange } from '@monkeyai/protocol'
import { isChatModel } from '@monkeyai/protocol/models'
import type { ClientContext } from '@agentclientprotocol/sdk'
import type { ConfigView, RuntimeStatus } from '../src/features/settings/store'
import { createSourceLoader } from './helpers/load-source.ts'
import { thinkingChoices, thinkingForModel } from '../src/features/sessions/thinking.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const ref = (viewRevision: number) => ({ _meta: { configRead: { version: 1, viewRevision } } })
function fixture(transport: 'relay' | 'local' = 'relay') {
  let server = { viewRevision: 1, defaultResourceChanges: true, goals: { default_token_budget: 200_000_000 }, resourcePreferences: { enabled: {}, tool_states: {}, connector_bindings: {}, builtin_tools: {} }, server: { connectors: [] }, skillPackages: [] } as unknown as ConfigView
  const requests: { method: string; params: Record<string, unknown> }[] = []
  const reads: number[] = []
  const fresh = async () => { server = { ...server, viewRevision: server.viewRevision + 1 }; return structuredClone(server) }
  let read: () => Promise<ConfigView> = fresh
  const results: ModelCreateResult[] = [{ index: 0, id: 'created-model' }, { index: 1, error: 'invalid_model' }]
  let resourceResult: unknown
  let remember: () => Promise<void> = async () => {}
  const agent = { request: async (method: string, params: Record<string, unknown>) => {
    requests.push({ method, params })
    if (method === '_monkeyai/preferences/connector-credential/set') {
      await remember()
      if (server.resourcePreferences.connector_bindings[String(params.connectorId)] !== params.credentialId) delete server.resourcePreferences.tool_states['server/' + String(params.connectorId)]
      server.resourcePreferences.connector_bindings[String(params.connectorId)] = String(params.credentialId)
      server = { ...server, viewRevision: server.viewRevision + 1 }
      return { ...params, viewRevision: server.viewRevision }
    }
    if (method === '_monkeyai/resources/save') return resourceResult
    if (method === '_monkeyai/resources/delete') return { config: ref(server.viewRevision + 1) }
    server = { ...server, viewRevision: server.viewRevision + 1 }
    if (method === '_monkeyai/config/goals/set') server.goals = { default_token_budget: params.default_token_budget as number | null ?? 200_000_000 }
    if (method === '_monkeyai/resources/preferences/change') {
      const change = params.change as DefaultResourceChange
      if (change.kind === 'resource') server.resourcePreferences.enabled[change.id] = change.enabled
      if (change.kind === 'knowledge_base') {
        const ids = new Set(server.resourcePreferences.knowledge_base_ids)
        if (change.enabled) ids.add(change.id)
        else ids.delete(change.id)
        server.resourcePreferences.knowledge_base_ids = [...ids]
      }
    }
    if (method === '_monkeyai/config/models/create-many') return { results, config: ref(server.viewRevision) }
    return ref(server.viewRevision)
  } }
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent },
    '@/services/host': { host: {}, windowTarget: () => ({ transport }) },
    '@/services/acp/config-reads': { clientConfigReads: { read: async (_: unknown, minimum: number) => { reads.push(minimum); return read() } } },
  })
  const { useSettings } = loader.load(loader.source('features/settings/store.ts')) as typeof import('../src/features/settings/store')
  const operations = loader.load(loader.source('services/acp/operations.ts')) as typeof import('../src/services/acp/operations')
  return { store: useSettings, requests, reads, results, fresh, operations, agent: agent as unknown as ClientContext, resource: (value: unknown) => { resourceResult = value }, server: () => server, setRead: (value: typeof read) => { read = value }, setRemember: (value: typeof remember) => { remember = value } }
}

test('旧自建模型没有档位列表时沿用引擎选项，目录明示关闭只影响默认值', async () => {
  const f = fixture()
  const mine = {
    id: 'mine', model: 'deepseek-flash@mine', display_name: 'deepseek-flash', protocol: 'anthropic',
    source: 'mine', ownership_type: 'user', user: { id: 'me', name: 'Me' }, ready: true,
    context_window_tokens: 200000, max_output_tokens: 32000, credit_multiplier: 1,
    supports_vision: true,
  } as const
  const read = async (model: ConfigView['models']['all'][number]) => {
    f.server().models = { all: [model], default_model_id: mine.id, thinking: {}, status: null }
    await f.store.getState().load()
    const selected = f.store.getState().config!.models.all[0]
    assert.ok(isChatModel(selected))
    return selected
  }
  const legacy = await read(mine)
  assert.deepEqual(thinkingChoices(legacy), ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
  assert.deepEqual(thinkingForModel({ enabled: true, effort: 'high' }, legacy), { enabled: true, effort: 'high' })
  const disabled = await read({ ...mine, supports_reasoning: false })
  assert.deepEqual(thinkingChoices(disabled), thinkingChoices(legacy))
  assert.deepEqual(thinkingForModel(null, disabled), { enabled: false })
  const configured = await read({ ...mine, supports_reasoning: true, reasoning: { supported_efforts: ['high'], default_effort: 'high' } })
  assert.deepEqual(thinkingChoices(configured), ['off', 'high'])
  const future = await read({ ...configured, reasoning: { ...configured.reasoning!, default_effort: 'future' as never } })
  assert.deepEqual(thinkingChoices(future), thinkingChoices(legacy))
})

test('首次读取期间的变更通知会补读，未使用配置的窗口不发请求', async () => {
  const f = fixture()
  const loader = createSourceLoader({
    '@/features/settings/store': { useSettings: f.store },
    '@/features/settings/removed-skills': {},
    '@/features/sessions/store': {},
    '@/entities/account/store': { useAuth: { subscribe() {} } },
    '@/features/billing/store': {},
    '@/services/host': { host: {} },
  })
  const hooks = (loader.load(loader.source('features/sessions/hooks.ts')) as typeof import('../src/features/sessions/hooks')).sessionsHooks
  const { composeStores } = loader.load(loader.source('app/compose.ts')) as typeof import('../src/app/compose')
  composeStores()
  hooks.onConfigChanged()
  assert.equal(f.reads.length, 0)
  const previous = structuredClone(f.server())
  let finish!: (view: ConfigView) => void
  f.setRead(() => new Promise(resolve => { finish = resolve }))
  const initial = f.store.getState().load()
  await tick()
  const latest = await f.fresh()
  f.setRead(async () => latest)
  hooks.onConfigChanged()
  hooks.onConfigChanged()
  finish(previous)
  await initial
  assert.equal(f.reads.length, 2)
  assert.equal(f.store.getState().config?.viewRevision, latest.viewRevision)
  f.store.getState().reset()
  hooks.onConfigChanged()
  assert.equal(f.reads.length, 2, '重置后继续按需读取')
  f.setRead(async () => { throw new Error('config_read_failed') })
  await f.store.getState().load()
  assert.equal(f.store.getState().config, null)
  f.setRead(f.fresh)
  hooks.onConfigChanged()
  await tick()
  assert.ok(f.store.getState().config, '首次读取失败后，下一次通知仍能恢复视图')
})

test('加载配置和响应变更都不读取本机运行状态', async () => {
  const f = fixture('local')
  await f.store.getState().load()
  f.store.getState().onConfigChanged()
  await tick()
  assert.equal(f.reads.length, 2)
  assert.equal(f.requests.length, 0)
  await f.store.getState().loadStatus()
  assert.deepEqual(f.requests.map(r => r.method), ['_monkeyai/runtime/status'])
})

test('诊断读取迟到时保留已确认的日志开关，同时更新引擎状态', async t => {
  const f = fixture('local')
  const status: RuntimeStatus = { engine: null, engineBin: null, engineDir: '/engine', profileDir: '/profile', sessions: [], requestLogging: { enabled: false } }
  f.store.setState({ status })
  let finish!: (value: RuntimeStatus) => void
  const pending = new Promise<RuntimeStatus>(resolve => { finish = resolve })
  t.mock.method(f.agent, 'request', (method: string) => {
    if (method === '_monkeyai/runtime/status') return pending
    assert.equal(method, '_monkeyai/runtime/request-logging/set')
    return Promise.resolve({ enabled: true })
  })
  const read = f.store.getState().loadStatus()
  await tick()
  await f.store.getState().setRequestLogging(true)
  finish({ ...status, engine: { name: 'ohmyagent', version: '2', protocolVersion: '1', capabilities: [] } })
  await read
  assert.equal(f.store.getState().status?.requestLogging?.enabled, true)
  assert.equal(f.store.getState().status?.engine?.version, '2')
})

test('older devices keep their configuration readable and receive no full preference write', async () => {
  const f = fixture()
  await f.store.getState().load()
  f.store.setState({ config: { ...f.server(), defaultResourceChanges: undefined } })
  await assert.rejects(f.store.getState().setResourceEnabled('rule/first', true), /default_resource_changes_unavailable/)
  assert.equal(f.requests.length, 0)
})

test('credential memory serializes with defaults without enabling connections or changing sessions', async () => {
  const f = fixture()
  await f.store.getState().load()
  await Promise.all([
    f.store.getState().rememberConnectorCredential('docs', 'work'),
    f.store.getState().setKnowledgeBaseEnabled('kb-a', true),
    f.store.getState().rememberConnectorCredential('docs', 'personal'),
    f.store.getState().setResourceEnabled('rule/first', true),
  ])
  assert.deepEqual(f.server().resourcePreferences.connector_bindings, { docs: 'personal' })
  assert.deepEqual(f.store.getState().config?.resourcePreferences.connector_bindings, { docs: 'personal' })
  assert.deepEqual(f.server().resourcePreferences.knowledge_base_ids, ['kb-a'])
  assert.deepEqual(f.server().resourcePreferences.enabled, { 'rule/first': true })
  assert.ok(f.requests.every(request => !request.method.startsWith('_monkeyai/session/')))
})

test('a config read started before confirmation cannot erase the remembered credential', async () => {
  const f = fixture()
  await f.store.getState().load()
  const stale = structuredClone(f.store.getState().config!)
  let finish!: (config: ConfigView) => void
  f.setRead(() => new Promise(resolve => { finish = resolve }))
  const loading = f.store.getState().load()
  await tick()
  await f.store.getState().rememberConnectorCredential('docs', 'work')
  finish(stale)
  await loading
  assert.deepEqual(f.store.getState().config?.resourcePreferences.connector_bindings, { docs: 'work' })
  f.setRead(f.fresh)
  await f.store.getState().setResourceEnabled('rule/first', true)
  assert.deepEqual(f.server().resourcePreferences.connector_bindings, { docs: 'work' })
})

test('failed credential memory preserves the previous choice and can retry', async () => {
  const f = fixture()
  await f.store.getState().load()
  await f.store.getState().rememberConnectorCredential('docs', 'work')
  f.setRemember(async () => { throw new Error('Disk full') })
  await assert.rejects(f.store.getState().rememberConnectorCredential('docs', 'personal'), /Disk full/)
  assert.deepEqual(f.store.getState().config?.resourcePreferences.connector_bindings, { docs: 'work' })
  f.setRemember(async () => {})
  await f.store.getState().rememberConnectorCredential('docs', 'personal')
  assert.deepEqual(f.store.getState().config?.resourcePreferences.connector_bindings, { docs: 'personal' })
})

test('account changes discard late credential memory responses', async () => {
  const f = fixture()
  await f.store.getState().load()
  let finish!: () => void
  f.setRemember(() => new Promise(resolve => { finish = resolve }))
  const saving = f.store.getState().rememberConnectorCredential('docs', 'work')
  const rejected = assert.rejects(saving, /Account changed/)
  await tick()
  f.store.getState().reset()
  finish()
  await rejected
  assert.equal(f.store.getState().config, null)
})

test('knowledge defaults serialize with other preferences, deduplicate and preserve unrelated choices', async () => {
  const f = fixture()
  await f.store.getState().load()
  await Promise.all([
    f.store.getState().setKnowledgeBaseEnabled('kb-a', true),
    f.store.getState().setKnowledgeBaseEnabled('kb-b', true),
    f.store.getState().setResourceEnabled('rule/first', true),
  ])
  assert.deepEqual(f.server().resourcePreferences.knowledge_base_ids, ['kb-a', 'kb-b'])
  assert.deepEqual(f.server().resourcePreferences.enabled, { 'rule/first': true })
  await f.store.getState().setKnowledgeBaseEnabled('kb-a', true)
  assert.deepEqual(f.server().resourcePreferences.knowledge_base_ids, ['kb-a', 'kb-b'])
  await f.store.getState().setKnowledgeBaseEnabled('kb-a', false)
  assert.deepEqual(f.server().resourcePreferences.knowledge_base_ids, ['kb-b'])
  await f.store.getState().setKnowledgeBaseEnabled('kb-b', false)
  assert.deepEqual(f.server().resourcePreferences.knowledge_base_ids, [])
  assert.deepEqual(f.store.getState().config?.resourcePreferences.enabled, { 'rule/first': true })
  assert.equal(f.store.getState().needsRestart, false)
  assert.ok(f.requests.every(request => request.method === '_monkeyai/resources/preferences/change'))
})

test('preference changes survive read failures and submit only the edited key', async () => {
  const f = fixture()
  await f.store.getState().load()
  f.setRead(async () => { throw new Error('config_read_failed') })
  await f.store.getState().setResourceEnabled('rule/first', true)
  assert.equal(f.requests.length, 1)
  assert.equal(f.server().resourcePreferences.enabled['rule/first'], true)
  assert.equal(f.store.getState().error, 'config_read_failed')
  await f.store.getState().setResourceEnabled('rule/second', true)
  assert.deepEqual(f.requests[1].params, { change: { kind: 'resource', id: 'rule/second', enabled: true } })
  f.setRead(f.fresh)
  await f.store.getState().load()
  assert.deepEqual(f.store.getState().config?.resourcePreferences.enabled, { 'rule/first': true, 'rule/second': true })
  assert.equal(f.store.getState().error, null)
})

test('batch results remain available even when the updated configuration cannot be displayed', async () => {
  const f = fixture()
  await f.store.getState().load()
  f.setRead(async () => { throw new Error('config_read_failed') })
  assert.deepEqual(await f.store.getState().createModels([]), f.results)
  await tick()
  assert.equal(f.requests.length, 1)
  assert.equal(f.store.getState().error, 'config_read_failed')
})

test('模型增删改与批量创建在执行设备的配置读取阻塞时仍返回', async () => {
  const f = fixture()
  await f.store.getState().load()
  let finish!: (config: ConfigView) => void
  f.setRead(() => new Promise(resolve => { finish = resolve }))
  const model: CreateUserModelInput = { model_id: 'test', display_name: 'Test', protocol: 'openai_responses', base_url: 'https://models.example', api_key: 'fixture', advanced_config: { context_window_tokens: 8192, max_output_tokens: 1024, supports_vision: false } }
  await f.store.getState().saveModel(model)
  await f.store.getState().saveModel(model, 'item')
  await f.store.getState().deleteModel('item')
  assert.deepEqual(await f.store.getState().createModels([]), f.results)
  assert.equal(f.requests.length, 4)
  assert.ok(f.requests.every(request => (request.params._meta as { catalogRefresh?: string }).catalogRefresh === 'background'))
  f.setRead(f.fresh)
  finish(await f.fresh())
  await tick()
})

test('an older background read cannot replace the view after a newer accepted configuration receipt', async () => {
  const f = fixture()
  await f.store.getState().load()
  const stale = structuredClone(f.server())
  let finish!: (value: ConfigView) => void
  f.setRead(() => new Promise(resolve => { finish = resolve }))
  const background = f.store.getState().load()
  await tick()
  f.setRead(async () => { throw new Error('config_read_failed') })
  const saving = f.store.getState().setResourceEnabled('rule/new', true)
  await tick()
  assert.equal(f.reads.length, 2, 'write confirmation shares the in-flight read')
  finish({ ...stale, rules: 'stale response' })
  await Promise.all([background, saving])
  assert.equal(f.reads.length, 3, 'stale snapshot requires one follow-up')
  assert.equal(f.store.getState().config?.viewRevision, stale.viewRevision)
  assert.equal(f.store.getState().error, 'config_read_failed')
})

test('同一写入的变更通知与回执共用达到修订的快照', async () => {
  const f = fixture()
  await f.store.getState().load()
  const request = f.agent.request.bind(f.agent)
  let notification: Promise<void> | undefined
  f.agent.request = async <T>(method: string, params: unknown) => {
    const receipt = await request<T>(method, params)
    notification = f.store.getState().load()
    return receipt
  }
  await f.store.getState().setResourceEnabled('rule/first', true)
  await notification
  assert.equal(f.requests.length, 1)
  assert.equal(f.reads.length, 2, '一次初始读取和一次变更读取')
  assert.equal(f.store.getState().config?.resourcePreferences.enabled['rule/first'], true)
})

test('catalog refresh cannot continue with an unread view even though its synchronization RPC completed', async () => {
  const f = fixture()
  await f.store.getState().load()
  f.setRead(async () => { throw new Error('config_read_failed') })
  await assert.rejects(f.store.getState().refreshConnectors(), /config_read_failed/)
  assert.equal(f.requests.length, 1)
})

test('goal defaults save and reset to 200 million through the execution-device configuration without requiring restart', async () => {
  const f = fixture()
  await f.store.getState().load()
  for (const budget of [50_000, null]) {
    await f.store.getState().saveGoals({ default_token_budget: budget })
    assert.deepEqual(f.requests.at(-1), { method: '_monkeyai/config/goals/set', params: { default_token_budget: budget } })
    assert.equal(f.store.getState().config?.goals?.default_token_budget, budget ?? 200_000_000)
    assert.equal(f.store.getState().needsRestart, false)
  }
})

test('account reset rejects an old mutation view and clears its minimum revision', async () => {
  const f = fixture()
  await f.store.getState().load()
  let finish!: (value: ConfigView) => void
  f.setRead(() => new Promise(resolve => { finish = resolve }))
  const saving = f.store.getState().saveDisplay({ tool_summaries: false })
  const rejected = assert.rejects(saving, /Account changed/)
  await tick()
  f.store.getState().reset()
  finish({ ...f.server(), viewRevision: 100 })
  await rejected
  assert.equal(f.store.getState().config, null)
  assert.equal(f.store.getState().error, null)
  f.setRead(async () => ({ ...f.server(), viewRevision: 1 }))
  await f.store.getState().load()
  assert.equal(f.reads.at(-1), 0)
  assert.equal(f.store.getState().config?.viewRevision, 1)
})

test('远程删除收到确认就返回，较慢的配置读取按回执修订完成', async () => {
  const f = fixture()
  const server = f.server()
  server.server.rules = [{ id: 'rule1' }, { id: 'other' }] as ConfigView['server']['rules']
  server.resourceRules = [{ referenceId: 'rule1' }, { referenceId: 'other' }] as ConfigView['resourceRules']
  await f.store.getState().load()
  const revision = f.server().viewRevision + 1
  let publish!: (value: ConfigView) => void
  f.setRead(() => new Promise(resolve => { publish = resolve }))
  await f.store.getState().deleteResource('rule', 'rule1', '"7"')
  await tick()
  assert.deepEqual(f.requests.map(request => request.method), ['_monkeyai/resources/delete'])
  assert.equal(f.reads.at(-1), revision)
  assert.equal(f.store.getState().loading, true)
  assert.deepEqual(f.store.getState().config?.server.rules.map(rule => rule.id), ['other'])
  assert.deepEqual(f.store.getState().config?.resourceRules.map(rule => rule.referenceId), ['other'])
  publish({ ...f.store.getState().config!, viewRevision: revision })
  await tick()
  assert.equal(f.store.getState().config?.viewRevision, revision)
})

test('规则删除通知已读取到回执修订时不再补读', async () => {
  const f = fixture()
  await f.store.getState().load()
  const revision = f.server().viewRevision + 1
  let finish!: (view: ConfigView) => void
  f.setRead(() => new Promise(resolve => { finish = resolve }))
  f.store.getState().onConfigChanged()
  await tick()
  await f.store.getState().deleteResource('rule', 'rule1', '"7"')
  finish({ ...f.server(), viewRevision: revision })
  await tick()
  assert.equal(f.reads.length, 2)
  assert.equal(f.store.getState().loading, false)
})

test('远程新建规则只读执行设备的快照，读取失败仍返回创建回执', async t => {
  const f = fixture()
  const entries = new Map<string, unknown>()
  const target = { serverId: crypto.randomUUID(), userId: crypto.randomUUID(), machineId: crypto.randomUUID(), transport: 'relay' as const, name: 'Win' }
  // 复用真实协调器；仅用内存替代浏览器事务存储。
  const storage = { async list() { return [] }, async put(value: { key: string }) { entries.set(value.key, value) }, async remove(key: string) { entries.delete(key) } }
  const coordinator = new f.operations.ClientOperations(storage)
  const connection = coordinator.attach(target, { version: 1, methods: ['_monkeyai/resources/save'] }, (method, params) => f.agent.request(method, params))
  t.after(() => coordinator.detach())
  t.mock.method(f.operations, 'requestWithRecovery', (_agent: ClientContext, method: Parameters<typeof coordinator.execute>[1], params: Record<string, unknown>) => coordinator.execute(connection, method, params))
  t.mock.method(f.operations, 'acknowledgeOperation', (value: unknown) => coordinator.acknowledge(value))
  const receipt = { kind: 'rule', resourceId: crypto.randomUUID(), etag: '"2"' }
  f.resource(receipt)
  await f.store.getState().load()
  const previousReads = f.reads.length
  let failRead!: (error: Error) => void
  f.setRead(() => new Promise((_resolve, reject) => { failRead = reject }))
  const result = await f.store.getState().saveResource('rule', { name: 'saved', content: 'body' })
  await tick()
  assert.deepEqual(result, receipt)
  assert.equal(f.requests.filter(request => request.method === '_monkeyai/resources/save').length, 1)
  assert.equal(f.requests.some(request => request.method === '_monkeyai/config/sync'), false)
  assert.equal(f.reads.length, previousReads + 1)
  assert.equal(f.store.getState().loading, true)
  failRead(new Error('config_read_failed'))
  await tick()
  assert.equal(f.store.getState().error, 'config_read_failed')
  assert.equal(entries.size, 0, 'confirmed receipt is acknowledged without replaying the mutation')
})
