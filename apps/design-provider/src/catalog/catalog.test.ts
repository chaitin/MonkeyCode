import assert from 'node:assert/strict'
import test from 'node:test'
import { loadDesignCatalog, loadDesignCatalogDetail, loadLogoCatalogPool, searchDesignCatalogTemplates, type CatalogGet } from './catalog.ts'
import { CANVAS_TOOLS, CanvasTools } from '../canvas/tools.ts'
import { DesignCanvasService } from '../canvas/service.ts'
import type { DesignSessions } from '../sessions.ts'

/** 按会话调画布工具，返回结构化结果或错误 */
function canvasTools(service: DesignCanvasService, catalogGet: CatalogGet) {
  const tools = new CanvasTools({ service, session: headers => String(headers['x-monkeyai-session-id']), changed: () => {}, capture: async () => { throw new Error('unused') }, juryChanged: () => {}, catalogGet })
  return {
    tools,
    call: async (sessionId: string, name: string, args: Record<string, unknown>) => {
      const result = await tools.handle(name, args, { headers: { 'x-monkeyai-session-id': sessionId }, signal: new AbortController().signal, progress: async () => {} })
      return { isError: result.isError, structured: result.structuredContent as any }
    },
  }
}
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'

const digest = (value: string) => value.repeat(64)
const mcp = { name: 'ohmydesign', transport: 'streamable-http' as const, url: 'https://design-prompt.app.baizhi.cloud/mcp', headers: { Authorization: 'Bearer live-key' } }

test('the design catalog reads OpenAPI search pages into selectable refs', async () => {
  const urls: string[] = []
  const catalog = await loadDesignCatalog([mcp], { designType: 'image', mode: 'image', category: 'posters-typography' }, async (url) => {
    urls.push(url)
    const systems = url.includes('design-systems')
    return {
      code: 0,
      data: {
        items: systems
          ? [{ id: 'linear', name: 'Linear', description: 'Software UI', category: 'product', colors: ['#fff'] }]
          : [{
              id: 'landing',
              name: 'Landing',
              localizedName: { zh: '落地页' },
              description: 'A landing page',
              localizedDescription: { zh: '营销落地页' },
              examplePrompt: '设计营销页',
              card_preview: { type: 'video', poster_url: '/openapi/v1/catalog/assets/landing.png', video_url: 'https://storage.baizhi.cloud/landing.mp4', width: 800, height: 1200 },
              download: { sha256: digest('a') },
            }, {
              id: 'image-prompt',
              name: '应用界面样机图',
              template_kind: 'prompt',
              description: '{"type":"YouTube desktop dark mode UI mockup"}',
              content_digest: digest('b'),
            }],
      },
    }
  })
  assert.match(urls[0] ?? '', /\/openapi\/v1\/catalog\/templates\?/)
  assert.match(urls[0] ?? '', /mode=image/)
  assert.match(urls[0] ?? '', /category=posters-typography/)
  assert.doesNotMatch(urls[0] ?? '', /[?&]q=/)
  assert.match(urls[1] ?? '', /\/openapi\/v1\/catalog\/design-systems\?/)
  assert.match(urls[1] ?? '', /page_size=100/)
  assert.equal(catalog.error, undefined)
  assert.equal(catalog.ohMyInspireMcpConnected, true)
  assert.equal(catalog.templates[0]?.name, '落地页')
  assert.equal(catalog.templates[0]?.description, '营销落地页')
  assert.equal(catalog.templates[0]?.examplePrompt, '设计营销页')
  assert.equal(catalog.templates[0]?.ref.kind, 'template')
  assert.equal(catalog.templates[0]?.ref.digest, `sha256:${digest('a')}`)
  assert.equal(catalog.templates[0]?.previewUrl, 'https://design-prompt.app.baizhi.cloud/openapi/v1/catalog/assets/landing.png')
  assert.equal(catalog.templates[0]?.previewVideoUrl, 'https://storage.baizhi.cloud/landing.mp4')
  assert.equal(catalog.templates[0]?.previewWidth, 800)
  assert.equal(catalog.templates[0]?.previewHeight, 1200)
  assert.equal(catalog.templates[1]?.description, '')
  assert.equal(catalog.templates[1]?.examplePrompt, '{"type":"YouTube desktop dark mode UI mockup"}')
  assert.equal(catalog.designSystems[0]?.ref.id, 'linear')
})

