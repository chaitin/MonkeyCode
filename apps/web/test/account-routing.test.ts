/**
 * [INPUT]: 依赖真实账号服务与设置 store，使用独立的账号和目标 runtime 替身。
 * [OUTPUT]: 验证远端离线不阻止账号查询，账号写入不覆盖目标配置或被刷新失败重放。
 * [POS]: 应用级资源与执行配置的请求归属回归。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

test('billing and feedback use the controller account even when the execution connection is unavailable', async () => {
  const calls: string[] = []
  const loader = createSourceLoader({
    '@/services/host': { host: { kind: 'electron', accountRequest: async (method: string) => { calls.push(method); return { result: { data: { ok: true } } } } } },
    '@/services/acp': { connect: async () => { throw new Error('Remote is offline') } },
  })
  const billing = loader.load(loader.source('services/billing/index.ts')) as typeof import('../src/services/billing')
  const feedback = loader.load(loader.source('services/feedback/index.ts')) as typeof import('../src/services/feedback')
  await billing.getBillingOverview()
  await billing.getCreditEntries({})
  await feedback.submitFeedback({ category: 'bug', content: 'test', images: [] } as unknown as Parameters<typeof feedback.submitFeedback>[0])
  assert.deepEqual(calls, ['_monkeyai/billing/account', '_monkeyai/billing/entries', '_monkeyai/feedback/submit'])
})

test('account responses retain structured errors and the adapter rejects non-account methods', async () => {
  let requests = 0
  const loader = createSourceLoader({
    '@/services/host': { host: { kind: 'electron', accountRequest: async () => { requests++; return { error: { code: -32600, message: 'Conflict', data: { reason: 'etag_mismatch' } } } } } },
    '@/services/acp': { connect: async () => { throw new Error('Unexpected execution connection') } },
  })
  const { requestAccount } = loader.load(loader.source('services/account.ts')) as typeof import('../src/services/account')
  await assert.rejects(requestAccount('_monkeyai/billing/account', {}), (error: unknown) => {
    const value = error as { code: number; data: unknown }
    assert.equal(value.code, -32600)
    assert.deepEqual(value.data, { reason: 'etag_mismatch' })
    return true
  })
  await assert.rejects(requestAccount('session/new', {}), /invalid_request/)
  assert.equal(requests, 1)
})

test('a remote credential save keeps the remote configuration and reports refresh failure separately', async () => {
  const accountCalls: string[] = [], targetCalls: string[] = []
  const config = { viewRevision: 7, resourcePreferences: { enabled: { 'skill/win': true }, connector_bindings: {}, tool_states: {}, builtin_tools: {} }, server: { connectors: [] }, skillPackages: [] }
  const loader = createSourceLoader({
    '@/services/host': { host: {}, windowTarget: () => ({ transport: 'relay' }) },
    '@/services/account': { requestAccount: async (method: string) => { accountCalls.push(method); return { result: { id: 'credential' }, config: { ...config, resourcePreferences: { enabled: { 'skill/mac': true } } } } } },
    '@/services/acp': { connect: async () => ({ request: async (method: string, params: unknown) => { targetCalls.push(method); assert.deepEqual(params, { kind: 'connector' }); throw new Error('Target refresh failed') } }) },
    '@/services/acp/config-reads': { clientConfigReads: { read: async () => config } },
  })
  const { useSettings } = loader.load(loader.source('features/settings/store.ts')) as typeof import('../src/features/settings/store')
  await useSettings.getState().load()
  const result = await useSettings.getState().createCredential('connector', { name: 'Work', http_headers: {} })
  assert.deepEqual(result, { id: 'credential' })
  assert.deepEqual(useSettings.getState().config?.resourcePreferences.enabled, { 'skill/win': true })
  assert.match(useSettings.getState().error ?? '', /Target refresh failed/)
  assert.deepEqual(accountCalls, ['_monkeyai/resources/connectors/credentials/create'])
  assert.deepEqual(targetCalls, ['_monkeyai/config/sync'])
})
