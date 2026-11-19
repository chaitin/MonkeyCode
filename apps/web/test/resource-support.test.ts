/**
 * [INPUT]: 真实设置仓库、连接能力校验器和可控 ACP、远程操作入口。
 * [OUTPUT]: 验证旧 runtime 的头像创建、更换、删除及 ZIP 导入零发送，能力随连接失效。
 * [POS]: 资源写入能力回归；校验必须先于远程操作持久化入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ClientContext } from '@agentclientprotocol/sdk'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(remote: boolean, support: unknown) {
  const writes: unknown[] = [], operations: unknown[] = []
  let agent = { request: async (method: string, params: unknown) => {
    writes.push({ method, params })
    return { result: {}, config: { viewRevision: 1 } }
  } } as unknown as ClientContext
  const loader = createSourceLoader({
    '@/services/acp': { connect: async () => agent },
    '@/services/host': { host: {}, windowTarget: () => remote ? { transport: 'relay' } : undefined },
    '@/services/acp/operations': {
      requestWithRecovery: async (_agent: ClientContext, method: string, params: unknown) => { operations.push({ method, params }); return {} },
      acknowledgeOperation: async () => {},
    },
  })
  const { clientResourceSupport } = loader.load(loader.source('services/acp/resource-support.ts')) as typeof import('../src/services/acp/resource-support')
  const { useSettings } = loader.load(loader.source('features/settings/store.ts')) as typeof import('../src/features/settings/store')
  clientResourceSupport.attach(agent, support)
  useSettings.setState({ load: async () => {} })
  return { store: useSettings, writes, operations, support: clientResourceSupport, reconnect: () => { agent = { request: agent.request } as unknown as ClientContext } }
}

test('本机和远程旧 runtime 拒绝带头像的创建、更换及删除，未落盘、未发送', async () => {
  for (const remote of [false, true]) for (const support of [undefined, {}, { expertAvatar: true }, { expertAvatar: '1' }, { expertAvatar: 2 }]) {
    const f = fixture(remote, support)
    for (const [id, avatar] of [[undefined, 'data:image/png;base64,new'], ['existing', 'data:image/png;base64,new'], ['existing', null]] as const) {
      await assert.rejects(f.store.getState().saveResource('expert', { name: 'Writer', avatar }, id, id ? '"7"' : undefined), /expert_avatar_runtime_unsupported/)
    }
    assert.deepEqual(f.writes, [])
    assert.deepEqual(f.operations, [])
  }
})

test('支持头像的连接保留头像和版本，仅提交一次；换连接或断线立即失效', async () => {
  for (const remote of [false, true]) {
    const f = fixture(remote, { expertAvatar: 1 })
    const input = { name: 'Writer', avatar: null }
    await f.store.getState().saveResource('expert', input, 'existing', '"7"')
    assert.deepEqual(remote ? f.operations : f.writes, [{ method: '_monkeyai/resources/save', params: { kind: 'expert', input, id: 'existing', etag: '"7"', ...(!remote && { _meta: { catalogRefresh: 'background' } }) } }])
    f.reconnect()
    await assert.rejects(f.store.getState().saveResource('expert', input), /expert_avatar_runtime_unsupported/)
    f.support.detach()
    await assert.rejects(f.store.getState().saveResource('expert', input), /expert_avatar_runtime_unsupported/)
    assert.equal(f.writes.length + f.operations.length, 1)
  }
})

test('旧 runtime 仍允许保存未改头像的专家正文', async () => {
  for (const remote of [false, true]) {
    const f = fixture(remote, undefined)
    await f.store.getState().saveResource('expert', { name: 'Renamed' }, 'existing', '"7"')
    assert.equal(f.writes.length + f.operations.length, 1)
  }
})

test('ZIP 头像要求独立导入能力，拒绝只支持手动头像的旧 runtime；无头像包仍可导入', async () => {
  for (const support of [undefined, { expertAvatar: 1 }, { expertAvatar: 1, expertImportAvatar: true }, { expertImportAvatar: 2 }]) {
    const f = fixture(false, support)
    await assert.rejects(f.store.getState().importExpert('/expert.zip', 'sha', {}, true), /expert_avatar_runtime_unsupported/)
    assert.deepEqual(f.writes, [])
    await f.store.getState().importExpert('/expert.zip', 'sha', {}, false)
    assert.equal(f.writes.length, 1)
  }
})

test('ZIP 头像能力绑定实际发送连接，图片字节由 runtime 从原 ZIP 读取', async () => {
  const f = fixture(false, { expertAvatar: 1, expertImportAvatar: 1 })
  await f.store.getState().importExpert('/expert.zip', 'sha', {}, true)
  assert.deepEqual(f.writes, [{ method: '_monkeyai/resources/experts/import', params: { path: '/expert.zip', sha256: 'sha', connectors: {} } }])
  f.reconnect()
  await assert.rejects(f.store.getState().importExpert('/expert.zip', 'sha', {}, true), /expert_avatar_runtime_unsupported/)
  assert.equal(f.writes.length, 1)
})
