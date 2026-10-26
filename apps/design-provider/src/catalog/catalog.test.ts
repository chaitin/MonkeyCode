/**
 * [INPUT]: 依赖设计资源夹具、目录查询、画布服务与注入的预览请求。
 * [OUTPUT]: 验证目录筛选、分页、MCP 查询及预览来源校验。
 * [POS]: 设计目录契约回归；预览请求使用局部夹具，不替换进程网络入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import type { DesignCatalogItem } from '@monkeyai/protocol'
import type { DesignResourceClient, ListParams } from './resource-client.ts'
import { designCatalogSource, loadDesignCatalog, loadDesignCatalogDetail, loadLogoCatalogPool, searchDesignCatalogTemplates } from './catalog.ts'
import { CANVAS_TOOLS, CanvasTools } from '../canvas/tools.ts'
import { DesignCanvasService } from '../canvas/service.ts'
import type { DesignSessions } from '../sessions.ts'
import { createFixtureResources } from '../../test/resource-fixtures.ts'

const mcp = { name: 'ohmydesign', transport: 'streamable-http' as const, url: 'https://design-prompt.app.baizhi.cloud/mcp' }

function template(id: string, extra: Partial<DesignCatalogItem> = {}): DesignCatalogItem {
  return { ref: { kind: 'template', id, version: 'release:rel-1', digest: `sha256:${'a'.repeat(64)}`, publisherId: 'pub-1' }, name: id, description: '', templateKind: 'prompt', ...extra }
}

/** 按需回答的目录源：记录调用参数，便于断言分页与筛选原样传递。 */
function source(handler: (kind: string, params: Record<string, unknown>) => DesignCatalogItem[] | Promise<DesignCatalogItem[]>, detail?: (id: string) => DesignCatalogItem) {
  const calls: { kind: string; params: Record<string, unknown> }[] = []
  return {
    calls,
    value: {
      async list(kind: string, params: Record<string, unknown> = {}) { calls.push({ kind, params }); return handler(kind, params) },
      async detail(kind: string, id: string) { calls.push({ kind: 'detail', params: { kind, id } }); return detail ? detail(id) : template(id) },
      async listAllDesignSystems(query: string, category: string) { return handler('design-system', { q: query, category }) },
      async taxonomy() { return { modes: [], categories: [], mode_categories: [], resource_categories: [] } },
      async origin() { return 'respub' as const },
    },
  }
}

function canvasTools(service: DesignCanvasService, catalog: ReturnType<typeof source>['value']) {
  const tools = new CanvasTools({ service, session: headers => String(headers['x-monkeyai-session-id']), changed: () => {}, capture: async () => { throw new Error('unused') }, juryChanged: () => {}, catalog })
  return {
    tools,
    call: async (sessionId: string, name: string, args: Record<string, unknown>) => {
      const result = await tools.handle(name, args, { headers: { 'x-monkeyai-session-id': sessionId }, signal: new AbortController().signal, progress: async () => {} })
      return { isError: result.isError, structured: result.structuredContent as any }
    },
  }
}

test('the design catalog reads templates, systems and styles from the configured source', async () => {
  const s = source((kind) => kind === 'design-system' ? [template('linear', { ref: { kind: 'design-system', id: 'linear', version: 'release:rel-1', digest: `sha256:${'b'.repeat(64)}` } })] : [template('landing')])
  const catalog = await loadDesignCatalog(s.value, [mcp], { designType: 'prototype', category: 'landing' })
  assert.equal(catalog.templates.length, 1)
  assert.equal(catalog.designSystems[0]?.ref.id, 'linear')
  assert.equal(catalog.ohMyInspireMcpConnected, true)
  assert.equal(catalog.error, undefined)
  assert.deepEqual(s.calls[0], { kind: 'template', params: { page: 1, pageSize: 20, mode: 'prototype', category: 'landing' } })
})

