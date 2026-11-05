/**
 * [INPUT]: 依赖目录装配层、内置资源客户端、资源夹具与可控时钟。
 * [OUTPUT]: 验证同查询合并、筛选归一化、短期复用、来源隔离、失败重试及账号切换失效。
 * [POS]: 完整目录缓存的行为回归；用分页调用数核对实际重复读取。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { DesignCatalogItem, DesignCatalogOrigin } from '@monkeyai/protocol'
import { designCatalogSource } from './catalog.ts'
import { createBundledResources } from './bundled-resources.ts'
import type { DesignResourceClient } from './resource-client.ts'
import { createFixtureResources } from '../../test/resource-fixtures.ts'

function item(id: string): DesignCatalogItem {
  return { ref: { kind: 'design-system', id, version: 'v1', digest: `sha256:${'a'.repeat(64)}` }, name: id, description: '', colors: ['#fff'] }
}

test('构造三个并发调用，同一目录只翻页一次，后续读取复用完整结果', async () => {
  const pages: number[] = []
  const resources: DesignResourceClient = {
    ...createFixtureResources(),
    async list(_source, _kind, params = {}) {
      const page = params.page ?? 1
      pages.push(page)
      return page <= 2 ? [item(`page-${page}`)] : []
    },
  }
  const catalog = designCatalogSource(resources)
  const results = await Promise.all([
    catalog.list('design-system'),
    catalog.list('design-system', { q: '', category: '' }),
    catalog.listAllDesignSystems('', ''),
  ])
  assert.deepEqual(pages, [1, 2, 3])
  assert.ok(results.every(items => items.length === 2))
  results[0]![0]!.colors!.push('#000')
  const again = await catalog.list('design-system')
  assert.deepEqual(again[0]!.colors, ['#fff'])
  assert.deepEqual(pages, [1, 2, 3])
})

test('内置目录查询与缓存键使用相同的归一化筛选', async () => {
  const bundled = createBundledResources()
  const catalog = designCatalogSource(createFixtureResources(), 'bundled', bundled)
  const expected = await bundled.list('monkeyai', 'style', { context: 'image' })
  assert.ok(expected.length > 0)
  const first = await catalog.list('style', { context: ' image ', category: ' ' })
  assert.deepEqual(first, expected)
  assert.deepEqual(await catalog.list('style', { context: 'image' }), expected)
})

test('完整目录缓存到期后重新读取，读取缓存不延长有效期', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  let calls = 0
  const catalog = designCatalogSource({ ...createFixtureResources(), async list() { calls++; return [] } })
  await catalog.list('design-system')
  t.mock.timers.tick(59_999)
  await catalog.list('design-system')
  assert.equal(calls, 1)
  t.mock.timers.tick(1)
  await catalog.list('design-system')
  assert.equal(calls, 2)
})

test('失败不缓存，后续请求重新读取所有分页', async () => {
  let fail = true
  const pages: number[] = []
  const catalog = designCatalogSource({
    ...createFixtureResources(),
    async list(_source, _kind, params = {}) {
      const page = params.page ?? 1
      pages.push(page)
      if (page === 1) return [item('first')]
      if (fail) throw new Error('page_unavailable')
      return []
    },
  })
  const failed = await Promise.allSettled([catalog.list('design-system'), catalog.list('design-system')])
  assert.ok(failed.every(result => result.status === 'rejected'))
  fail = false
  assert.equal((await catalog.list('design-system')).length, 1)
  assert.deepEqual(pages, [1, 2, 1, 2])
})

test('不同筛选、来源与资源类型不共用结果，显式页码与模板仍直接读取', async () => {
  let chosen: DesignCatalogOrigin = 'respub'
  let remote = 0
  let bundled = 0
  const resources = { ...createFixtureResources(), async list() { remote++; return [] } }
  const local = { ...createFixtureResources(), async list() { bundled++; return [] } }
  const catalog = designCatalogSource(resources, async () => chosen, local)
  await catalog.list('design-system', { q: 'minimal', category: 'product' })
  await catalog.list('design-system', { category: 'product', q: ' minimal ' })
  assert.equal(remote, 1)
  await catalog.list('design-system', { category: 'editorial', q: 'minimal' })
  await catalog.list('style', { context: 'image' })
  await catalog.list('style', { context: 'video' })
  assert.equal(remote, 4)
  chosen = 'monkeyai'
  await catalog.list('design-system', { q: 'minimal', category: 'product' })
  assert.equal(remote, 5)
  chosen = 'bundled'
  await catalog.list('design-system', { q: 'minimal', category: 'product' })
  assert.equal(bundled, 1)
  chosen = 'respub'
  for (let repeat = 0; repeat < 2; repeat++) {
    await catalog.list('design-system', { page: 1 })
    await catalog.list('template')
  }
  assert.equal(remote, 9)
})

test('账号变化立即重读目录，旧账号的在途结果不覆盖新缓存', async () => {
  let started!: () => void
  const start = new Promise<void>(resolve => { started = resolve })
  let release!: (items: DesignCatalogItem[]) => void
  const oldPage = new Promise<DesignCatalogItem[]>(resolve => { release = resolve })
  let calls = 0
  const catalog = designCatalogSource({
    ...createFixtureResources(),
    async list(_source, _kind, params = {}) {
      calls++
      if (calls === 1) { started(); return oldPage }
      return params.page === 1 ? [item('new-account')] : []
    },
  })
  const pending = catalog.list('design-system')
  await start
  catalog.reset!()
  assert.equal((await catalog.list('design-system'))[0]!.ref.id, 'new-account')
  release([item('old-account')])
  await pending
  const completed = calls
  assert.equal((await catalog.list('design-system'))[0]!.ref.id, 'new-account')
  assert.equal(calls, completed)
  catalog.reset!()
  await catalog.list('design-system')
  assert.equal(calls, completed + 2)
})

test('查询缓存有容量上限，淘汰最早的结果并保留新结果', async () => {
  let calls = 0
  const catalog = designCatalogSource({ ...createFixtureResources(), async list() { calls++; return [] } })
  for (let index = 0; index < 33; index++) await catalog.list('design-system', { q: `query-${index}` })
  await catalog.list('design-system', { q: 'query-32' })
  assert.equal(calls, 33)
  await catalog.list('design-system', { q: 'query-0' })
  assert.equal(calls, 34)
})