test('prototype styles are searchable without template or remote catalog requests', async () => {
  const catalog = await loadDesignCatalog([], { resource: 'style', designType: 'prototype' }, async () => { throw new Error('style lookup must be local') })
  assert.ok(catalog.styles?.length)
  assert.ok(catalog.styles?.every(style => style.ref.kind === 'style' && style.context === 'prototype'))
  for (const style of catalog.styles ?? []) {
    assert.match(style.previewUrl ?? '', /^\/design-styles\/prototype-[a-z0-9-]+\.webp$/)
    assert.ok(existsSync(join(import.meta.dirname, '../../../../apps/web/public', style.previewUrl!)), `missing bundled preview: ${style.ref.id}`)
  }
  const first = catalog.styles![0]
  const match = await loadDesignCatalog([], { resource: 'style', query: first.name, category: first.category, context: 'prototype' })
  assert.ok(match.styles?.some(style => style.ref.id === first.ref.id))
  assert.deepEqual(match.templates, [])
  const decks = await loadDesignCatalog([], { resource: 'style', designType: 'slide_deck', context: 'deck' }, async () => { throw new Error('style lookup must be local') })
  assert.ok(decks.styles?.length)
  assert.ok(decks.styles?.every(style => style.context === 'deck' && style.previewUrl?.startsWith('/design-styles/deck-')))
  for (const style of decks.styles ?? []) assert.ok(existsSync(join(import.meta.dirname, '../../../../apps/web/public', style.previewUrl!)), `missing bundled preview: ${style.ref.id}`)
  const all = await loadDesignCatalog([], { resource: 'style', context: 'all' }, async () => { throw new Error('style lookup must be local') })
  assert.equal(all.styles?.length, 96)
  assert.deepEqual([...new Set(all.styles?.map(style => style.context))].sort(), ['deck', 'document', 'image', 'prototype', 'video'])
  assert.ok(all.styles?.every(style => style.previewUrl === `/design-styles/${style.ref.id}.webp`))
  const detail = await loadDesignCatalogDetail('prototype-aurora-dark', async () => { throw new Error('bundled style detail must stay local') })
  assert.equal(detail.ref.kind, 'style')
  assert.equal(detail.ref.id, 'prototype-aurora-dark')
  assert.equal(detail.name, 'Aurora dark')
})

test('design systems search the bundled OpenDesign directory without template requests', async () => {
  const result = await loadDesignCatalog([], { resource: 'design-system', query: 'linear' }, async () => { throw new Error('design-system lookup must be local') })
  assert.deepEqual(result.templates, [])
  assert.equal(result.designSystems[0]?.name, 'Linear')
  assert.ok(result.designSystems[0]?.colors?.length)
  assert.equal(result.designSystems[0]?.ref.kind, 'design-system')
  const all = await loadDesignCatalog([], { resource: 'design-system' }, async () => { throw new Error('design-system lookup must be local') })
  assert.equal(all.designSystems.length, 152)
})

test('OpenAPI catalog requests never forward MCP credentials', async () => {
  const seen: Record<string, string>[] = []
  await loadDesignCatalog([mcp], {}, async (_url, headers) => {
    seen.push(headers)
    return { code: 0, data: { items: [] } }
  })
  assert.equal(seen.length, 2)
  for (const headers of seen) {
    assert.equal(headers.Authorization, undefined)
    assert.equal(headers.Accept, 'application/json')
  }
})

test('a catalog API error is returned as catalog state instead of throwing', async () => {
  const catalog = await loadDesignCatalog([mcp], {}, async () => {
    throw new Error('invalid or missing API key')
  })
  assert.deepEqual(catalog.templates, [])
  assert.deepEqual(catalog.designSystems, [])
  assert.equal(catalog.ohMyInspireMcpConnected, true)
  assert.equal(catalog.error, 'invalid or missing API key')
})