test('style and design-system requests only query their own kind', async () => {
  const s = source((kind) => [template(`${kind}-1`)])
  const styles = await loadDesignCatalog(s.value, [], { resource: 'style', query: 'minimal', category: 'minimal', context: 'prototype' })
  assert.deepEqual(s.calls.at(-1), { kind: 'style', params: { q: 'minimal', category: 'minimal', context: 'prototype' } })
  assert.deepEqual(styles.templates, [])
  const systems = await loadDesignCatalog(s.value, [], { resource: 'design-system', query: 'linear' })
  assert.deepEqual(s.calls.at(-1), { kind: 'design-system', params: { q: 'linear', category: '' } })
  assert.deepEqual(systems.designSystems.length, 1)
})

test('a source failure is returned as catalog state instead of throwing', async () => {
  const s = source(() => { throw new Error('invalid or missing API key') })
  const catalog = await loadDesignCatalog(s.value, [mcp], {})
  assert.deepEqual(catalog.templates, [])
  assert.deepEqual(catalog.designSystems, [])
  assert.equal(catalog.ohMyInspireMcpConnected, true)
  assert.equal(catalog.error, 'invalid or missing API key')
})

test('catalog preview is saved as a readable workspace image without fetching untrusted hosts', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'logo-preview-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'logo-canvas' } }) } as unknown as DesignSessions
  let fetchCount = 0
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#000000' } }).png().toBuffer()
  const canvas = new DesignCanvasService(sessions, undefined,
    async url => url.startsWith('https://hub.example.com/api/design/'),
    async () => { fetchCount++; return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }) })
  await assert.rejects(canvas.saveCatalogPreview('logo-session', 'https://other.example/preview'), /invalid_catalog_preview_url/)
  assert.equal(fetchCount, 0)
  const path = await canvas.saveCatalogPreview('logo-session', 'https://hub.example.com/api/design/catalog/previews/logo/cover.png')
  assert.match(path, /^\.monkeyai\/media\/generated\/.*\.png$/)
  assert.equal(fetchCount, 1)
  assert.equal(readFileSync(join(workspace, path)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
})

test('Logo pool uses the secondary category rather than semantic query', async () => {
  const s = source(() => [template('logo-1', { category: 'logo' })])
  const templates = await loadLogoCatalogPool(s.value)
  assert.deepEqual(s.calls[0], { kind: 'template', params: { page: 1, pageSize: 20, mode: 'image', category: 'logo' } })
  assert.equal(templates[0]?.ref.id, 'logo-1')
})

test('Logo batches draw four unique unused category templates, then report exhaustion', async t => {
  const previews: string[] = []
  const canvas = { saveCatalogPreview: async (_sessionId: string, url: string) => { previews.push(url); return '.monkeyai/media/generated/template-reference.png' } } as DesignCanvasService
  const pool = Array.from({ length: 20 }, (_, i) => template(`logo-${i}`, { category: 'logo', examplePrompt: `完整提示词 logo-${i}`, previewUrl: `https://hub.example.com/api/design/catalog/previews/logo-${i}/cover.png` }))
  const s = source((kind) => kind === 'template' ? [] : pool, id => pool.find(item => item.ref.id === id) ?? template(id, { examplePrompt: '完整提示词 ' + id }))
  // Logo batch 通过 source.list 拉池子、source.detail 读完整提示词
  s.value.list = async (kind, params) => { s.calls.push({ kind, params: params as Record<string, unknown> }); return pool }
  const { tools, call: callTool } = canvasTools(canvas, s.value)
  assert.ok(CANVAS_TOOLS.some(tool => tool.name === 'design_catalog_logo_batch'))
  const call = async (exclude_ids?: string[]) => (await callTool('logo-session', 'design_catalog_logo_batch', exclude_ids ? { exclude_ids } : {})).structured as { templates: Array<{ ref: { id: string }; examplePrompt: string; previewSourcePath?: string; previewStatus?: string }>; exhausted: boolean; remaining: number }
  const used: string[] = []
  for (let batch = 0; batch < 5; batch++) {
    const result = await call(batch === 2 ? used : undefined)
    assert.equal(result.templates.length, 4)
    assert.equal(result.exhausted, false)
    assert.equal(result.remaining, 16 - batch * 4)
    for (const item of result.templates) {
      assert.ok(!used.includes(item.ref.id), 'no template may repeat across batches')
      assert.match(item.examplePrompt, /完整提示词/)
      assert.equal(item.previewSourcePath, '.monkeyai/media/generated/template-reference.png')
      assert.equal(item.previewStatus, 'available')
      used.push(item.ref.id)
    }
  }
  assert.equal(new Set(used).size, 20)
  assert.equal(previews.length, 20)
  const exhausted = await call()
  assert.deepEqual(exhausted.templates, [])
  assert.equal(exhausted.exhausted, true)
  assert.equal(exhausted.remaining, 0)
  assert.ok(s.calls.filter(call => call.kind === 'template').every(call => call.params.category === 'logo' && !call.params.q), 'Logo batches never use semantic search')
  const afterReconnect = await callTool('resumed-session', 'design_catalog_logo_batch', { exclude_ids: used })
  assert.equal(afterReconnect.structured.exhausted, true)
  tools.forget('logo-session')
})

