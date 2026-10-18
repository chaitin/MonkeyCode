/**
 * [INPUT]: 依赖真实设置仓库、共享源码加载器、宿主替身与可控 ACP 应答。
 * [OUTPUT]: 验证技能预览、串行导入、失败保留和账号切换隔离。
 * [POS]: 技能导入的数据层回归；宿主和网络使用替身，业务模块按源码加载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSourceLoader } from './helpers/load-source.ts'

function fixture(request: (method: string, params: any) => Promise<unknown>) {
  const loader = createSourceLoader({ '@/services/acp': { connect: async () => ({ request }) }, '@/services/host': { host: {}, windowTarget: () => undefined } })
  return loader.load(loader.source('features/settings/store.ts')).useSettings
}

test('preview only reads sources and importing uses exactly the confirmed list without discovering more files', async () => {
  const calls: string[] = []
  const sources = [{ path: '/skills/first', name: 'first', skillName: 'first' }, { path: '/skills/second', name: 'second', skillName: 'second' }]
  const store = fixture(async (method, params) => {
    calls.push(method)
    if (method.endsWith('/skills/discover')) return sources
    assert.equal(params.path, '/skills/second')
    return { result: {}, config: {} }
  })
  assert.deepEqual(await store.getState().discoverSkills(['/skills']), sources)
  assert.deepEqual(calls, ['_monkeyai/resources/skills/discover'])
  await store.getState().importSkills([sources[1]])
  assert.deepEqual(calls, ['_monkeyai/resources/skills/discover', '_monkeyai/resources/skills/import'])
})

test('confirmed batch imports run in order, retain per-file errors, and continue after a failed upload', async () => {
  const sources = [
    { path: '/skills/first', name: 'first' },
    { path: '/skills/empty', name: 'empty', error: 'skill_import_no_skills' },
    { path: '/skills/duplicate.zip', name: 'duplicate.zip' },
    { path: '/skills/huge.zip', name: 'huge.zip' },
    { path: '/skills/last.zip', name: 'last.zip' },
  ]
  const uploads: string[] = [], progress: any[] = []
  let active = 0
  const store = fixture(async (method, params) => {
    assert.equal(method, '_monkeyai/resources/skills/import')
    assert.equal(active++, 0, 'uploads must be sequential')
    uploads.push(params.path)
    await new Promise((resolve) => setImmediate(resolve))
    active--
    if (params.path.includes('duplicate')) throw { data: { details: 'HTTP 409: duplicate skill name' } }
    // 服务端拒绝包：运行时只给原因码，信封文案是 "Invalid request"
    if (params.path.includes('huge')) throw { code: -32600, message: 'Invalid request', data: { reason: 'skill_package_rejected' } }
    return { result: { resource: { name: params.path } }, config: { latest: params.path } }
  })
  const results = await store.getState().importSkills(sources, (value: unknown) => progress.push(value))
  assert.deepEqual(uploads, ['/skills/first', '/skills/duplicate.zip', '/skills/huge.zip', '/skills/last.zip'])
  assert.deepEqual(results.map((result: any) => result.error), [null, 'skill_import_no_skills', 'HTTP 409: duplicate skill name', 'skill_package_rejected', null])
  assert.deepEqual(results.map((result: any) => result.name), sources.map((source) => source.name))
  assert.deepEqual(progress.map((value) => value.completed), [0, 1, 2, 3, 4, 5])
  assert.ok(progress.every((value) => value.total === 5))
  assert.deepEqual(progress.at(-1).results, results)
  assert.equal(progress[2].currentPath, '/skills/duplicate.zip')
  assert.equal(store.getState().config.latest, '/skills/last.zip')
})

test('changing accounts during a batch stops queued uploads and prevents stale results from replacing settings', async () => {
  const uploads: string[] = []
  const store = fixture(async (method, params) => {
    uploads.push(params.path)
    store.getState().reset()
    return { result: {}, config: { fromPreviousAccount: true } }
  })
  await assert.rejects(store.getState().importSkills([{ path: '/first', name: 'first' }, { path: '/second', name: 'second' }]), /Account changed/)
  assert.deepEqual(uploads, ['/first'])
  assert.equal(store.getState().config, null)
})