test('the public catalog works without local MCP credentials', async () => {
  let called = false
  const catalog = await loadDesignCatalog([], {}, async () => {
    called = true
    return { code: 0, data: { items: [] } }
  })
  assert.equal(called, true)
  assert.equal(catalog.ohMyInspireMcpConnected, false)
  assert.equal(catalog.error, undefined)
})

test('catalog preview is saved as a readable workspace image without fetching untrusted hosts', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'logo-preview-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const sessions = { context: async (sessionId: string) => ({ sessionId, cwd: workspace, payload: { canvasId: 'logo-canvas' } }) } as unknown as DesignSessions
  const canvas = new DesignCanvasService(sessions)
  const originalFetch = globalThis.fetch
  let fetchCount = 0
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#000000' } }).png().toBuffer()
  globalThis.fetch = async () => { fetchCount++; return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }) }
  t.after(() => { globalThis.fetch = originalFetch })
  await assert.rejects(canvas.saveCatalogPreview('logo-session', 'https://other.example/preview'), /invalid_catalog_preview_url/)
  assert.equal(fetchCount, 0)
  const path = await canvas.saveCatalogPreview('logo-session', 'https://storage.baizhi.cloud/preview')
  assert.match(path, /^\.monkeyai\/media\/generated\/.*\.png$/)
  assert.equal(fetchCount, 1)
  assert.equal(readFileSync(join(workspace, path)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
})

test('Logo pool uses the secondary category rather than semantic query', async () => {
  let requestedUrl = ''
  const templates = await loadLogoCatalogPool(async (url, headers) => {
    requestedUrl = url
    assert.deepEqual(headers, { Accept: 'application/json' })
    return { code: 0, data: { items: [{ id: 'logo-1', category: 'logo', template_kind: 'prompt', name: 'Logo' }] } }
  })
  assert.match(requestedUrl, /\/templates\?page=1&page_size=20&mode=image&category=logo$/)
  assert.doesNotMatch(requestedUrl, /[?&]q=/)
  assert.equal(templates[0]?.ref.id, 'logo-1')
})

test('Logo batches draw four unique unused category templates, then report exhaustion', async t => {
  const urls: string[] = []
  const previews: string[] = []
  const canvas = { saveCatalogPreview: async (_sessionId: string, url: string) => { previews.push(url); return '.monkeyai/media/generated/template-reference.png' } } as DesignCanvasService
  const { tools, call: callTool } = canvasTools(canvas, async url => {
    urls.push(url)
    const detailId = url.match(/\/templates\/([^/?]+)$/)?.[1]
    return detailId
      ? { code: 0, data: { id: detailId, name: detailId, cover_url: 'https://storage.baizhi.cloud/reference', template_kind: 'prompt', localizedPrompt: { zh: `完整提示词 ${detailId}` } } }
      : { code: 0, data: { items: Array.from({ length: 20 }, (_, i) => ({ id: `logo-${i}`, category: 'logo', name: `Logo ${i}`, template_kind: 'prompt' })) } }
  })
  assert.ok(CANVAS_TOOLS.some(tool => tool.name === 'design_catalog_logo_batch'))
  const call = async (exclude_ids?: string[]) => (await callTool('logo-session', 'design_catalog_logo_batch', exclude_ids ? { exclude_ids } : {})).structured as { templates: Array<{ ref: { id: string }; examplePrompt: string; previewSourcePath?: string; previewStatus?: string }>; exhausted: boolean; remaining: number }
  const used: string[] = []
  for (let batch = 0; batch < 5; batch++) {
    const result = await call(batch === 2 ? used : undefined)
    assert.equal(result.templates.length, 4)
    assert.equal(result.exhausted, false)
    assert.equal(result.remaining, 16 - batch * 4)
    for (const template of result.templates) {
      assert.ok(!used.includes(template.ref.id), 'no template may repeat across batches')
      assert.match(template.examplePrompt, /完整提示词/)
      assert.equal(template.previewSourcePath, '.monkeyai/media/generated/template-reference.png')
      assert.equal(template.previewStatus, 'available')
      used.push(template.ref.id)
    }
  }
  assert.equal(new Set(used).size, 20)
  assert.equal(previews.length, 20)
  const exhausted = await call()
  assert.deepEqual(exhausted.templates, [])
  assert.equal(exhausted.exhausted, true)
  assert.equal(exhausted.remaining, 0)
  assert.ok(urls.every(url => !/[?&]q=/.test(url)), 'Logo batches never use semantic search')
  assert.ok(urls.filter(url => url.includes('/templates?')).every(url => url.includes('category=logo')))
  const afterReconnect = await callTool('resumed-session', 'design_catalog_logo_batch', { exclude_ids: used })
  assert.equal(afterReconnect.structured.exhausted, true)
  tools.forget('logo-session')
})

