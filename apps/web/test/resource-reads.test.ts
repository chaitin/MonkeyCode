/**
 * [INPUT]: 依赖真实配置读取器、设置 store、可信宿主与可控网络。
 * [OUTPUT]: 验证资源正文和版本透传、读取协商及读写分流。
 * [POS]: 资源数据通道的客户端接线回归，写操作始终通过原 ACP 请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import { CONFIG_RESOURCE_READ_METHODS, type RuntimeEndpoint } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(t: TestContext, resources = true) {
  const identity = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }
  const endpoint: RuntimeEndpoint = { httpBase: 'https://relay.test/proxy/', token: 'token', target: { ...identity, name: 'Win', transport: 'relay' } }
  const writes: unknown[] = []
  const agent = { request: async (method: string, params: unknown) => { writes.push({ method, params }); return { result: { saved: true }, config: { viewRevision: 1, skillPackages: [] } } } } as unknown as ClientContext
  const loader = createSourceLoader({ '@/services/acp': { connect: async () => agent }, '@/services/host': { host: { getRuntimeEndpoint: async () => endpoint }, windowTarget: () => endpoint.target } })
  const { clientConfigReads } = loader.load(loader.source('services/acp/config-reads.ts')) as typeof import('../src/services/acp/config-reads')
  clientConfigReads.attach(agent, endpoint, { version: 1, maxBytes: 256 * 1024 * 1024, ...(resources ? { resources: 1 } : {}) })
  const { useSettings } = loader.load(loader.source('features/settings/store.ts')) as typeof import('../src/features/settings/store')
  t.after(() => { clientConfigReads.detach(); useSettings.getState().reset() })
  return { reader: clientConfigReads, store: useSettings, agent, identity, writes }
}

test('resource getters use the data channel and preserve complete detail and ETag', async t => {
  const f = fixture(t)
  const content = '内容👋'.repeat(300_000), seen: string[] = []
  const detail = { resource: { id: 'rule-id', content }, etag: '"7"' }
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), 'https://relay.test/proxy/read/config')
    const { method } = JSON.parse(String(init?.body))
    seen.push(method)
    return Response.json({ target: f.identity, result: detail })
  })
  assert.deepEqual(await f.store.getState().getResource('rule', 'rule-id'), detail)
  await f.store.getState().getSkillManifest('skill')
  await f.store.getState().getExpertDetails('expert')
  await f.store.getState().getSkillContent('skill')
  await f.store.getState().getSkillTags()
  await f.store.getState().getExpertTags()
  await f.store.getState().getConnectorTags()
  await f.store.getState().getResourceImage('expert', 'expert')
  await f.store.getState().getModel('model')
  await f.reader.request(f.agent, '_monkeyai/resources/skills/packages', { ids: [] })
  assert.deepEqual(new Set(seen), new Set(CONFIG_RESOURCE_READ_METHODS))
  assert.deepEqual(f.writes, [])
  await assert.rejects(f.store.getState().saveResource('rule', { name: 'updated', content: 'text' }, 'rule-id', '"7"'), /resource_writes_unavailable/)
  await f.store.getState().prepareSkill('skill')
  assert.deepEqual(f.writes.map(value => (value as { method: string }).method), ['_monkeyai/resources/skills/prepare'])
  assert.equal(seen.length, CONFIG_RESOURCE_READ_METHODS.length)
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