test('agent image-template search passes page and query to the source', async () => {
  const s = source(() => [template('mark')])
  const templates = await searchDesignCatalogTemplates(s.value, 'logo', 2)
  assert.deepEqual(s.calls[0], { kind: 'template', params: { page: 2, pageSize: 20, mode: 'image', q: 'logo' } })
  assert.equal(templates[0]?.ref.id, 'mark')
  await assert.rejects(searchDesignCatalogTemplates(s.value, 'logo', 0), /invalid_design_catalog_page/)
})

test('design session MCP exposes the same catalog search and full detail as the homepage', async t => {
  const s = source(
    (_kind, params) => { if (params.q === 'offline') throw new Error('catalog_unavailable'); return [template('logo-mark')] },
    id => template(id, { examplePrompt: '完整 Logo 提示词' }),
  )
  const { call: callTool } = canvasTools({} as DesignCanvasService, s.value)
  assert.ok(CANVAS_TOOLS.some(tool => tool.name === 'design_catalog_search'))
  assert.ok(CANVAS_TOOLS.some(tool => tool.name === 'design_catalog_detail'))
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await callTool('design-session', name, args)
    return { result: { structuredContent: result.structured as { templates?: Array<{ ref: { id: string } }>; template?: { ref?: { id: string; kind: string }; examplePrompt?: string } } | undefined, isError: result.isError } }
  }
  const listing = await call('design_catalog_search', { query: 'logo' })
  assert.equal(listing.result.structuredContent?.templates?.[0]?.ref.id, 'logo-mark')
  const detail = await call('design_catalog_detail', { id: 'logo-mark' })
  assert.equal(detail.result.structuredContent?.template?.examplePrompt, '完整 Logo 提示词')
  assert.equal(s.calls.length, 2)
  assert.deepEqual(s.calls[0]?.params, { page: 1, pageSize: 20, mode: 'image', q: 'logo' })
  const invalid = await call('design_catalog_search', { page: 0 })
  assert.equal(invalid.result.isError, true)
  const offline = await call('design_catalog_search', { query: 'offline' })
  assert.equal(offline.result.isError, true)
  assert.equal(s.calls.length, 3)
})

test('template detail comes from the configured source and keeps the complete prompt', async () => {
  const resources: DesignResourceClient = {
    ...createFixtureResources(),
    async detail(_source, kind, id) {
      assert.equal(kind, 'template')
      assert.equal(id, 'landing page')
      return template('landing page', { name: 'Landing', description: '', examplePrompt: '完整且未截断的提示词' })
    },
  }
  const detail = await loadDesignCatalogDetail(designCatalogSource(resources), 'landing page')
  assert.equal(detail.description, '')
  assert.equal(detail.examplePrompt, '完整且未截断的提示词')
})

