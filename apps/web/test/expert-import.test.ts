/**
 * [INPUT]: 真实设置仓库、源码加载器与可控 ACP/宿主替身。
 * [OUTPUT]: 验证只读预检与提交都透传受限依赖类型，保留 SHA、连接器映射、部分结果与账号隔离。
 * [POS]: 专家 ZIP 导入 store 回归；不连接实际服务器或写入资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(request: (method: string, params: any) => Promise<unknown>, relay = false, reads?: unknown) {
  const dependencies: Record<string, unknown> = {
    '@/services/acp': { connect: async () => ({ request }) },
    '@/services/host': { host: {}, windowTarget: () => relay ? { transport: 'relay' } : undefined },
  }
  if (reads) dependencies['@/services/acp/config-reads'] = { clientConfigReads: reads }
  const loader = createSourceLoader(dependencies)
  return loader.load(loader.source('features/settings/store.ts')).useSettings
}

test('专家预检只读，确认导入精确透传路径、预检 SHA 和显式连接器 ID', async () => {
  const preview = { sha256: 'digest', name: '专家', description: '说明', skills: [], rules: [], connectors: ['docs'], ignoredFields: ['slug'] }
  const result = { expert: { resource: { id: 'expert-id', name: '专家' }, etag: 'v1' }, skills: [], rules: [] }
  const calls: unknown[] = []
  const store = fixture(async (method, params) => {
    calls.push([method, params])
    return method.endsWith('/discover') ? preview : { result, config: { imported: true } }
  })
  assert.deepEqual(await store.getState().discoverExpert('file:///expert.zip?q=1'), preview)
  assert.deepEqual(calls, [['_monkeyai/resources/experts/discover', { path: 'file:///expert.zip?q=1' }]])
  assert.equal(store.getState().config, null)
  assert.deepEqual(await store.getState().importExpert('file:///expert.zip?q=1', preview.sha256, { docs: 'real-id' }), result)
  assert.deepEqual(calls[1], ['_monkeyai/resources/experts/import', { path: 'file:///expert.zip?q=1', sha256: 'digest', connectors: { docs: 'real-id' } }])
  assert.equal(store.getState().config.imported, true)
  await store.getState().discoverExpert('/restricted.zip', ['skill'])
  await store.getState().importExpert('/restricted.zip', preview.sha256, {}, false, undefined, undefined, ['skill'])
  assert.deepEqual(calls.slice(2), [
    ['_monkeyai/resources/experts/discover', { path: '/restricted.zip', reuseOnly: ['skill'] }],
    ['_monkeyai/resources/experts/import', { path: '/restricted.zip', sha256: 'digest', connectors: {}, reuseOnly: ['skill'] }],
  ])
})

test('部分失败与未知结果正常返回，保留技能规则且只提交一次', async () => {
  for (const outcomeUnknown of [false, true]) {
    const result = { skills: [{ name: '技能', id: 's' }], rules: [{ name: '规则', id: 'r' }], error: 'upload failed', failedResource: 'expert', outcomeUnknown }
    let writes = 0
    const store = fixture(async () => { writes++; return { result, config: { retained: true } } })
    assert.deepEqual(await store.getState().importExpert('/expert.zip', 'sha', {}), result)
    assert.equal(writes, 1)
    assert.equal(store.getState().config.retained, true)
  }
})

test('预检或导入期间切换账号，拒绝旧响应且不覆盖配置', async () => {
  for (const method of ['discoverExpert', 'importExpert']) {
    const store = fixture(async () => {
      store.getState().reset()
      return { result: { skills: [], rules: [] }, config: { stale: true } }
    })
    await assert.rejects(store.getState()[method]('/expert.zip', 'sha', {}), /Account changed/)
    assert.equal(store.getState().config, null)
  }
})

test('relay 窗口禁止两种本机路径请求，不向目标或账号代理发送路径', async () => {
  let requests = 0
  const store = fixture(async () => { requests++; throw new Error('不应发出请求') }, true)
  await assert.rejects(store.getState().discoverExpert('/private/expert.zip'), /expert_import_local_only/)
  await assert.rejects(store.getState().importExpert('/private/expert.zip', 'sha', {}), /expert_import_local_only/)
  assert.equal(requests, 0)
})

test('写入完成后刷新失败仍返回已创建结果，不重放写入', async () => {
  const result = { expert: { resource: { id: 'e', name: '专家' }, etag: 'v1' }, skills: [], rules: [] }
  let writes = 0, refreshes = 0
  const store = fixture(async () => { writes++; return { result, config: { _meta: { configRead: { version: 1, viewRevision: 7 } } } } }, false, {
    read: async () => { refreshes++; throw new Error('refresh failed') },
  })
  assert.deepEqual(await store.getState().importExpert('/expert.zip', 'sha', {}), result)
  assert.equal(writes, 1)
  assert.equal(refreshes, 1)
  assert.equal(store.getState().error, 'refresh failed')
})
