/**
 * [INPUT]: 依赖真实配置读取器、设置 store、可信宿主与可控网络。
 * [OUTPUT]: 验证桌面账号详情与技能清单分流、按工作台选择取图参数，设备正文和版本透传，以及浏览器读取协商。
 * [POS]: 资源数据通道的客户端接线回归，写操作始终通过原 ACP 请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import { CONFIG_RESOURCE_READ_METHODS, type RuntimeEndpoint } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(t: TestContext, resources = true, desktop = false) {
  const identity = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }
  const endpoint: RuntimeEndpoint = { httpBase: 'https://relay.test/proxy/', token: 'token', target: { ...identity, name: 'Win', transport: 'relay' } }
  const writes: unknown[] = [], accountReads: { method: string; params: unknown }[] = []
  const accountRequest = async (method: string, params: unknown) => {
    accountReads.push({ method, params })
    return { result: method }
  }
  const agent = { request: async (method: string, params: unknown) => { writes.push({ method, params }); return { result: { saved: true }, config: { viewRevision: 1, skillPackages: [] } } } } as unknown as ClientContext
  const loader = createSourceLoader({ '@/services/acp': { connect: async () => agent }, '@/services/host': { host: { ...(desktop ? { kind: 'electron', accountRequest } : {}), getRuntimeEndpoint: async () => endpoint }, windowTarget: () => endpoint.target } })
  const { clientConfigReads } = loader.load(loader.source('services/acp/config-reads.ts')) as typeof import('../src/services/acp/config-reads')
  clientConfigReads.attach(agent, endpoint, { version: 1, maxBytes: 256 * 1024 * 1024, ...(resources ? { resources: 1 } : {}) })
  const { useSettings } = loader.load(loader.source('features/settings/store.ts')) as typeof import('../src/features/settings/store')
  t.after(() => { clientConfigReads.detach(); useSettings.getState().reset() })
  return { reader: clientConfigReads, store: useSettings, agent, identity, writes, accountReads }
}

test('resource getters use the data channel and preserve complete detail and ETag', async t => {
  const f = fixture(t)
  const content = '内容👋'.repeat(300_000), seen: string[] = []
  const detail = { resource: { id: 'rule-id', content }, etag: '"7"' }
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), 'https://relay.test/proxy/read/config')
    const { method, params } = JSON.parse(String(init?.body))
    if (method === '_monkeyai/resources/image') assert.deepEqual(params, { kind: 'expert', id: 'expert' })
    seen.push(method)
    return Response.json({ target: f.identity, result: detail })
  })
  assert.deepEqual(await f.store.getState().getResource('rule', 'rule-id'), detail)
  await f.store.getState().getSkillManifest('skill')
  await f.store.getState().getExpertDetails('expert')
  await f.store.getState().getSkillContent('skill')
  await f.store.getState().getPackageFlows(['skill'])
  await f.store.getState().getSkillTags()
  await f.store.getState().getExpertTags()
  await f.store.getState().getConnectorTags()
  await f.store.getState().getResourceImage('expert', 'expert', '/avatar?v=2')
  await f.store.getState().getModel('model')
  await f.reader.request(f.agent, '_monkeyai/resources/skills/packages', { ids: [] })
  assert.deepEqual(new Set(seen), new Set(CONFIG_RESOURCE_READ_METHODS))
  assert.deepEqual(f.writes, [])
  await assert.rejects(f.store.getState().saveResource('rule', { name: 'updated', content: 'text' }, 'rule-id', '"7"'), /resource_writes_unavailable/)
  await f.store.getState().prepareSkill('skill')
  assert.deepEqual(f.writes.map(value => (value as { method: string }).method), ['_monkeyai/resources/skills/prepare'])
  assert.equal(seen.length, CONFIG_RESOURCE_READ_METHODS.length)
})

test('远程桌面读取内置专家走执行设备，共享账号专家仍走控制端', async t => {
  const f = fixture(t, true, true)
  const deviceReads: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
    const {method, params} = JSON.parse(String(init?.body))
    assert.equal(method, '_monkeyai/resources/experts/details'); deviceReads.push(params.id)
    return Response.json({target:f.identity, result:{prompt:'设备角色说明'}})
  })
  const settings = f.store.getState()
  assert.equal((await settings.getExpertDetails('monkeyai-design', true)).prompt, '设备角色说明')
  await settings.getExpertDetails('shared')
  assert.deepEqual(deviceReads, ['monkeyai-design'])
  assert.deepEqual(f.accountReads, [{method:'_monkeyai/resources/experts/details',params:{id:'shared'}}])
})

test('桌面的账号图片、专家详情和标签可在设备数据通道断开时读取', async t => {
  const f = fixture(t, false, true)
  f.reader.detach()
  const config = f.store.getState()
  const path = '/api/v1/experts/expert/avatar?v=2'
  await Promise.all([
    config.getResourceImage('expert', 'expert', path), config.getResourceImage('connector', 'docs'),
    config.getResource('rule', 'rule-id'), config.getModel('model'), config.getSkillManifest('skill'),
    config.getExpertDetails('expert'), config.getSkillTags(), config.getExpertTags(), config.getConnectorTags(),
  ])
  assert.deepEqual(f.accountReads, [
    { method: '_monkeyai/resources/image', params: { kind: 'expert', id: 'expert', expectedPath: path } },
    { method: '_monkeyai/resources/image', params: { kind: 'connector', id: 'docs' } },
    { method: '_monkeyai/resources/get', params: { kind: 'rule', id: 'rule-id' } },
    { method: '_monkeyai/config/models/get', params: { id: 'model' } },
    { method: '_monkeyai/resources/skills/manifest', params: { id: 'skill' } },
    { method: '_monkeyai/resources/experts/details', params: { id: 'expert' } },
    ...['skills', 'experts', 'connectors'].map(kind => ({ method: '_monkeyai/resources/' + kind + '/tags', params: {} })),
  ])
  const countBeforeList = f.accountReads.length
  await Promise.all(Array.from({ length: 28 }, (_, i) => config.getResourceImage('expert', 'expert-' + i)))
  assert.equal(f.accountReads.length - countBeforeList, 28)
  assert.deepEqual(f.writes, [])
})

test('resource reads need separate support and the read service never dispatches writes or tests', async t => {
  const f = fixture(t, false)
  let fetched = false
  t.mock.method(globalThis, 'fetch', async () => { fetched = true; return Response.json({}) })
  await assert.rejects(f.store.getState().getResource('rule', 'id'), /config_reads_unavailable/)
  for (const method of ['_monkeyai/resources/save', '_monkeyai/resources/skills/retry', '_monkeyai/config/mcp/test', '_monkeyai/config/sync']) await assert.rejects(f.reader.request(f.agent, method, {}), /config_reads_unavailable/)
  assert.equal(fetched, false)
  assert.deepEqual(f.writes, [])
})