test('没有可用来源时目录直接报 design_not_configured，不发任何请求', async () => {
  let called = false
  const resources: DesignResourceClient = {
    ...createFixtureResources(),
    available: async () => ({ respub: false, monkeyai: false }),
    async list(_source, kind) { called = true; return kind === 'template' ? [template('landing')] : [] },
    async detail() { called = true; throw new Error('unexpected') },
  }
  const catalog = await loadDesignCatalog(designCatalogSource(resources, async () => null), [], { designType: 'prototype' })
  assert.deepEqual(catalog.templates, [])
  assert.deepEqual(catalog.designSystems, [])
  assert.equal(catalog.error, 'design_not_configured')
  assert.equal(called, false)
})

test('getter 返回可用来源时正常查询', async () => {
  const resources: DesignResourceClient = {
    ...createFixtureResources(),
    available: async () => ({ respub: false, monkeyai: true }),
    async list(_source, kind) { return kind === 'template' ? [template('landing')] : [] },
    async detail(_source, kind, id) { return template(id) },
  }
  const catalog = await loadDesignCatalog(designCatalogSource(resources, async () => 'monkeyai'), [], { designType: 'prototype' })
  assert.equal(catalog.templates[0]?.ref.id, 'landing')
  assert.equal(catalog.error, undefined)
})

for (const [kind, total] of [['style', 22], ['design-system', 152]] as const) {
  test(`${kind} 选择目录读完服务端夹为 20 条的分页，保留筛选和顺序`, async () => {
    const calls: ListParams[] = []
    const resources: DesignResourceClient = {
      ...createFixtureResources(),
      async list(_source, requestedKind, params = {}) {
        assert.equal(requestedKind, kind)
        calls.push(params)
        const start = ((params.page ?? 1) - 1) * 20
        return Array.from({ length: Math.max(0, Math.min(20, total - start)) }, (_, i) => template(`resource-${start + i}`, { ref: { kind, id: `resource-${start + i}`, version: 'v1', digest: `sha256:${'a'.repeat(64)}` } }))
      },
    }
    const catalog = await loadDesignCatalog(designCatalogSource(resources), [], { resource: kind, query: 'minimal', category: 'product', ...(kind === 'style' ? { context: 'image' } : {}) })
    const items = kind === 'style' ? catalog.styles! : catalog.designSystems
    assert.equal(catalog.error, undefined)
    assert.equal(items.length, total)
    assert.deepEqual(items.map(item => item.ref.id), Array.from({ length: total }, (_, i) => `resource-${i}`))
    assert.equal(calls.length, Math.ceil(total / 20) + 1)
    assert.ok(calls.every(params => params.q === 'minimal' && params.category === 'product' && params.pageSize === 100))
    if (kind === 'style') assert.ok(calls.every(params => params.context === 'image'))
  })
}

test('完整目录遇到重复页去重终止，模板及显式页码仍只请求一页', async () => {
  const calls: Array<{ kind: string; params: ListParams }> = []
  const resources: DesignResourceClient = {
    ...createFixtureResources(),
    async list(_source, kind, params = {}) {
      calls.push({ kind, params })
      return [template('first'), template('second')]
    },
  }
  const catalog = designCatalogSource(resources)
  assert.equal((await catalog.list('style')).length, 2)
  assert.equal(calls.length, 2)
  assert.equal((await catalog.listAllDesignSystems('', '')).length, 2)
  assert.equal(calls.length, 4)
  await catalog.list('template', { page: 2, pageSize: 20, mode: 'image' })
  await catalog.list('style', { page: 3, pageSize: 10, context: 'image' })
  assert.equal(calls.length, 6)
  assert.deepEqual(calls[4], { kind: 'template', params: { page: 2, pageSize: 20, mode: 'image' } })
  assert.deepEqual(calls[5], { kind: 'style', params: { page: 3, pageSize: 10, context: 'image' } })
})

test('后续页失败时报告错误，不将不完整目录冒充成功', async () => {
  const resources: DesignResourceClient = {
    ...createFixtureResources(),
    async list(_source, _kind, params = {}) {
      if (params.page === 2) throw new Error('next_page_unavailable')
      return [template('first')]
    },
  }
  const catalog = await loadDesignCatalog(designCatalogSource(resources), [], { resource: 'style' })
  assert.equal(catalog.error, 'next_page_unavailable')
  assert.deepEqual(catalog.styles ?? [], [])
})
