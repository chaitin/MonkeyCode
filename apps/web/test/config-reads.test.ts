/**
 * [INPUT]: 依赖真实配置读取器、可信端点与可控 HTTP 流。
 * [OUTPUT]: 验证大配置、修订下限、权限错误及连接切换。
 * [POS]: 配置数据通道回归；旧服务不回退到超大 ACP 响应。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { ClientContext } from '@agentclientprotocol/sdk'
import { configReadRevision, type RuntimeEndpoint } from '@monkeyai/protocol'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(t: TestContext) {
  const identity = { serverId: randomUUID(), userId: randomUUID(), machineId: randomUUID() }
  const endpoint: RuntimeEndpoint = { httpBase: 'https://relay.test/proxy/', token: 'ticket', target: { ...identity, name: 'Win', transport: 'relay' } }
  const loader = createSourceLoader({ '@/services/host': { host: { getRuntimeEndpoint: async () => endpoint } } })
  const { ClientConfigReads } = loader.load(loader.source('services/acp/config-reads.ts')) as typeof import('../src/services/acp/config-reads')
  const service = new ClientConfigReads()
  const agent = { request: async () => ({ local: true }) } as unknown as ClientContext
  service.attach(agent, endpoint, { version: 1, maxBytes: 256 * 1024 * 1024 })
  t.after(() => service.detach())
  return { service, agent, identity, endpoint }
}
test('large configuration is fetched with its exact content and minimum accepted revision', async t => {
  const f = fixture(t), rules = '规则👋'.repeat(300_000)
  let result = { viewRevision: 8, rules }
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), f.endpoint.httpBase + 'read/config')
    assert.deepEqual(JSON.parse(String(init?.body)), { method: '_monkeyai/config/get', params: {} })
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ticket')
    return Response.json({ target: f.identity, result })
  })
  assert.deepEqual(await f.service.read(f.agent, 8), result)
  result = { viewRevision: 7, rules: '' }
  await assert.rejects(f.service.read(f.agent, 8), /config_read_failed/)
})
test('configuration requires negotiation, preserves permission errors and bounds response bytes', async t => {
  const f = fixture(t)
  f.service.attach(f.agent, f.endpoint, undefined)
  await assert.rejects(f.service.read(f.agent), /config_reads_unavailable/)
  f.service.attach(f.agent, f.endpoint, { version: 1, maxBytes: 256 * 1024 * 1024 })
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { code: 'permission_denied' } }, { status: 403 }))
  await assert.rejects(f.service.read(f.agent), /permission_denied/)
  f.service.attach(f.agent, f.endpoint, { version: 1, maxBytes: 16 })
  await assert.rejects(f.service.read(f.agent), /config_read_too_large/)
  f.service.attach(f.agent, undefined, undefined)
  assert.deepEqual(await f.service.read(f.agent), { local: true })
})
test('disconnect aborts a configuration body and refuses its late result', async t => {
  const f = fixture(t)
  let finish!: (response: Response) => void
  let signal!: AbortSignal
  t.mock.method(globalThis, 'fetch', (_: unknown, init?: RequestInit) => { signal = init!.signal!; return new Promise<Response>(resolve => { finish = resolve }) })
  const pending = f.service.read(f.agent)
  const rejected = assert.rejects(pending, /device_target_changed/)
  await new Promise(resolve => setImmediate(resolve))
  f.service.detach()
  assert.equal(signal.aborted, true)
  finish(Response.json({ target: f.identity, result: { viewRevision: 8 } }))
  await rejected
})
test('configuration references require a supported version and a nonnegative safe revision', () => {
  assert.equal(configReadRevision({ _meta: { configRead: { version: 1, viewRevision: 4 } } }), 4)
  assert.equal(configReadRevision({ viewRevision: 4 }), undefined)
  for (const ref of [{ version: 2, viewRevision: 4 }, { version: 1, viewRevision: -1 }, { version: 1, viewRevision: '4' }]) assert.throws(() => configReadRevision({ _meta: { configRead: ref } }), /config_read_failed/)
})