test('agent image-template search reads the public catalog without design-system dependency', async () => {
  const urls: string[] = []
  const templates = await searchDesignCatalogTemplates('logo', 2, async (url, headers) => {
    urls.push(url)
    assert.deepEqual(headers, { Accept: 'application/json' })
    return { code: 0, data: { items: [{ id: 'mark', name: 'Logo', template_kind: 'prompt' }] } }
  })
  assert.equal(urls.length, 1)
  assert.match(urls[0]!, /\/catalog\/templates\?page=2&page_size=20&mode=image&q=logo$/)
  assert.equal(templates[0]?.ref.id, 'mark')
  await assert.rejects(searchDesignCatalogTemplates('logo', 0), /invalid_design_catalog_page/)
})

test('design session MCP exposes the same catalog search and full detail as the homepage', async t => {
  const requests: string[] = []
  const { call: callTool } = canvasTools({} as DesignCanvasService, async (url, headers) => {
    if (url.includes('q=offline')) throw new Error('catalog_unavailable')
    requests.push(url)
    assert.deepEqual(headers, { Accept: 'application/json' })
    return url.includes('/templates/')
      ? { code: 0, data: { id: 'logo-mark', name: 'Logo', template_kind: 'prompt', localizedPrompt: { zh: '完整 Logo 提示词' } } }
      : { code: 0, data: { items: [{ id: 'logo-mark', name: 'Logo', template_kind: 'prompt' }] } }
  })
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
  assert.equal(requests.length, 2)
  assert.match(requests[0]!, /mode=image&q=logo/)
  assert.match(requests[1]!, /\/templates\/logo-mark$/)
  const styleDetail = await call('design_catalog_detail', { id: 'prototype-aurora-dark' })
  assert.notEqual(styleDetail.result.isError, true)
  assert.equal(styleDetail.result.structuredContent?.template?.ref?.kind, 'style')
  assert.equal(styleDetail.result.structuredContent?.template?.ref?.id, 'prototype-aurora-dark')
  assert.equal(requests.length, 2, 'bundled style detail must not hit the template endpoint')
  const styleVersion = await call('design_catalog_detail', { id: 'catalog-f1eaa1c44505' })
  assert.equal(styleVersion.result.isError, true)
  assert.equal(requests.length, 2)
  const invalid = await call('design_catalog_search', { page: 0 })
  assert.equal(invalid.result.isError, true)
  const offline = await call('design_catalog_search', { query: 'offline' })
  assert.equal(offline.result.isError, true)
  assert.equal(requests.length, 2)
})

test('template detail returns the complete prompt from the detail endpoint', async () => {
  let requestedUrl = ''
  let requestedHeaders: Record<string, string> = {}
  const detail = await loadDesignCatalogDetail('landing page', async (url, headers) => {
    requestedUrl = url
    requestedHeaders = headers
    return {
      code: 0,
      data: {
        id: 'landing page',
        name: 'Landing',
        template_kind: 'prompt',
        description: '被截断的提示词…',
        localizedPrompt: { zh: '完整且未截断的提示词' },
        content_digest: digest('c'),
      },
    }
  })
  assert.match(requestedUrl, /\/openapi\/v1\/catalog\/templates\/landing%20page$/)
  assert.deepEqual(requestedHeaders, { Accept: 'application/json' })
  assert.equal(detail.description, '')
  assert.equal(detail.examplePrompt, '完整且未截断的提示词')
})
