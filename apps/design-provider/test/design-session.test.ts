/**
 * [INPUT]: 依赖真实 runtime、设计提供方、媒体替身和会话引擎夹具。
 * [OUTPUT]: 验证裁剪与消除结果的提交语言、设计创建、风格选择、画布工具、媒体任务和附件契约；普通与隔离会话不再注册或预加载交付 MCP。
 * [POS]: 设计会话端到端回归；真实引擎场景显式选择。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import sharp from 'sharp'
import { DESIGN_AGENT_TOOL_ALLOWLIST, DESIGN_CANVAS_CHANGED, DESIGN_CANVAS_TOOLS, DESIGN_JURY_CHANGED, DESIGN_STATE_CHANGED, type CanvasMediaResponse, type DesignTaskState, type HtmlCanvasNode, type ImageCanvasNode } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { BUILTIN_DESIGN_EXPERT_ID } from '../src/capability.ts'
import { CANVAS_TOOLS } from '../src/canvas/tools.ts'
import { designSystemRef as fixtureDesignSystemRef, styleRef as fixtureStyleRef } from './resource-fixtures.ts'
import { MEDIA_MCP_TOOLS } from '../src/media/tools.ts'
import { designSelection } from '../src/task/task.ts'
import { GATEWAY_KEY, eventually, selection, startDesign, until } from './harness.ts'

// 设计会话的完整行为：建会话时设计能力建画布、写任务说明；界面经 /cap 改画布、做媒体处理；引擎经会话配置里的地址调画布与媒体工具。

function backendMediaFetch(render: (body: Record<string, any>) => Buffer | Promise<Buffer>, onRequest?: (body: Record<string, any>) => void): typeof globalThis.fetch {
  const outputs = new Map<string, Buffer>()
  let sequence = 0
  return async (input, init) => {
    const url = new URL(String(input))
    assert.equal(new Headers(init?.headers).get('x-api-key'), GATEWAY_KEY)
    if (url.pathname === '/v1/images/inputs') return Response.json({ file_id: `file-${++sequence}` }, { status: 201 })
    if (url.pathname === '/v1/images/generations' || url.pathname === '/v1/images/edits') {
      const body = JSON.parse(String(init?.body)) as Record<string, any>
      onRequest?.(body)
      const id = `output-${++sequence}`
      outputs.set(id, await render(body))
      return Response.json({ id: `task-${sequence}`, status: 'succeeded', outputs: [{ url: `/v1/images/outputs/${id}`, mime_type: 'image/png' }] }, { status: 202 })
    }
    const id = url.pathname.split('/').at(-1)!
    const output = outputs.get(id)
    return output ? new Response(new Uint8Array(output), { headers: { 'content-type': 'image/png' } }) : new Response(null, { status: 404 })
  }
}

const design = (extra: Record<string, unknown> = {}) => ({ capabilities: { design: { ...selection, ...extra } } })

test('Agent image requests append live style without changing engine configuration or the base prompt', async t => {
  const requests: Record<string, any>[] = []
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#eeeeee' } }).png().toBuffer()
  const f = await startDesign(t, { fetch: backendMediaFetch(() => png, body => requests.push(body)) })
  const client = f.client('image-style-ui')
  await client.init()
  const sessionId = await client.newSession(design({ designType: 'image', initialArtifactType: 'image' }))
  await eventually(() => f.currentConfig(sessionId)?.mcp_config.servers.some(server => server.name === 'monkeyai-media') === true, 'image session receives the media MCP server')
  const config = JSON.stringify(f.currentConfig(sessionId))
  const prompt = '窗边的猫'
  const generate = async () => {
    const result = await f.agentTool(sessionId, 'monkeyai-media', 'media_generate_image', { prompt })
    assert.notEqual(result.isError, true, result.text)
    return requests.at(-1)!.prompt as string
  }
  assert.equal(await generate(), prompt)
  await f.ui('design_style_decision', { sessionId, decision: 'selected', styleRef: fixtureStyleRef('image-poster-neon-cyber') })
  const neon = await generate()
  assert.ok(neon.startsWith(prompt + '\n\nSelected visual style:'))
  assert.match(neon, /Neon contrast and bold poster typography/)
  assert.equal(await generate(), neon)
  assert.equal(JSON.stringify(f.currentConfig(sessionId)), config, '风格不写入引擎配置或固定工具前缀')
  await f.ui('design_style_decision', { sessionId, decision: 'selected', styleRef: fixtureStyleRef('prototype-swiss-minimal') })
  const swiss = await generate()
  assert.ok(swiss.startsWith(prompt))
  assert.match(swiss, /Precise grid, red geometric accents/)
  assert.doesNotMatch(swiss, /Neon contrast/)
  const mediaEntry = (id: string) => f.currentConfig(id)?.mcp_config.servers.find(server => server.name === 'monkeyai-media')
  const beforeRestart = mediaEntry(sessionId)!.headers!.Authorization
  await f.restartDesign()
  await eventually(() => mediaEntry(sessionId)?.headers?.Authorization !== beforeRestart, 'image style session receives new media credentials')
  assert.equal(await generate(), swiss, '重启后沿用已保存的风格')
  const other = await client.newSession(design({ designType: 'image', initialArtifactType: 'image' }))
  const unstyled = await f.agentTool(other, 'monkeyai-media', 'media_generate_image', { prompt })
  assert.notEqual(unstyled.isError, true, unstyled.text)
  assert.equal(requests.at(-1)!.prompt, prompt, '不串会话')
  const ordinaryId = await client.newSession({ capabilities: { design: { profile: 'media' } } })
  const ordinaryBefore = mediaEntry(ordinaryId)!.headers!.Authorization
  await f.restartDesign()
  await eventually(() => [sessionId, ordinaryId].every(id => {
    const current = mediaEntry(id)?.headers?.Authorization
    return Boolean(current && current !== ordinaryBefore)
  }), 'design and ordinary sessions receive new media credentials')
  const ordinary = await f.agentTool(ordinaryId, 'monkeyai-media', 'media_generate_image', { prompt })
  assert.notEqual(ordinary.isError, true, ordinary.text)
  assert.equal(requests.at(-1)!.prompt, prompt, '普通媒体会话重启后也保持原文')
  const ui = await f.freshUi()
  await ui('design_style_decision', { sessionId, decision: 'skipped' })
  assert.equal(await generate(), prompt)
})

test('an initial poster reuses a UI text container and retains separate background, text and composite nodes', async t => {
  const f = await startDesign(t, { imageModel: false })
  const client = f.client('layered-poster-ui')
  await client.init()
  const sessionId = await client.newSession(design({ designType: 'image', initialArtifactType: 'poster' }))
  const created = await f.ui<{ nodeIds: string[] }>('canvas_create_html', { sessionId, x: 120, y: 240, width: 1080, height: 1440 })
  const nodeId = created.nodeIds[0]!
  await f.ui('canvas_select', { sessionId, nodeIds: [nodeId], focusedNodeId: nodeId })
  const selected = await f.agentTool<{ nodes: Array<HtmlCanvasNode & { artifact_path: string }> }>(sessionId, 'monkeyai-canvas', 'canvas_get_selection', {})
  assert.equal(selected.isError, undefined, selected.text)
  const node = selected.result!.nodes[0]!
  assert.equal(node.id, nodeId)
  assert.equal(node.empty, true)
  writeFileSync(join(node.artifact_path, 'index.html'), '<!doctype html><style>html,body{margin:0;background:transparent}h1{font-size:180px;color:white;transform:rotate(-8deg);transform-origin:left center}</style><h1>向上生长</h1>')
  const textOnly = await f.agentTool(sessionId, 'monkeyai-canvas', 'canvas_commit_html', { node_id: nodeId })
  assert.equal(textOnly.isError, undefined, 'initial poster label must not block a later text-only task')
  const preparedText = await f.agentTool(sessionId, 'monkeyai-canvas', 'canvas_update_node', { operation: { type: 'node.update', nodeId, patch: { type: 'html', passThrough: true } } })
  assert.equal(preparedText.isError, undefined, preparedText.text)
  writeFileSync(join(f.workspace, 'poster-background.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><rect width="1080" height="1440" fill="#123456"/></svg>')
  const background = await f.agentTool<{ node: ImageCanvasNode }>(sessionId, 'monkeyai-canvas', 'canvas_create_image', { source_path: 'poster-background.svg', title: '底图', x: 120, y: 240, width: 1080, height: 1440 })
  assert.equal(background.isError, undefined, background.text)
  const image = background.result!.node
  const aligned = await f.agentTool(sessionId, 'monkeyai-canvas', 'canvas_update_node', { operation: { type: 'node.update', nodeId, patch: { type: 'html', passThrough: true, zIndex: image.zIndex + 1 } } })
  assert.equal(aligned.isError, undefined, aligned.text)
  const committed = await f.agentTool<{ document: { nodes: Array<HtmlCanvasNode | ImageCanvasNode> } }>(sessionId, 'monkeyai-canvas', 'canvas_commit_html', { node_id: nodeId })
  assert.equal(committed.isError, undefined, committed.text)
  assert.equal(committed.result!.document.nodes.length, 2)
  const text = committed.result!.document.nodes.find(node => node.id === nodeId) as HtmlCanvasNode
  assert.equal(text.passThrough, true)
  assert.equal(text.empty, undefined)
  assert.deepEqual([text.x, text.y, text.width, text.height], [image.x, image.y, image.width, image.height])
  const captured = await f.agentTool<{ preview_path: string; composite_node: ImageCanvasNode }>(sessionId, 'monkeyai-canvas', 'canvas_capture_preview', { node_id: nodeId, include_node_ids: [image.id] })
  assert.equal(captured.isError, undefined, captured.text)
  const composite = captured.result!.composite_node
  assert.equal(composite.title, '合成海报')
  assert.equal(existsSync(captured.result!.preview_path), true)
  assert.equal(new Set([nodeId, image.id, composite.id]).size, 3)
  assert.notEqual(composite.source, image.source)
  assert.match(f.renders[0]!.html, /向上生长/)
  assert.match(f.renders[0]!.html, /rotate\(-8deg\)/)
  assert.match(f.renders[0]!.html, /data:image\/(?:png|svg\+xml);base64/)
  const reviews = ['designer', 'critic', 'brand', 'accessibility', 'copy'].map(role => ({ role, score: 8.5, summary: `${role} passed`, findings: [] }))
  const jury = await f.agentTool<{ passed: boolean }>(sessionId, 'monkeyai-canvas', 'design_jury_submit', { node_id: nodeId, round: 1, reviews })
  assert.equal(jury.isError, undefined, jury.text)
  assert.equal(jury.result!.passed, true)
  const previousCanvasUrl = f.currentConfig(sessionId)!.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')!.url
  await f.restartDesign()
  await eventually(() => {
    const currentCanvasUrl = f.currentConfig(sessionId)?.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')?.url
    return Boolean(currentCanvasUrl && currentCanvasUrl !== previousCanvasUrl)
  }, 'layered poster receives the restarted canvas endpoint')
  const current = await f.agentTool<{ document: { nodes: Array<HtmlCanvasNode | ImageCanvasNode> } }>(sessionId, 'monkeyai-canvas', 'canvas_get_document', {})
  assert.equal(current.result!.document.nodes.length, 3)
  assert.ok(current.result!.document.nodes.some(node => node.id === image.id && node.type === 'image'))
  assert.ok(current.result!.document.nodes.some(node => node.id === nodeId && node.type === 'html' && node.passThrough === true))
  assert.ok(current.result!.document.nodes.some(node => node.id === composite.id && node.type === 'image'))
})

test('extracted layers have tight transparent bounds and independent persisted geometry, with progress reported', async (t) => {
  const pixels = Buffer.alloc(12 * 12 * 3)
  for (let i = 0; i < 144; i++) pixels.set([0, 255, 0], i * 3)
  for (let y = 3; y < 9; y++) for (let x = 4; x < 8; x++) pixels.set([220, 40, 30], (y * 12 + x) * 3)
  const png = await sharp(pixels, { raw: { width: 12, height: 12, channels: 3 } }).png().toBuffer()
  const f = await startDesign(t, { fetch: backendMediaFetch(async body => {
    const prompt = String(body.prompt)
    const background = prompt.includes('"kind":"background"')
    const key = prompt.match(/#[0-9A-F]{6}/i)?.[0] ?? '#FFFFFF'
    const value = Number.parseInt(key.slice(1), 16)
    const isolated = Buffer.alloc(12 * 12 * 3)
    for (let pixel = 0; pixel < 144; pixel++) isolated.set([(value >> 16) & 255, (value >> 8) & 255, value & 255], pixel * 3)
    for (let y = 3; y < 9; y++) for (let x = 4; x < 8; x++) isolated.set([220, 40, 30], (y * 12 + x) * 3)
    return background ? png : sharp(isolated, { raw: { width: 12, height: 12, channels: 3 } }).png().toBuffer()
  }) })
  const client = f.client('layer-ui')
  await client.init()
  const sessionId = await client.newSession(design({ designType: 'image' }))
  const imported = await f.ui<CanvasMediaResponse>('canvas_import_image', { sessionId, name: 'source.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`, x: 100, y: 200 })
  const nodeId = imported.nodeIds[0]!
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.resize', nodeId, width: 240, height: 120 } })
  const progress: { progress: number; total?: number; message?: string }[] = []
  const result = await f.ui<CanvasMediaResponse>('canvas_media', { sessionId, nodeId, replaceNodeId: nodeId, action: 'extract_layers', layers: [
    { name: '背景', description: '背景', kind: 'background' },
    { name: '主体', description: '红色主体', kind: 'object' },
  ] }, value => progress.push(value))
  assert.deepEqual(progress.map(value => value.message), ['generating', 'generating', 'compositing'], 'each layer and the final compositing are reported')
  assert.equal(progress[0]?.total, 2)
  const [background, foreground] = result.document.nodes as ImageCanvasNode[]
  assert.equal(background!.id, nodeId, '预建副本应原位替换为首个图层')
  assert.equal(result.document.nodes.length, 2, '一次分层不应额外保留处理副本')
  assert.deepEqual(result.nodeIds, [background!.id, foreground!.id])
  assert.deepEqual([background!.x, background!.y, background!.width, background!.height], [100, 200, 240, 120])
  assert.deepEqual([foreground!.x, foreground!.y, foreground!.width, foreground!.height], [180, 230, 80, 60])
  assert.deepEqual(foreground!.crop, { x: 4 / 12, y: 3 / 12, width: 4 / 12, height: 6 / 12 })
  const layerFile = join(f.workspace, '.monkeyai/design', result.document.id, foreground!.source)
  const alpha = await sharp(layerFile).ensureAlpha().extractChannel('alpha').raw().toBuffer()
  assert.equal(alpha[0], 0)
  assert.equal(alpha[5 * 12 + 5], 255)
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.move', nodeId: foreground!.id, x: 500, y: 600 } })
  const moved = await f.ui<{ document: { nodes: ImageCanvasNode[] } }>('canvas_get', { sessionId })
  assert.deepEqual(moved.document.nodes[0], background)
  assert.deepEqual([moved.document.nodes[1]!.x, moved.document.nodes[1]!.y], [500, 600])
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.delete', nodeId: foreground!.id } })
  const deleted = await f.ui<{ document: { nodes: ImageCanvasNode[] } }>('canvas_get', { sessionId })
  assert.deepEqual(deleted.document.nodes, [background])
  assert.ok(f.notifications.some(item => item.method === DESIGN_CANVAS_CHANGED && item.params.sessionId === sessionId), 'canvas changes reach the interface')
})

test('design selection must be explicit, user-owned, and supported', () => {
  const generic = { templateRef: null, designSystemRef: null, mediaModelId: null }
  assert.deepEqual(designSelection(generic), generic)
  assert.deepEqual(designSelection(selection), selection)
  assert.equal(designSelection({ ...selection, designType: 'image' })?.designType, 'image')
  assert.deepEqual(designSelection({ ...selection, designType: 'slide_deck' }), { ...selection, designType: 'slide_deck' })
  assert.deepEqual(designSelection({ ...selection, designType: 'video' }), { ...selection, designType: 'video' })
  assert.equal(designSelection(undefined), undefined)
  assert.throws(() => designSelection({ ...selection, designTypeSource: 'agent' }))
  assert.throws(() => designSelection({ ...selection, designType: 'mobile' }))
  assert.throws(() => designSelection({ designType: 'prototype', designTypeSource: 'user' }))
  const styleRef = { kind: 'style', id: 'prototype-minimal', version: 'catalog-v1', digest: 'sha256:' + 'a'.repeat(64) }
  assert.deepEqual(designSelection({ ...selection, styleRef })?.styleRef, styleRef)
  assert.throws(() => designSelection({ ...selection, styleRef: { ...styleRef, kind: 'template' } }))
})

test('a general design session initializes an untyped editable canvas', async t => {
  const f = await startDesign(t)
  const client = f.client('general-design')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { templateRef: null, designSystemRef: null, mediaModelId: null } } })
  const state = await f.ui<DesignTaskState>('design_state', { sessionId })
  assert.equal(state.designType, undefined)
  assert.ok(state.canvasId)
  const canvas = await f.ui<{ document: { nodes: unknown[] } }>('canvas_get', { sessionId })
  assert.deepEqual(canvas.document.nodes, [])
  const created = await f.ui<{ nodeIds: string[] }>('canvas_create_html', { sessionId, x: 0, y: 0 })
  await f.ui('canvas_select', { sessionId, nodeIds: created.nodeIds, focusedNodeId: created.nodeIds[0] })
  const waiting = f.agentTool(sessionId, 'monkeyai-canvas', 'canvas_get_selection', {})
  const skipped = await f.ui<DesignTaskState>('design_style_decision', { sessionId, decision: 'skipped' })
  const resumed = await waiting
  assert.equal(resumed.isError, undefined)
  assert.equal(skipped.designType, undefined)
  assert.equal(skipped.styleDecision, 'skipped')
})

test('ordinary media profile exposes image and video generation without loading the canvas or design expert', async t => {
  const f = await startDesign(t)
  const client = f.client('ordinary-media')
  await client.init()
  const sessionId = await client.newSession({ capabilities: { design: { profile: 'media' } } })
  const creation = f.created(sessionId)!
  assert.equal(creation.expert_id, undefined)
  assert.deepEqual(creation.preload_tools, [
    'mcp__monkeyai-media__media_edit_image',
    'mcp__monkeyai-media__media_generate_image',
    'mcp__monkeyai-media__media_generate_video',
    'mcp__monkeyai-media__media_get_image_model',
    'mcp__monkeyai-media__media_get_video_model',
  ])
  assert.equal(creation.resource_config.mcp_config.servers.some(server => server.name === 'monkeyai-canvas'), false)
  assert.equal(creation.resource_config.mcp_config.servers.some(server => server.name === 'monkey_deliverables'), false, '成果交付不再作为连接器注册')
  const media = creation.resource_config.mcp_config.servers.find(server => server.name === 'monkeyai-media')
  assert.deepEqual(media?.tool_filter?.whitelist, ['media_generate_image', 'media_get_image_model', 'media_edit_image', 'media_generate_video', 'media_get_video_model'])
  assert.equal(media?.headers?.['X-MonkeyAI-Session-ID'], sessionId)
  assert.equal(creation.resource_config.rules.some(rule => rule.path.includes('/.monkeyai/design/')), false)
  const imageQuery = await f.agentTool(sessionId, 'monkeyai-media', 'media_get_image_model', {})
  assert.equal(imageQuery.isError, true)
  assert.match(imageQuery.text ?? '', /media_model_not_configured/, '图片能力查询到达当前会话模型解析器')
  const query = await f.agentTool(sessionId, 'monkeyai-media', 'media_get_video_model', {})
  assert.equal(query.isError, true)
  assert.match(query.text ?? '', /media_video_model_not_configured/, 'read-only query reaches the runtime model resolver, not an unknown tool')
})

test('canvas HTML definitions stay session-scoped across concurrent prototype and PPT clients and restart', async t => {
  const f = await startDesign(t)
  const client = f.client('scoped-canvas-tools')
  await client.init()
  const prototypeId = await client.newSession(design())
  const deckId = await client.newSession(design({ designType: 'slide_deck' }))
  const entry = (sessionId: string) => f.currentConfig(sessionId)!.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')!
  const connect = async (sessionId: string) => {
    const config = entry(sessionId)
    const mcp = new Client({ name: 'engine-scoped-tools', version: '1' })
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url!), { requestInit: { headers: config.headers } }))
    t.after(() => mcp.close())
    return mcp
  }
  const checkDefinitions = async () => {
    const [prototype, deck] = await Promise.all([connect(prototypeId), connect(deckId)])
    for (let round = 0; round < 2; round++) {
      const [prototypeTools, deckTools] = await Promise.all([prototype.listTools(), deck.listTools()])
      for (const tools of [prototypeTools.tools, deckTools.tools]) assert.deepEqual(tools.map(tool => tool.name), DESIGN_CANVAS_TOOLS)
      const html = prototypeTools.tools.find(tool => tool.name === 'canvas_create_html')!
      assert.equal(Object.hasOwn(html.inputSchema.properties!, 'slide_index'), true, '网页任务也允许显式声明 PPT 页序')
      assert.equal(Object.hasOwn(html.inputSchema.properties!, 'style_source'), false)
      assert.doesNotMatch(JSON.stringify(html), /style_source|edit-existing-deck/)
      assert.deepEqual(deckTools.tools.find(tool => tool.name === 'canvas_create_html'), CANVAS_TOOLS.find(tool => tool.name === 'canvas_create_html'))
    }
  }
  await checkDefinitions()
  for (const sessionId of [prototypeId, deckId]) await f.ui('design_style_decision', { sessionId, decision: 'skipped' })
  const page = await f.agentTool<{ node: HtmlCanvasNode; artifact_path: string }>(prototypeId, 'monkeyai-canvas', 'canvas_create_html', { title: 'Web console' })
  assert.equal(page.isError, undefined, page.text)
  assert.equal(page.result!.node.slideIndex, undefined)
  assert.equal(page.result!.node.draft, true)
  writeFileSync(join(page.result!.artifact_path, 'index.html'), '<!doctype html><main><h1>Web console</h1></main>')
  assert.equal((await f.agentTool(prototypeId, 'monkeyai-canvas', 'canvas_commit_html', { node_id: page.result!.node.id })).isError, undefined)
  const slides = new Map<number, string>()
  for (const slideIndex of [2, 1]) {
    const slide = await f.agentTool<{ node: HtmlCanvasNode; artifact_path: string }>(deckId, 'monkeyai-canvas', 'canvas_create_html', { title: `Slide ${slideIndex}`, slide_index: slideIndex })
    assert.equal(slide.isError, undefined, slide.text)
    assert.equal(slide.result!.node.slideIndex, slideIndex)
    assert.equal(slide.result!.node.draft, true)
    slides.set(slideIndex, slide.result!.artifact_path)
    writeFileSync(join(slide.result!.artifact_path, 'index.html'), `<!doctype html><h1>Slide ${slideIndex}</h1>`)
    assert.equal((await f.agentTool(deckId, 'monkeyai-canvas', 'canvas_commit_html', { node_id: slide.result!.node.id })).isError, undefined)
  }
  const duplicate = await f.agentTool(deckId, 'monkeyai-canvas', 'canvas_create_html', { slide_index: 1 })
  assert.equal(duplicate.isError, true)
  assert.equal(duplicate.text, 'duplicate_canvas_slide_index')
  const prepared = await f.agentTool<{ manifest_path: string; slide_count: number }>(deckId, 'monkeyai-canvas', 'canvas_prepare_pptx', {})
  assert.equal(prepared.isError, undefined, prepared.text)
  assert.equal(prepared.result!.slide_count, 2)
  const manifest = JSON.parse(readFileSync(prepared.result!.manifest_path, 'utf8'))
  assert.deepEqual(manifest.slides, [1, 2].map(slide_index => ({ slide_index, artifact_path: slides.get(slide_index) })))

  const before = entry(prototypeId).headers!.Authorization
  await f.restartDesign()
  await eventually(() => [prototypeId, deckId].every(sessionId => {
    const authorization = entry(sessionId)?.headers?.Authorization
    return typeof authorization === 'string' && authorization !== before
  }), 'new credentials pushed to both sessions')
  await checkDefinitions()
})

test('an invalid design selection keeps the session from being created', async t => {
  const f = await startDesign(t)
  const client = f.client('invalid-design')
  await client.init()
  await assert.rejects(client.newSession(design({ designTypeSource: 'agent' })), (error: { data?: { reason?: string } }) => error.data?.reason === 'design_type_must_be_user_selected')
  await assert.rejects(client.newSession(design({ designType: 'mobile' })), (error: { data?: { reason?: string } }) => error.data?.reason === 'design_type_not_available')
})

test('prototype style decision is recorded before generation and announced to every interface', async t => {
  const f = await startDesign(t)
  const client = f.client('style-decision-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const ref = fixtureStyleRef('prototype-swiss-minimal')
  await assert.rejects(f.ui('design_style_decision', { sessionId, decision: 'selected' }), /style_ref_required/)
  const waiting = f.agentTool(sessionId, 'monkeyai-canvas', 'design_await_style_choice', {})
  const selected = await f.ui<DesignTaskState>('design_style_decision', { sessionId, decision: 'selected', styleRef: ref })
  const resumed = await waiting
  assert.equal(resumed.isError, undefined)
  assert.match(resumed.text ?? '', /selected/)
  assert.equal(selected.styleDecision, 'selected')
  assert.equal(selected.styleRef?.id, ref.id)
  await eventually(() => f.notifications.some(item => item.method === DESIGN_STATE_CHANGED && (item.params.design as DesignTaskState).styleDecision === 'selected'), 'style decision notification')
  const skipped = await f.ui<DesignTaskState>('design_style_decision', { sessionId, decision: 'skipped' })
  assert.equal(skipped.styleDecision, 'skipped')
  assert.equal(skipped.styleRef, null)
  const state = await f.ui<DesignTaskState>('design_state', { sessionId })
  assert.equal(state.styleDecision, 'skipped', 'the decision survives as the design state')
})

for (const [designType, styleId] of [
  [undefined, 'image-poster-neon-cyber'],
  ['image', 'image-poster-neon-cyber'],
  ['video', 'video-swiss-pulse'],
] as const) {
  test(`design style selection and clearing persist for ${designType ?? 'untyped'} tasks`, async t => {
    const f = await startDesign(t)
    const client = f.client('style-decision-' + (designType ?? 'untyped'))
    await client.init()
    const sessionId = await client.newSession(design({ designType, designTypeSource: designType ? 'user' : undefined, ...(designType === 'image' ? { initialArtifactType: 'poster' } : {}) }))
    const ref = fixtureStyleRef(styleId)
    await assert.rejects(f.ui('design_style_decision', { sessionId, decision: 'selected' }), /style_ref_required/)
    await assert.rejects(f.ui('design_style_decision', { sessionId, decision: 'invalid' }), /invalid_decision/)
    const selected = await f.ui<DesignTaskState>('design_style_decision', { sessionId, decision: 'selected', styleRef: ref })
    assert.equal(selected.designType, designType)
    assert.equal(selected.styleDecision, 'selected')
    assert.equal(selected.styleRef?.id, styleId)
    const root = join(f.workspace, selected.localDesignPath)
    const context = () => JSON.parse(readFileSync(join(root, 'design-context.json'), 'utf8'))
    assert.equal(context().styleRef.id, styleId)
    assert.match(readFileSync(join(root, 'DESIGN_TASK.md'), 'utf8'), new RegExp('Visual style reference: `' + styleId + '`'))
    await eventually(() => f.notifications.some(item => item.method === DESIGN_STATE_CHANGED && item.params.sessionId === sessionId && (item.params.design as DesignTaskState).styleRef?.id === styleId), 'style selection notification')
    const reloaded = await f.ui<DesignTaskState>('design_state', { sessionId })
    assert.equal(reloaded.styleRef?.id, styleId)
    const skipped = await f.ui<DesignTaskState>('design_style_decision', { sessionId, decision: 'skipped' })
    assert.equal(skipped.designType, designType)
    assert.equal(skipped.styleDecision, 'skipped')
    assert.equal(skipped.styleRef, null)
    assert.equal(context().styleRef, null)
    assert.equal(context().styleDecision, 'skipped')
    assert.match(readFileSync(join(root, 'DESIGN_TASK.md'), 'utf8'), /Visual style reference: none\./)
  })
}

test('slide deck style decision is recorded and bound into the task file', async t => {
  const f = await startDesign(t)
  const client = f.client('slide-style-decision')
  await client.init()
  const sessionId = await client.newSession(design({ designType: 'slide_deck' }))
  const ref = fixtureStyleRef('deck-bento')
  const selected = await f.ui<DesignTaskState>('design_style_decision', { sessionId, decision: 'selected', styleRef: ref })
  assert.equal(selected.styleDecision, 'selected')
  assert.equal(selected.styleRef?.id, 'deck-bento')
  const task = readFileSync(join(f.workspace, selected.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(task, /Visual style reference: `deck-bento`/)
  assert.match(task, /call Skill with the exact name `ppt-designer`/)
  assert.match(task, /do not use Bash, find, grep, Glob, ToolSearch/)
  assert.match(task, /Never infer, search for, or construct `skill_root` yourself/)
  assert.match(task, /uploaded existing PPTX.*immutable source.*select the `edit-existing-deck` route.*deterministic OOXML patcher/s)
  assert.match(task, /current Canvas deck.*rebuilding a chapter.*stay on `create-deck`.*update only the affected Canvas artifacts/s)
  assert.match(task, /current Workflow step as the only progress source.*`complete_step` immediately.*Never batch.*`STORY\.md`.*`DESIGN\.md`.*`visual-plan\.json`/s)
  assert.match(task, /`edit-existing-deck` routes do not require.*style selection card.*never call `design_await_style_choice`.*inherit the source PPTX visual style/s)
  assert.match(task, /binding local visual constraint/)
  assert.match(task, /call `design_await_style_choice` and wait for it to return in the same turn/)
  assert.match(task, /browser_research` with separate focused queries.*live browser panel state.*background by default.*user opens it.*background again when closed.*agents cannot change it/s)
  assert.match(task, /Browser panel visibility is controlled exclusively by the user in the client.*Agents have no visibility parameter or panel-control tool/s)
  assert.match(task, /call `mcp__monkey_browser__browser_builtin_open` for each source.*Reading a source never expands the browser panel/s)
  assert.doesNotMatch(task, /browser_builtin_(?:set|get)_visibility|visible=(?:true|false)/)
  const context = JSON.parse(readFileSync(join(f.workspace, selected.localDesignPath, 'design-context.json'), 'utf8'))
  assert.equal(context.styleDecision, 'selected')
  assert.equal(context.styleRef.id, 'deck-bento')
})

test('design system changes are materialized and survive design state reloads', async t => {
  const f = await startDesign(t)
  const client = f.client('design-system-selection')
  await client.init()
  const sessionId = await client.newSession(design())
  const ref = fixtureDesignSystemRef('apple')
  const selected = await f.ui<DesignTaskState>('design_system_set', { sessionId, designSystemRef: ref })
  assert.equal(selected.designSystemRef?.id, ref.id)
  const root = join(f.workspace, selected.localDesignPath)
  const context = JSON.parse(readFileSync(join(root, 'design-context.json'), 'utf8'))
  assert.equal(context.designSystemRef.id, ref.id)
  assert.deepEqual(context.designSystemResources.files, ['DESIGN.md', 'tokens.css', 'components.html'])
  assert.match(readFileSync(join(root, 'DESIGN_TASK.md'), 'utf8'), /Design System reference: `apple`/)
  assert.equal((await f.ui<DesignTaskState>('design_state', { sessionId })).designSystemRef?.id, ref.id)
  assert.equal((await f.ui<DesignTaskState>('design_system_set', { sessionId })).designSystemRef, null)
})

test('sending a story outline request with a selected text whiteboard reaches the engine', async t => {
  const f = await startDesign(t)
  const client = f.client('selected-text-ui')
  await client.init()
  const sessionId = await client.newSession(design({ designType: 'video' }))
  const created = await f.ui<CanvasMediaResponse>('canvas_create_text', { sessionId, x: 10, y: 20 })
  const nodeId = created.nodeIds[0]!
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.update', nodeId, patch: { type: 'text', content: '一只三花猫种麦子，制作麦芽糖。' } } })
  await f.ui('canvas_select', { sessionId, nodeIds: [nodeId], focusedNodeId: nodeId })
  const attachments = await f.ui<unknown[]>('canvas_selected_sources', { sessionId })
  assert.deepEqual(attachments, [], '白板引用不应伪造媒体附件')
  await client.agent.request(M.sessionQueue.name, { sessionId, action: 'add', id: 'selected-text-story', text: '根据选中文本白板生成故事方案，不生成媒体。', attachments, canvasNodes: [{ id: nodeId, title: '文本容器', nodeType: 'text' }], sendIfIdle: true })
  await until(() => f.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId), 'selected text story request')
  const sent = f.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId)
  assert.match(String(sent?.message.params?.message), /根据选中文本白板生成故事方案/)
  assert.match(String(sent?.message.params?.message), new RegExp(`\\[画布节点\\] .*"id":"${nodeId}".*"nodeType":"text"`))
})

test('sending from a design session attaches the selected canvas image the interface got from the capability', async (t) => {
  const f = await startDesign(t)
  const client = f.client('selected-image-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#336699' } }).png().toBuffer()
  const imported = await f.ui<CanvasMediaResponse>('canvas_import_image', { sessionId, name: 'Selected hero.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`, x: 0, y: 0 })
  const nodeId = imported.nodeIds[0]!
  await f.ui('canvas_select', { sessionId, nodeIds: [nodeId], focusedNodeId: nodeId })
  const attachments = await f.ui<{ name: string; uri: string; canvasNodeId: string }[]>('canvas_selected_sources', { sessionId })
  assert.equal(attachments.length, 1)
  assert.equal(attachments[0]!.canvasNodeId, nodeId)
  assert.match(attachments[0]!.uri, /^file:\/\//)
  await client.agent.request(M.sessionQueue.name, { sessionId, action: 'add', id: 'selected-image-message', text: '调整这张图', attachments, canvasNodes: [{ id: nodeId, title: 'Selected hero.png', nodeType: 'image' }], sendIfIdle: true })
  await until(() => f.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId), 'selected image message')
  const sent = f.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId)
  assert.match(String(sent?.message.params?.message), /^调整这张图\n\[图片\] \.monkeyai\/uploads\/attachment-[A-Za-z0-9_-]+\/sha256-[0-9a-f]{64}-1-/)
  assert.match(String(sent?.message.params?.message), /"Selected\\u0020hero\.png"\n\[画布节点\] /)
  assert.match(String(sent?.message.params?.message), new RegExp(`"id":"${nodeId}".*"attachmentPath":"\\.monkeyai/uploads/attachment-`), 'the canvas node points at the attached copy')
})

test('design session initializes its local workspace and its canvas and media tools work end to end', async (t) => {
  const generatedPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII='
  let mediaAuthorization = ''
  const f = await startDesign(t, { fetch: backendMediaFetch(() => Buffer.from(generatedPng, 'base64'), () => { mediaAuthorization = 'gateway-secret' }) })
  const client = f.client('design-ui')
  await client.init()
  const id = await client.newSession(design({ designType: 'image', initialArtifactType: 'logo' }))
  const page = await client.agent.request('_monkeyai/session/messages', { sessionId: id }) as { session: { expertId?: string; capabilities?: { design?: { canvasId?: string; localDesignPath?: string } } } }
  assert.equal(page.session.expertId, BUILTIN_DESIGN_EXPERT_ID)
  const canvasId = page.session.capabilities?.design?.canvasId
  assert.equal(typeof canvasId, 'string')
  assert.notEqual(canvasId, id)
  assert.equal(page.session.capabilities?.design?.localDesignPath, `.monkeyai/design/${canvasId}`)
  const state = await f.ui<DesignTaskState>('design_state', { sessionId: id })
  assert.equal(state.designSessionId, id)
  assert.equal(state.canvasId, canvasId)
  assert.equal(state.provider.status, 'unavailable')
  const contextPath = join(f.workspace, '.monkeyai', 'design', canvasId!, 'design-context.json')
  assert.equal(existsSync(contextPath), true)
  const context = JSON.parse(readFileSync(contextPath, 'utf8'))
  assert.equal(context.designTypeSource, 'user')
  assert.equal(context.initialArtifactType, 'logo')
  assert.equal(context.designSessionId, id, 'the capability knew the session id before the engine created it')
  const taskInstructions = readFileSync(join(f.workspace, '.monkeyai', 'design', canvasId!, 'DESIGN_TASK.md'), 'utf8')
  assert.match(taskInstructions, /initial artifact `logo`/)
  assert.match(taskInstructions, /use the logo workflow: follow a user-specified style.*design_catalog_logo_batch.*four unused templates at random.*Logo secondary category.*do not use semantic search.*fall back automatically to six distinct brand-led directions/)
  assert.match(taskInstructions, /initial `logo` task.*before any media generation or vectorization.*load the `canvas-workflow` skill with Skill.*select its `logo` route with Workflow/s)
  assert.match(taskInstructions, /Do not bypass it merely because the user pasted a complete image prompt.*media_generate_user_prompt.*media service supplies the exact user message.*Only when the text describes an old-brand style reference.*never invent a new subtitle/s)
  assert.match(taskInstructions, /A provided reference image adds analysis within the logo workflow; without it, skip that step/)
  assert.match(taskInstructions, /none; this does not prevent the logo workflow from searching the catalog/)
  assert.equal(context.mediaModelId, null)
  assert.equal(context.canvasId, canvasId)
  assert.deepEqual(context.agentToolAllowlist, DESIGN_AGENT_TOOL_ALLOWLIST)
  assert.equal(existsSync(join(f.workspace, '.monkeyai', 'design', canvasId!, 'canvas.json')), true)
  const empty = await f.ui<{ document: { id: string; nodes: unknown[] } }>('canvas_get', { sessionId: id })
  assert.equal(empty.document.id, canvasId)
  assert.deepEqual(empty.document.nodes, [])
  const applied = await f.ui<{ document: { nodes: Array<{ id: string }> } }>('canvas_apply', {
    sessionId: id,
    operation: { type: 'node.create', node: { id: 'home', type: 'html', x: 0, y: 0, width: 1440, height: 900, zIndex: 0, entry: 'artifacts/home/index.html' } },
  })
  assert.equal(applied.document.nodes[0]?.id, 'home')
  const selectedResult = await f.ui<{ selection: { focusedNodeId?: string } }>('canvas_select', { sessionId: id, nodeIds: ['home'], focusedNodeId: 'home' })
  assert.equal(selectedResult.selection.focusedNodeId, 'home')
  await assert.rejects(f.ui('canvas_apply', { sessionId: id, operation: { type: 'node.resize', nodeId: 'home', width: 0, height: 100 } }), /invalid_canvas_node_width/)

  const creation = f.created(id)!
  assert.equal(creation.expert_id, BUILTIN_DESIGN_EXPERT_ID)
  assert.ok(creation.resource_config.rules.some(rule => rule.path === join(f.workspace, '.monkeyai', 'design', canvasId!, 'DESIGN_TASK.md')), 'the task file is a session rule')
  assert.deepEqual(creation.preload_tools, [
    ...DESIGN_CANVAS_TOOLS.map(name => `mcp__monkeyai-canvas__${name}`),
    ...MEDIA_MCP_TOOLS.map(name => `mcp__monkeyai-media__${name}`),
  ].sort())
  const canvasMcp = creation.resource_config.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')
  const mediaMcp = creation.resource_config.mcp_config.servers.find(server => server.name === 'monkeyai-media')
  assert.match(canvasMcp?.url ?? '', /^http:\/\/127\.0\.0\.1:\d+\/mcp\/canvas$/)
  assert.match(mediaMcp?.url ?? '', /^http:\/\/127\.0\.0\.1:\d+\/mcp\/media$/)
  assert.equal(canvasMcp?.headers?.['X-MonkeyAI-Session-ID'], id)
  assert.ok(!creation.resource_config.mcp_config.servers.some(server => server.name === 'monkeyai-design'), 'the interface server stays out of the engine')

  const selected = await f.agentTool<{ selection?: { focusedNodeId?: string } }>(id, 'monkeyai-canvas', 'canvas_get_selection', {})
  assert.equal(selected.result?.selection?.focusedNodeId, 'home')
  const created = await f.agentTool<{ node?: { id?: string }; artifact_path?: string }>(id, 'monkeyai-canvas', 'canvas_create_html', { title: 'MCP page', x: 100, y: 120 })
  const output = created.result!
  assert.equal(typeof output.node?.id, 'string')
  assert.equal(typeof output.artifact_path, 'string')
  writeFileSync(join(output.artifact_path!, 'logo.png'), Buffer.from(generatedPng, 'base64'))
  writeFileSync(join(output.artifact_path!, 'index.html'), '<h1>Hello canvas</h1><img src="logo.png">')
  const committed = await f.agentTool<{ document?: { nodes?: unknown[] } }>(id, 'monkeyai-canvas', 'canvas_commit_html', { node_id: output.node!.id })
  assert.ok(committed.result?.document?.nodes?.length)
  const captured = await f.agentTool<{ preview_path?: string }>(id, 'monkeyai-canvas', 'canvas_capture_preview', { node_id: output.node!.id })
  assert.equal(typeof captured.result?.preview_path, 'string', captured.text)
  assert.equal(f.renders.length, 1, 'the capability rendered through the render capability')
  assert.equal(f.renders[0]!.session_id, id)
  assert.match(f.renders[0]!.path, /artifacts\/.+\/index\.html$/)
  assert.match(f.renders[0]!.html, /Hello canvas/)
  const reviews = ['designer', 'critic', 'brand', 'accessibility', 'copy'].map(role => ({ role, score: 8.5, summary: `${role} passed`, findings: [] }))
  const jury = await f.agentTool<{ passed?: boolean; composite?: number; reviewPath?: string }>(id, 'monkeyai-canvas', 'design_jury_submit', { node_id: output.node!.id, round: 1, reviews })
  assert.equal(jury.result?.passed, true)
  assert.equal(jury.result?.composite, 8.5)
  assert.equal(existsSync(jury.result!.reviewPath!), true)
  await eventually(() => f.notifications.some(item => item.method === DESIGN_JURY_CHANGED && item.params.passed === true), 'jury notification')
  const blockedReviews = reviews.map(review => review.role === 'accessibility' ? { ...review, findings: [{ severity: 'must_fix', message: 'Contrast is insufficient', evidence: 'Primary text is below the required contrast ratio' }] } : review)
  const blockedJury = await f.agentTool<{ passed?: boolean; mustFixCount?: number }>(id, 'monkeyai-canvas', 'design_jury_submit', { node_id: output.node!.id, round: 2, reviews: blockedReviews })
  assert.equal(blockedJury.result?.passed, false)
  assert.equal(blockedJury.result?.mustFixCount, 1)

  const generated = await f.agentTool<{ source_path?: string; mime_type?: string; model?: string }>(id, 'monkeyai-media', 'media_generate_image', { prompt: 'A polished product hero', parameters: { quality: '1K', aspect_ratio: '16:9' } })
  assert.equal(mediaAuthorization, 'gateway-secret', 'the gateway key came from the runtime')
  assert.equal(generated.result?.model, 'image-model')
  assert.equal(generated.result?.mime_type, 'image/png')
  assert.equal(existsSync(join(f.workspace, generated.result!.source_path!)), true)
  const vectorSource = 'logo-source.png'
  const vectorPng = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ffffff' } }).composite([{ input: Buffer.from('<svg width="64" height="64"><circle cx="32" cy="32" r="20" fill="#111111"/></svg>') }]).png().toBuffer()
  writeFileSync(join(f.workspace, vectorSource), vectorPng)
  const vectorized = await f.agentTool<{ source_path?: string; mime_type?: string; path_count?: number; vectorizer?: string }>(id, 'monkeyai-media', 'media_vectorize_image', { source_path: vectorSource, mode: 'color', detail: 'simple' })
  assert.equal(vectorized.result?.mime_type, 'image/svg+xml')
  assert.equal(vectorized.result?.vectorizer, 'vtracer')
  assert.ok((vectorized.result?.path_count ?? 0) > 0)
  assert.match(readFileSync(join(f.workspace, vectorized.result!.source_path!), 'utf8'), /<path\b/)

  const posterBackground = await f.agentTool<{ node?: { id?: string; type?: string } }>(id, 'monkeyai-canvas', 'canvas_create_image', { source_path: generated.result!.source_path, title: 'Poster background', width: 1080, height: 1440 })
  assert.equal(posterBackground.result?.node?.type, 'image')
  const poster = await f.agentTool<{ node?: { id?: string; passThrough?: boolean }; artifact_path?: string }>(id, 'monkeyai-canvas', 'canvas_create_html', { title: 'Poster text', width: 1080, height: 1440, pass_through: true })
  assert.equal(poster.result?.node?.passThrough, true)
  writeFileSync(join(poster.result!.artifact_path!, 'index.html'), '<!doctype html><style>html,body{margin:0;background:transparent}.poster{position:relative;width:1080px;height:1440px}.poster h1{position:absolute;top:96px;left:80px;color:white}</style><div class="poster"><h1>真实海报文字</h1></div>')
  await f.agentTool(id, 'monkeyai-canvas', 'canvas_commit_html', { node_id: poster.result!.node!.id })
  const composite = await f.agentTool<{ output_path?: string; composite_node?: ImageCanvasNode; document?: { nodes?: ImageCanvasNode[] } }>(id, 'monkeyai-canvas', 'canvas_capture_preview', { node_id: poster.result!.node!.id, include_node_ids: [posterBackground.result!.node!.id], layout_mode: 'align' })
  assert.equal(f.renders.length, 2)
  assert.match(f.renders[1]!.path, /artifacts\/.+\/index\.html$/)
  assert.match(f.renders[1]!.html, /data-canvas-preview-layer.*<img src="data:image\/png;base64,/s, 'the image layer is inlined')
  assert.match(f.renders[1]!.html, /data-canvas-preview-primary.*真实海报文字/s, 'the HTML layer is composed on top')
  assert.equal(composite.result?.composite_node?.type, 'image')
  assert.equal(composite.result?.composite_node?.title, '合成海报')
  assert.equal(composite.result?.document?.nodes?.some(node => node.id === composite.result?.composite_node?.id), true)
  assert.equal(existsSync(composite.result!.output_path!), true)

  const imageNode = await f.agentTool<{ node?: { id?: string; type?: string } }>(id, 'monkeyai-canvas', 'canvas_create_image', { source_path: generated.result!.source_path, title: 'Generated hero' })
  const imageCaptured = await f.agentTool<{ preview_path?: string }>(id, 'monkeyai-canvas', 'canvas_capture_preview', { node_id: imageNode.result!.node!.id })
  assert.match(f.renders[2]!.path, /assets\/images\//)
  assert.match(f.renders[2]!.html, /<img src="data:image\/png;base64,/)
  assert.equal(typeof imageCaptured.result?.preview_path, 'string')

  const refreshedComposite = await f.agentTool<{ composite_node?: ImageCanvasNode; document?: { nodes?: ImageCanvasNode[] } }>(id, 'monkeyai-canvas', 'canvas_capture_preview', { node_id: poster.result!.node!.id, include_node_ids: [posterBackground.result!.node!.id], layout_mode: 'align' })
  assert.equal(refreshedComposite.result?.composite_node?.id, composite.result?.composite_node?.id)
  assert.equal(refreshedComposite.result?.document?.nodes?.filter(node => node.title === '合成海报').length, 1)
})

test('engine tool calls need the session header the runtime put in the session configuration', async t => {
  const f = await startDesign(t)
  const client = f.client('header-ui')
  await client.init()
  const id = await client.newSession(design())
  const entry = f.created(id)!.resource_config.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')!
  const post = (headers: Record<string, string>) => fetch(entry.url!, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
  assert.equal((await post({})).status, 401, 'no bearer, no access')
  assert.equal((await post({ Authorization: 'Bearer wrong' })).status, 401)
  assert.equal((await post({ Authorization: entry.headers!.Authorization!, Origin: 'https://evil.example' })).status, 403, 'browser pages cannot call it directly')
  assert.equal((await post({ Authorization: entry.headers!.Authorization! })).status, 200)
})

test('a restarted design provider keeps serving existing sessions: new credentials reach the engine, context is looked up, the page reconnects', async t => {
  const f = await startDesign(t)
  const client = f.client('restart-ui')
  await client.init()
  const id = await client.newSession(design())
  const before = f.currentConfig(id)!.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')!
  assert.equal((await f.agentTool(id, 'monkeyai-canvas', 'canvas_get_document', {})).isError, undefined)
  await f.ui('canvas_select', { sessionId: id, nodeIds: [] })

  await f.restartDesign()
  // runtime 把新凭据推给了引擎；旧凭据在新进程上不再认
  const canvasNow = () => f.currentConfig(id)?.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')
  await eventually(() => { const entry = canvasNow(); return Boolean(entry) && entry!.headers?.Authorization !== before.headers!.Authorization }, 'new bearer pushed to the engine')
  const after = canvasNow()!
  assert.equal(new URL(after.url!).pathname, new URL(before.url!).pathname, 'the loopback port can change, the route cannot')
  const stale = await fetch(after.url!, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...before.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
  assert.equal(stale.status, 401)
  // 新进程没见过这个会话：经 session/workspace 找回画布与模型，引擎工具照常
  const document = await f.agentTool<{ document: { id: string } }>(id, 'monkeyai-canvas', 'canvas_get_document', {})
  assert.equal(document.isError, undefined)
  assert.equal(typeof document.result?.document.id, 'string')
  // 界面换个客户端继续用
  const ui = await f.freshUi()
  const state = await ui<{ designSessionId: string }>('design_state', { sessionId: id })
  assert.equal(state.designSessionId, id)
  assert.equal((await ui<{ document: { id: string } }>('canvas_get', { sessionId: id })).document.id, document.result!.document.id)
})

test('engine tool calls without the session header are refused with a stable reason', async t => {
  const f = await startDesign(t)
  const client = f.client('no-header-ui')
  await client.init()
  const id = await client.newSession(design())
  const entry = f.currentConfig(id)!.mcp_config.servers.find(server => server.name === 'monkeyai-canvas')!
  const headers = { ...entry.headers! }
  delete headers['X-MonkeyAI-Session-ID']
  const mcp = new Client({ name: 'engine-without-session', version: '1' })
  await mcp.connect(new StreamableHTTPClientTransport(new URL(entry.url!), { requestInit: { headers } }))
  t.after(() => mcp.close())
  const tools = await mcp.listTools()
  const html = tools.tools.find(tool => tool.name === 'canvas_create_html')!
  assert.equal(Object.hasOwn(html.inputSchema.properties!, 'slide_index'), true, '通用发现保留完整工具定义，但不授予调用权限')
  assert.equal(Object.hasOwn(html.inputSchema.properties!, 'style_source'), true)
  // 没有会话头的调用连工具都进不去：以协议错误拒绝，原因是稳定的 design_session_required
  await assert.rejects(mcp.callTool({ name: 'canvas_get_document', arguments: {} }), (error: Error) => /design_session_required/.test(error.message))
})

test('after an engine restart the previous bearer is still accepted briefly, so page calls in flight do not fail', async t => {
  const f = await startDesign(t)
  const oldAuthorization = f.design.manifest()!.provides.mcp!.find(server => server.name === 'monkeyai-design')!.headers!.Authorization!
  const url = f.design.manifest()!.provides.mcp!.find(server => server.name === 'monkeyai-design')!.url
  f.design.reset()
  const newAuthorization = f.design.manifest()!.provides.mcp!.find(server => server.name === 'monkeyai-design')!.headers!.Authorization!
  assert.notEqual(newAuthorization, oldAuthorization)
  const post = (authorization: string) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', Authorization: authorization }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'page', version: '1' } } }) })
  assert.equal((await post(oldAuthorization)).status, 200, 'the old bearer works until the new manifest reaches the runtime')
  assert.equal((await post(newAuthorization)).status, 200)
  assert.equal((await post('Bearer ' + 'x'.repeat(43))).status, 401)
  assert.equal((await post('Bearer ' + 'ÿ'.repeat(43))).status, 401, 'a token of the same length in characters but not in bytes is refused, not a crash')
})

test('canvas crop persists a new PNG node and preserves the original without a media model', async (t) => {
  const f = await startDesign(t)
  const client = f.client('crop-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const initial = await f.ui<{ document: { id: string } }>('canvas_get', { sessionId })
  const directory = join(f.workspace, '.monkeyai/design', initial.document.id)
  const source = 'assets/images/crop-source.png'
  const data = await sharp({ create: { width: 100, height: 200, channels: 4, background: '#ff0000' } }).png().toBuffer()
  writeFileSync(join(directory, source), data)
  const original: ImageCanvasNode = { id: 'original', type: 'image', source, x: 10, y: 20, width: 200, height: 400, zIndex: 0 }
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.create', node: original } })
  const result = await f.ui<CanvasMediaResponse>('canvas_media', { sessionId, nodeId: original.id, action: 'crop', mask: [{ x: 0.2, y: 0.25 }, { x: 0.8, y: 0.5 }, { x: 0.2, y: 0.75 }] })
  assert.equal(result.document.nodes.length, 2)
  assert.deepEqual(result.document.nodes.find(node => node.id === original.id), original)
  const cropped = result.document.nodes.find(node => node.id === result.nodeIds[0]) as ImageCanvasNode
  assert.deepEqual([cropped.width, cropped.height], [120, 200])
  assert.notEqual(cropped.source, source)
  assert.equal(cropped.title, '图片 · 裁切')
  assert.equal(cropped.mask, undefined)
  assert.equal(cropped.crop, undefined)
  const metadata = await sharp(readFileSync(join(directory, cropped.source))).metadata()
  assert.deepEqual([metadata.width, metadata.height], [60, 100])
  const resultTitle = '京都の写真 · قص بالقلم'
  const cutout = await f.ui<CanvasMediaResponse>('canvas_media', {
    sessionId, nodeId: original.id, action: 'pen_cutout', resultTitle,
    path: [{ x: 0.2, y: 0.25 }, { x: 0.8, y: 0.5 }, { x: 0.2, y: 0.75 }].map(point => ({ point })),
  })
  const reopened = await f.ui<CanvasMediaResponse>('canvas_get', { sessionId })
  const saved = reopened.document.nodes.find(node => node.id === cutout.nodeIds[0]) as ImageCanvasNode
  assert.equal(saved.title, resultTitle)
  assert.deepEqual(reopened.document.nodes.find(node => node.id === original.id), original)
  const pixels = await sharp(readFileSync(join(directory, saved.source))).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.equal(pixels.data[(pixels.info.width - 1) * 4 + 3], 0)
  assert.deepEqual(readFileSync(join(directory, source)), data)
})

test('canvas erase reconstructs the brushed region with the media model', async (t) => {
  const repaired = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#0000ffff' } }).png().toBuffer()
  const f = await startDesign(t, { fetch: backendMediaFetch(() => repaired) })
  const client = f.client('erase-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const source = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#ff0000ff' } }).png().toBuffer()
  const imported = await f.ui<CanvasMediaResponse>('canvas_import_image', { sessionId, name: 'erase-source.png', dataUrl: `data:image/png;base64,${source.toString('base64')}`, x: 10, y: 20 })
  const original = imported.document.nodes[0] as ImageCanvasNode
  const copy: ImageCanvasNode = { ...original, id: 'erase-copy', x: original.x + original.width + 40, zIndex: original.zIndex + 1 }
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.create', node: copy } })
  const result = await f.ui<CanvasMediaResponse>('canvas_media', { sessionId, nodeId: original.id, replaceNodeId: copy.id, resultTitle: '京都 · إزالة العناصر', action: 'erase', points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], radius: 0.1 })
  const erased = result.document.nodes[1] as ImageCanvasNode
  assert.equal(result.document.nodes.length, 2, '擦除结果应替换预建副本而不是创建第三个节点')
  assert.equal((result.document.nodes[0] as ImageCanvasNode | undefined)?.source, original.source)
  assert.equal(erased.id, copy.id)
  assert.equal(erased.title, '京都 · إزالة العناصر')
  assert.notEqual(erased.source, original.source)
  assert.deepEqual([erased.x, erased.y, erased.width, erased.height], [copy.x, copy.y, copy.width, copy.height])
  const directory = join(f.workspace, '.monkeyai/design', result.document.id)
  const { data, info } = await sharp(readFileSync(join(directory, erased.source))).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([...data.subarray(0, 4)], [255, 0, 0, 255])
  const center = (50 * info.width + 50) * 4
  assert.ok(data[center + 2]! > 200)
  assert.equal(data[center + 3], 255)
})

test('one-click split runs in a run-once agent session and preserves its copy when the agent produces no layers', async (t) => {
  const f = await startDesign(t, { supportsVision: true })
  const client = f.client('split-ui')
  await client.init()
  const sessionId = await client.newSession({ ...design(), thinking: { enabled: true, effort: 'high' } })
  const initial = await f.ui<{ document: { id: string } }>('canvas_get', { sessionId })
  const directory = join(f.workspace, '.monkeyai/design', initial.document.id)
  const source = 'assets/images/split-source.png'
  writeFileSync(join(directory, source), await sharp({ create: { width: 20, height: 20, channels: 4, background: '#ff0000' } }).png().toBuffer())
  const original: ImageCanvasNode = { id: 'original', type: 'image', source, x: 0, y: 0, width: 200, height: 200, zIndex: 0 }
  const copy: ImageCanvasNode = { ...original, id: 'split-copy', x: 240, zIndex: 1 }
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.batch', operations: [original, copy].map(node => ({ type: 'node.create', node })) } })
  const stages: (string | undefined)[] = []
  await assert.rejects(f.ui('canvas_media', { sessionId, nodeId: copy.id, action: 'extract_layers', replaceNodeId: copy.id, prompt: '分成 3 层：背景、人物、文字' }, value => stages.push(value.message)), /media_layer_extraction_failed/)
  assert.deepEqual(stages, ['identifying'])
  const isolatedCreate = [...f.engineLog()].reverse().find(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.cwd === f.workspace && entry.message.params?.permission_mode === 'bypassPermissions')
  const isolatedModelConfig = isolatedCreate?.message.params?.model_config as { thinking?: { enabled: boolean; effort?: string } } | undefined
  assert.deepEqual(isolatedModelConfig?.thinking, { enabled: true, effort: 'high' }, 'the layer agent inherits the parent session thinking level')
  const isolatedConfig = isolatedCreate?.message.params?.resource_config as { builtin_tools?: { whitelist?: string[] }; rules?: unknown[]; mcp_config?: { servers?: Array<{ name?: string; tool_filter?: { whitelist?: string[] } }> } } | undefined
  assert.deepEqual(isolatedConfig?.builtin_tools?.whitelist, ['Read'])
  assert.deepEqual(isolatedConfig?.rules, [], 'the layer agent gets no task rules or account resources')
  assert.deepEqual(isolatedCreate?.message.params?.preload_tools, [
    'mcp__monkeyai-canvas__canvas_create_layer_group',
    'mcp__monkeyai-media__media_extract_layers',
  ])
  assert.deepEqual(isolatedConfig?.mcp_config?.servers?.map(server => [server.name, server.tool_filter?.whitelist]).sort(), [
    ['monkeyai-canvas', ['canvas_create_layer_group']],
    ['monkeyai-media', ['media_extract_layers']],
  ])
  const isolatedPrompt = f.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id !== sessionId)
  assert.match(String(isolatedPrompt?.message.params?.message), /已经预加载，可以直接调用/)
  assert.doesNotMatch(String(isolatedPrompt?.message.params?.message), /ToolSearch/)
  assert.match(String(isolatedPrompt?.message.params?.message), /不得省略 layers/)
  assert.match(String(isolatedPrompt?.message.params?.message), /分成 3 层：背景、人物、文字/)
  assert.notEqual(isolatedPrompt?.message.params?.session_id, sessionId)
  await until(() => f.engineLog().some(entry => entry.direction === 'in' && ['session/delete', 'session/destroy'].includes(entry.message.method ?? '') && entry.message.params?.session_id === isolatedPrompt?.message.params?.session_id), 'run-once session removed')
  await assert.rejects(f.ui('canvas_media', { sessionId, nodeId: copy.id, action: 'remove_background', replaceNodeId: copy.id }), /media_model_not_configured/)
  await assert.rejects(f.ui('canvas_media', { sessionId, nodeId: copy.id, action: 'remove_background', replaceNodeId: original.id }), /invalid_canvas_layer_target/)
  const result = await f.ui<{ document: { nodes: ImageCanvasNode[] } }>('canvas_get', { sessionId })
  assert.deepEqual(result.document.nodes, [original, copy])
})

test('a run-once agent writes the layer group back to the canvas it serves', async (t) => {
  const f = await startDesign(t, { supportsVision: true, env: { FAKE_ENGINE_ECHO_DELAY_MS: '1500' } })
  const client = f.client('split-write-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const initial = await f.ui<{ document: { id: string } }>('canvas_get', { sessionId })
  const directory = join(f.workspace, '.monkeyai/design', initial.document.id)
  writeFileSync(join(directory, 'assets/images/source.png'), await sharp({ create: { width: 20, height: 20, channels: 4, background: '#ff0000' } }).png().toBuffer())
  const layer = 'layer.png'
  writeFileSync(join(f.workspace, layer), await sharp({ create: { width: 20, height: 20, channels: 4, background: '#00ff00' } }).png().toBuffer())
  const node: ImageCanvasNode = { id: 'split-target', type: 'image', source: 'assets/images/source.png', x: 0, y: 0, width: 200, height: 200, zIndex: 0 }
  await f.ui('canvas_apply', { sessionId, operation: { type: 'node.create', node } })
  // 引擎这边：分层会话一开始跑，就像 Agent 那样调 canvas_create_layer_group（带的是一次性会话自己的会话头）
  const split = f.ui<CanvasMediaResponse>('canvas_media', { sessionId, nodeId: node.id, action: 'extract_layers', replaceNodeId: node.id })
  let runOnce = ''
  await until(() => {
    runOnce = String(f.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id !== sessionId)?.message.params?.session_id ?? '')
    return Boolean(runOnce)
  }, 'layer agent turn')
  const written = await f.agentTool(runOnce, 'monkeyai-canvas', 'canvas_create_layer_group', { layers: [{ source_path: layer, title: '绿色' }], anchor_node_id: node.id, replace_anchor: true, x: 0, y: 0, width: 200, height: 200 })
  assert.equal(written.isError, undefined, written.text)
  const result = await split
  assert.ok(result.nodeIds.length >= 1)
  assert.equal(result.document.nodes.length, 1, '隔离分层应替换预建副本，不再创建额外结果')
  assert.ok(result.document.nodes.some(item => item.id === node.id && item.type === 'image' && item.layerGroupId === node.id), '预建副本应成为图层组')
  assert.ok(f.notifications.some(item => item.method === DESIGN_CANVAS_CHANGED && item.params.sessionId === sessionId), 'the interface hears about it under the design session, not the run-once one')
})

test('background removal keys the subject in-process and writes the transparent result back in place', async (t) => {
  const prompts: string[] = []
  const f = await startDesign(t, { fetch: backendMediaFetch(async body => {
    prompts.push(String(body.prompt))
    const key = String(body.prompt).match(/#[0-9A-F]{6}/i)?.[0] ?? '#00FF00'
    const value = Number.parseInt(key.slice(1), 16)
    const pixels = Buffer.alloc(20 * 20 * 3)
    for (let pixel = 0; pixel < 20 * 20; pixel++) pixels.set([(value >> 16) & 255, (value >> 8) & 255, value & 255], pixel * 3)
    for (let y = 4; y < 16; y++) for (let x = 4; x < 16; x++) pixels.set([220, 40, 30], (y * 20 + x) * 3)
    return sharp(pixels, { raw: { width: 20, height: 20, channels: 3 } }).png().toBuffer()
  }) })
  const client = f.client('background-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const source = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#708090' } }).png().toBuffer()
  const imported = await f.ui<CanvasMediaResponse>('canvas_import_image', { sessionId, name: 'source.png', dataUrl: `data:image/png;base64,${source.toString('base64')}`, x: 0, y: 0 })
  const nodeId = imported.nodeIds[0]!
  const stages: string[] = []
  const result = await f.ui<CanvasMediaResponse>('canvas_media', { sessionId, nodeId, action: 'remove_background', prompt: '只要左侧耳机' }, progress => { if (progress.message) stages.push(progress.message) })
  assert.equal(prompts.length, 1)
  assert.match(prompts[0]!, /只要左侧耳机/)
  assert.match(prompts[0]!, /#[0-9A-F]{6}/)
  assert.equal(f.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.permission_mode === 'bypassPermissions'), false, '消除背景不再开一次性 Agent')
  assert.deepEqual(result.nodeIds, [nodeId], '透明结果原位替换目标容器')
  assert.equal(result.document.nodes.length, 1)
  assert.deepEqual(stages, ['generating', 'compositing'])
  const written = result.document.nodes[0] as ImageCanvasNode
  const alpha = await sharp(readFileSync(join(f.workspace, '.monkeyai/design', result.document.id, written.source))).ensureAlpha().extractChannel('alpha').raw().toBuffer()
  assert.equal(alpha[0], 0)
  assert.equal(alpha[10 * 20 + 10], 255)
  assert.ok(f.notifications.some(item => item.method === DESIGN_CANVAS_CHANGED && item.params.sessionId === sessionId))
})

for (const retainSource of [false, true]) {
  test(`background removal writes ${retainSource ? 'retained source' : 'imperfect alpha'} back without a quality error`, async t => {
    let calls = 0
    const width = 40, height = 40
    const pixels = Buffer.alloc(width * height * 4)
    if (retainSource) {
      for (let pixel = 0; pixel < width * height; pixel++) pixels.set([20, 40, 80, 255], pixel * 4)
    } else {
      for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) pixels.set([60, 80, 100, 255], (y * width + x) * 4)
      for (const y of [34, 36, 38]) for (let x = 0; x < width; x++) pixels.set([60, 80, 100, 255], (y * width + x) * 4)
    }
    const f = await startDesign(t, { fetch: backendMediaFetch(() => { calls++; return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer() }) })
    const client = f.client('best-effort-background-ui')
    await client.init()
    const sessionId = await client.newSession(design())
    const source = await sharp({ create: { width, height, channels: 3, background: '#708090' } }).png().toBuffer()
    const imported = await f.ui<CanvasMediaResponse>('canvas_import_image', { sessionId, name: 'source.png', dataUrl: `data:image/png;base64,${source.toString('base64')}`, x: 13, y: 27 })
    const nodeId = imported.nodeIds[0]!
    const titles = retainSource ? { resultTitle: '京都 · Ohne Hintergrund', bestEffortTitle: '京都 (Freistellung prüfen)' } : {}
    const result = await f.ui<CanvasMediaResponse>('canvas_media', { sessionId, nodeId, action: 'remove_background', ...titles })
    assert.equal(calls, 2)
    assert.deepEqual(result.nodeIds, [nodeId])
    assert.equal(result.document.nodes.length, 1)
    const written = result.document.nodes[0] as ImageCanvasNode
    if (retainSource) assert.equal(written.title, titles.bestEffortTitle)
    else assert.match(written.title ?? '', /消除背景（尽力处理）/)
    assert.deepEqual([written.x, written.y, written.width, written.height], [13, 27, width, height])
    const rgba = await sharp(readFileSync(join(f.workspace, '.monkeyai/design', result.document.id, written.source))).ensureAlpha().raw().toBuffer()
    assert.deepEqual(rgba, retainSource ? await sharp(source).ensureAlpha().raw().toBuffer() : pixels)
    assert.ok(f.notifications.some(item => item.method === DESIGN_CANVAS_CHANGED && item.params.sessionId === sessionId))
  })
}

test('dropped images persist at their drop coordinates and reject fake image bytes', async (t) => {
  const f = await startDesign(t)
  const client = f.client('drop-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const bytes = await sharp({ create: { width: 120, height: 80, channels: 4, background: '#ff0000' } }).png().toBuffer()
  const result = await f.ui<CanvasMediaResponse>('canvas_import_image', { sessionId, name: 'dragged.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, x: -123, y: 456 })
  const node = result.document.nodes[0] as ImageCanvasNode
  assert.deepEqual([node.x, node.y, node.width, node.height], [-123, 456, 120, 80])
  assert.ok(existsSync(join(f.workspace, '.monkeyai/design', result.document.id, node.source)))
  // 调用方给了显示尺寸就用它（截帧沿用视频容器当时的宽高），否则按图片自身像素。
  const sized = await f.ui<CanvasMediaResponse>('canvas_import_image', { sessionId, name: 'frame.jpg', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, x: 0, y: 0, width: 640, height: 360 })
  const sizedNode = sized.document.nodes.find(item => item.id === sized.nodeIds[0]) as ImageCanvasNode
  assert.deepEqual([sizedNode.width, sizedNode.height], [640, 360])
  await assert.rejects(f.ui('canvas_import_image', { sessionId, name: 'frame.jpg', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, x: 0, y: 0, width: 0, height: 360 }), /invalid_canvas_image_import/)
  await assert.rejects(f.ui('canvas_import_image', { sessionId, name: 'frame.jpg', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, x: 0, y: 0, width: 640 }), /invalid_canvas_image_import/)
  await assert.rejects(f.ui('canvas_import_image', { sessionId, name: 'fake.png', dataUrl: 'data:image/png;base64,aGVsbG8=', x: 0, y: 0 }), /invalid_canvas_image_import/)
  const after = await f.ui<{ document: { nodes: unknown[] } }>('canvas_get', { sessionId })
  assert.equal(after.document.nodes.length, 2)
})

test('dropped audio persists as an audio canvas node', async (t) => {
  const f = await startDesign(t)
  const client = f.client('audio-drop-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt ')])
  const result = await f.ui<CanvasMediaResponse>('canvas_import_audio', { sessionId, name: 'voice.wav', dataUrl: `data:audio/wav;base64,${wav.toString('base64')}`, x: 30, y: 60, durationMs: 4200 })
  const node = result.document.nodes[0]
  assert.equal(node?.type, 'audio')
  assert.deepEqual(node && [node.x, node.y, node.width, node.height], [30, 60, 480, 112])
  assert.equal(node?.type === 'audio' ? node.durationMs : undefined, 4200)
  assert.ok(node?.type === 'audio' && existsSync(join(f.workspace, '.monkeyai/design', result.document.id, node.source)))
})

test('users can create a transparent image container without uploading a file', async (t) => {
  const f = await startDesign(t)
  const client = f.client('image-container-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const result = await f.ui<CanvasMediaResponse>('canvas_create_image', { sessionId, x: -80, y: 240, width: 480, height: 360 })
  const node = result.document.nodes.find(item => item.id === result.nodeIds[0])
  assert.equal(node?.type, 'image')
  assert.deepEqual(node && [node.x, node.y, node.width, node.height], [-80, 240, 480, 360])
  assert.equal(node?.title, '图片容器')
  const source = node?.type === 'image' ? join(f.workspace, '.monkeyai/design', result.document.id, node.source) : ''
  const { data, info } = await sharp(source).raw().toBuffer({ resolveWithObject: true })
  assert.equal(info.channels, 4)
  assert.equal(data.every((value, index) => index % 4 !== 3 || value === 0), true)

  const replacementPath = 'replacement.png'
  await sharp({ create: { width: 320, height: 180, channels: 4, background: '#336699ff' } }).png().toFile(join(f.workspace, replacementPath))
  const replaced = await f.agentTool<{ node?: ImageCanvasNode; document?: { nodes: ImageCanvasNode[] } }>(sessionId, 'monkeyai-canvas', 'canvas_create_image', { source_path: replacementPath, anchor_node_id: node!.id, title: '猫咪' })
  assert.equal(replaced.result?.node?.id, node?.id)
  assert.deepEqual(replaced.result?.node && [replaced.result.node.x, replaced.result.node.y, replaced.result.node.width, replaced.result.node.height], [-80, 240, 480, 270])
  assert.equal(replaced.result?.document?.nodes.length, 1)

  const free = await f.agentTool<{ node?: ImageCanvasNode }>(sessionId, 'monkeyai-canvas', 'canvas_create_image', { source_path: replacementPath, title: '自由图片' })
  assert.deepEqual(free.result?.node && [free.result.node.width, free.result.node.height], [320, 180])
})

test('users can create an editable HTML container at a canvas position', async (t) => {
  const f = await startDesign(t)
  const client = f.client('html-container-ui')
  await client.init()
  const sessionId = await client.newSession(design())
  const result = await f.ui<CanvasMediaResponse>('canvas_create_html', { sessionId, x: -80, y: 240, width: 720, height: 450 })
  const node = result.document.nodes.find(item => item.id === result.nodeIds[0])
  assert.equal(node?.type, 'html')
  assert.deepEqual(node && [node.x, node.y, node.width, node.height], [-80, 240, 720, 450])
  assert.equal(node?.title, 'HTML 容器')
  assert.equal(node?.type === 'html' ? node.empty : undefined, true)
  assert.equal(node?.type === 'html' ? node.draft : undefined, false)
  const entry = node?.type === 'html' ? join(f.workspace, '.monkeyai/design', result.document.id, node.entry) : ''
  const content = readFileSync(entry, 'utf8')
  assert.match(content, /monkeyai-empty-container/)
  assert.match(content, /background:transparent/)

  await f.ui('canvas_select', { sessionId, nodeIds: [node!.id], focusedNodeId: node!.id })
  const waitingForStyle = f.agentTool<{ nodes?: Array<HtmlCanvasNode & { artifact_path?: string }> }>(sessionId, 'monkeyai-canvas', 'canvas_get_selection', {})
  await f.ui('design_style_decision', { sessionId, decision: 'skipped' })
  const selected = await waitingForStyle
  assert.equal(selected.result?.nodes?.[0]?.id, node?.id)
  assert.equal(selected.result?.nodes?.[0]?.artifact_path, join(f.workspace, '.monkeyai/design', result.document.id, 'artifacts', node!.id))
  writeFileSync(join(selected.result!.nodes![0]!.artifact_path!, 'index.html'), '<!doctype html><h1>原位生成的网页原型</h1>')
  const committed = await f.agentTool<{ document?: { nodes: HtmlCanvasNode[] } }>(sessionId, 'monkeyai-canvas', 'canvas_commit_html', { node_id: node!.id })
  assert.equal(committed.result?.document?.nodes.length, 1)
  assert.equal(committed.result?.document?.nodes[0]?.id, node?.id)
  assert.equal(committed.result?.document?.nodes[0]?.empty, undefined)
})

test('logo session media tool reads the active user message verbatim', async t => {
  const generatedPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII='
  let sentPrompt = ''
  const f = await startDesign(t, { fetch: backendMediaFetch(() => Buffer.from(generatedPng, 'base64'), body => { sentPrompt = String(body.prompt) }) })
  const client = f.client('verbatim-logo-ui')
  await client.init()
  const id = await client.newSession(design({ initialArtifactType: 'logo' }))
  const noActiveUser = await f.agentTool(id, 'monkeyai-media', 'media_generate_user_prompt', {})
  assert.equal(noActiveUser.isError, true)
  const prompt = 'hang\n极简猴子头像 Logo，纯黑背景。白色圆环大眼，黑色圆瞳。'
  const pending = client.prompt(id, prompt)
  await until(() => f.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === id), 'user prompt to reach engine')
  const response = await f.agentTool(id, 'monkeyai-media', 'media_generate_user_prompt', {})
  assert.equal(response.isError, undefined, response.text)
  assert.equal(sentPrompt, prompt)
  await client.cancel(id)
  await pending
})

test('ordinary sessions do not initialize a design workspace', async (t) => {
  const f = await startDesign(t)
  const client = f.client('standard-ui')
  await client.init()
  const id = await client.newSession()
  assert.equal(existsSync(join(f.workspace, '.monkeyai', 'design')), false)
  await assert.rejects(f.ui('canvas_get', { sessionId: id }), /not_a_design_session/)
  const creation = [...f.engineLog()].reverse().find(entry => entry.direction === 'in' && entry.message.method === 'session/create')
  const servers = (creation?.message.params?.resource_config as { mcp_config: { servers: { name: string }[] } }).mcp_config.servers
  assert.ok(!servers.some(server => server.name === 'monkeyai-canvas'), 'design tools only join sessions that name the capability')
})

test('a legacy design session from before the split keeps its canvas and style decision', async t => {
  const f = await startDesign(t)
  const client = f.client('legacy-ui')
  await client.init()
  const id = await client.newSession(design())
  await f.ui('canvas_apply', { sessionId: id, operation: { type: 'node.create', node: { id: 'kept', type: 'html', x: 0, y: 0, width: 100, height: 100, zIndex: 0, entry: 'artifacts/kept/index.html' } } })
  const state = await f.ui<DesignTaskState>('design_state', { sessionId: id })
  await f.close()
  // 把会话记录改回拆分之前的格式：meta.design 是整份设计状态，没有 capabilities
  const metaPath = join(f.profileDir, 'runtime', 'sessions', id, 'meta.json')
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
  delete meta.capabilities
  meta.design = { ...state, styleDecision: 'skipped' }
  writeFileSync(metaPath, JSON.stringify(meta))
  const reopened = await startDesign(t, { root: f.root })
  const canvas = await reopened.ui<{ document: { nodes: { id: string }[] } }>('canvas_get', { sessionId: id })
  assert.deepEqual(canvas.document.nodes.map(node => node.id), ['kept'])
  const legacy = await reopened.ui<DesignTaskState>('design_state', { sessionId: id })
  assert.equal(legacy.styleDecision, 'skipped')
  assert.equal(legacy.canvasId, state.canvasId)
  const viewer = reopened.client('legacy-viewer')
  await viewer.init()
  await viewer.load(id)
  const restored = [...reopened.engineLog()].reverse().find(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.resume === id)
  assert.ok((restored?.message.params?.resource_config as { mcp_config: { servers: { name: string }[] } }).mcp_config.servers.some(server => server.name === 'monkeyai-canvas'), 'the restored session gets the design tools back')
})
