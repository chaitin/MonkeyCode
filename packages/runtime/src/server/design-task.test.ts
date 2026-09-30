import { test } from 'node:test'
import sharp from 'sharp'
import type { CanvasMediaResponse, ImageCanvasNode } from '@monkeyai/protocol'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request as httpRequest } from 'node:http'
import { DESIGN_AGENT_TOOL_ALLOWLIST, DESIGN_CANVAS_TOOLS } from '@monkeyai/protocol'
import { BUILTIN_DESIGN_EXPERT_ID } from '../builtin/design-expert-resource.ts'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { designSelection } from './design-task.ts'
import { startRuntime, until } from '../test-helpers/runtime-harness.ts'
import { MEDIA_MCP_TOOLS } from '../media/media-mcp.ts'

const postJson = (url: string, body: unknown): Promise<{ status: number; value: any }> => new Promise((resolve, reject) => {
  const request = httpRequest(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } }, response => {
    const chunks: Buffer[] = []
    response.on('data', chunk => chunks.push(chunk))
    response.on('end', () => resolve({ status: response.statusCode ?? 0, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
  })
  request.on('error', reject)
  request.end(JSON.stringify(body))
})

function backendMediaFetch(render: (body: Record<string, any>) => Buffer | Promise<Buffer>, onRequest?: (body: Record<string, any>) => void): typeof globalThis.fetch {
  const outputs = new Map<string, Buffer>()
  let sequence = 0
  return async (input, init) => {
    const url = new URL(String(input))
    assert.equal(new Headers(init?.headers).get('x-api-key'), 'gateway-secret')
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
    return output ? new Response(output, { headers: { 'content-type': 'image/png' } }) : new Response(null, { status: 404 })
  }
}

const selection = {
  designType: 'prototype',
  designTypeSource: 'user',
  templateRef: null,
  designSystemRef: null,
  mediaModelId: null,
} as const

test('extracted layers have tight transparent bounds and independent persisted geometry', async (t) => {
  const pixels = Buffer.alloc(12 * 12 * 3)
  for (let i = 0; i < 144; i++) pixels.set([0, 255, 0], i * 3)
  for (let y = 3; y < 9; y++) for (let x = 4; x < 8; x++) pixels.set([220, 40, 30], (y * 12 + x) * 3)
  const png = await sharp(pixels, { raw: { width: 12, height: 12, channels: 3 } }).png().toBuffer()
  const f = await startRuntime(t, { mediaFetch: backendMediaFetch(async body => {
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
  const sessionId = await client.newSession({ design: { ...selection, designType: 'image' } })
  const imported = await client.agent.request<CanvasMediaResponse>(M.designCanvasImportImage.name, { sessionId, name: 'source.png', dataUrl: `data:image/png;base64,${png.toString('base64')}`, x: 100, y: 200 })
  const nodeId = imported.nodeIds[0]!
  await client.agent.request(M.designCanvasApply.name, { sessionId, operation: { type: 'node.resize', nodeId, width: 240, height: 120 } })
  const result = await client.agent.request<CanvasMediaResponse>(M.designCanvasMedia.name, { sessionId, nodeId, replaceNodeId: nodeId, action: 'extract_layers', layers: [
    { name: '背景', description: '背景', kind: 'background' },
    { name: '主体', description: '红色主体', kind: 'object' },
  ] })
  const [background, foreground] = result.document.nodes as ImageCanvasNode[]
  assert.equal(background!.id, nodeId, '首个图层复用被替换节点 ID')
  assert.deepEqual(result.nodeIds, [background!.id, foreground!.id])
  assert.deepEqual([background!.x, background!.y, background!.width, background!.height], [100, 200, 240, 120])
  assert.deepEqual([foreground!.x, foreground!.y, foreground!.width, foreground!.height], [180, 230, 80, 60])
  assert.deepEqual(foreground!.crop, { x: 4 / 12, y: 3 / 12, width: 4 / 12, height: 6 / 12 })
  const layerFile = join(f.workspace, '.monkeyai/design', result.document.id, foreground!.source)
  const alpha = await sharp(layerFile).ensureAlpha().extractChannel('alpha').raw().toBuffer()
  assert.equal(alpha[0], 0)
  assert.equal(alpha[5 * 12 + 5], 255)
  await client.agent.request(M.designCanvasApply.name, { sessionId, operation: { type: 'node.move', nodeId: foreground!.id, x: 500, y: 600 } })
  const moved = await client.agent.request<{ document: { nodes: ImageCanvasNode[] } }>(M.designCanvasGet.name, { sessionId })
  assert.deepEqual(moved.document.nodes[0], background)
  assert.deepEqual([moved.document.nodes[1]!.x, moved.document.nodes[1]!.y], [500, 600])
  await client.agent.request(M.designCanvasApply.name, { sessionId, operation: { type: 'node.delete', nodeId: foreground!.id } })
  const deleted = await client.agent.request<{ document: { nodes: ImageCanvasNode[] } }>(M.designCanvasGet.name, { sessionId })
  assert.deepEqual(deleted.document.nodes, [background])
})

test('design selection must be explicit, user-owned, and supported', () => {
  assert.deepEqual(designSelection(selection), selection)
  assert.equal(designSelection({ ...selection, designType: 'image' })?.designType, 'image')
  assert.deepEqual(designSelection({ ...selection, designType: 'slide_deck' }), { ...selection, designType: 'slide_deck' })
  assert.equal(designSelection(undefined), undefined)
  assert.throws(() => designSelection({ ...selection, designTypeSource: 'agent' }))
  assert.throws(() => designSelection({ ...selection, designType: 'mobile' }))
  assert.throws(() => designSelection({ designType: 'prototype', designTypeSource: 'user' }))
  const styleRef = { kind: 'style', id: 'prototype-minimal', version: 'catalog-v1', digest: 'sha256:' + 'a'.repeat(64) }
  assert.deepEqual(designSelection({ ...selection, styleRef })?.styleRef, styleRef)
  assert.throws(() => designSelection({ ...selection, styleRef: { ...styleRef, kind: 'template' } }))
})

test('prototype style decision is recorded in the session before generation', async t => {
  const f = await startRuntime(t)
  const client = f.client('style-decision-ui')
  await client.init()
  const sessionId = await client.newSession({ design: selection })
  const ref = { kind: 'style', id: 'prototype-minimal', version: 'catalog-v1', digest: 'sha256:' + 'a'.repeat(64) }
  await assert.rejects(client.agent.request(M.sessionDesignStyleDecision.name, { sessionId, decision: 'selected' }), /style_ref_required|Invalid params/)
  const selected = await client.agent.request<{ design: { styleDecision: string; styleRef: { id: string } } }>(M.sessionDesignStyleDecision.name, { sessionId, decision: 'selected', styleRef: ref })
  assert.equal(selected.design.styleDecision, 'selected')
  assert.equal(selected.design.styleRef.id, ref.id)
  const skipped = await client.agent.request<{ design: { styleDecision: string; styleRef: null } }>(M.sessionDesignStyleDecision.name, { sessionId, decision: 'skipped' })
  assert.equal(skipped.design.styleDecision, 'skipped')
  assert.equal(skipped.design.styleRef, null)
})

test('slide deck style decision is recorded and bound into the task file', async t => {
  const f = await startRuntime(t)
  const client = f.client('slide-style-decision')
  await client.init()
  const sessionId = await client.newSession({ design: { ...selection, designType: 'slide_deck' } })
  const ref = { kind: 'style', id: 'deck-bento', version: 'catalog-v1', digest: 'sha256:' + 'b'.repeat(64) }
  const selected = await client.agent.request<{ design: { styleDecision: string; styleRef: { id: string }; localDesignPath: string } }>(M.sessionDesignStyleDecision.name, { sessionId, decision: 'selected', styleRef: ref })
  assert.equal(selected.design.styleDecision, 'selected')
  assert.equal(selected.design.styleRef.id, 'deck-bento')
  const task = readFileSync(join(f.workspace, selected.design.localDesignPath, 'DESIGN_TASK.md'), 'utf8')
  assert.match(task, /Visual style reference: `deck-bento`/)
  assert.match(task, /call Skill with the exact name `ppt-designer`/)
  assert.match(task, /do not use Bash, find, grep, Glob, ToolSearch/)
  assert.match(task, /Never infer, search for, or construct `skill_root` yourself/)
  assert.match(task, /binding for every later page/)
  const context = JSON.parse(readFileSync(join(f.workspace, selected.design.localDesignPath, 'design-context.json'), 'utf8'))
  assert.equal(context.styleDecision, 'selected')
  assert.equal(context.styleRef.id, 'deck-bento')
})

test('sending from a design session attaches the selected canvas image', async (t) => {
  const f = await startRuntime(t)
  const client = f.client('selected-image-ui')
  await client.init()
  const sessionId = await client.newSession({ design: selection })
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#336699' } }).png().toBuffer()
  const imported = await client.agent.request<CanvasMediaResponse>(M.designCanvasImportImage.name, {
    sessionId,
    name: 'Selected hero.png',
    dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    x: 0,
    y: 0,
  })
  const nodeId = imported.nodeIds[0]!
  await client.agent.request(M.designCanvasSelectionSet.name, { sessionId, nodeIds: [nodeId], focusedNodeId: nodeId })
  await client.agent.request(M.sessionQueue.name, { sessionId, action: 'add', id: 'selected-image-message', text: '调整这张图', sendIfIdle: true })
  await until(() => f.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId), 'selected image message')
  const sent = f.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === sessionId)
  assert.match(String(sent?.message.params?.message), /^调整这张图\n\[图片\] \.monkeyai\/uploads\/attachment-[A-Za-z0-9_-]+\/1-/)
  assert.match(String(sent?.message.params?.message), /"Selected\\u0020hero\.png"$/)
})

test('design session persists state and initializes its local workspace', async (t) => {
  const generatedPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII='
  let mediaAuthorization = ''
  const f = await startRuntime(t, {
    mediaFetch: backendMediaFetch(() => Buffer.from(generatedPng, 'base64'), () => { mediaAuthorization = 'gateway-secret' }),
  })
  const client = f.client('design-ui')
  await client.init()
  const id = await client.newSession({ design: { ...selection, designType: 'image', initialArtifactType: 'logo' } })
  const page = await client.agent.request('_monkeyai/session/messages', { sessionId: id }) as { session: { expertId?: string; design?: { canvasId?: string; designSessionId: string; localDesignPath: string; provider: { status: string } } } }
  assert.equal(page.session.expertId, BUILTIN_DESIGN_EXPERT_ID)
  const canvasId = page.session.design?.canvasId
  assert.equal(typeof canvasId, 'string')
  assert.notEqual(canvasId, id)
  assert.equal(page.session.design?.designSessionId, id)
  assert.equal(page.session.design?.localDesignPath, `.monkeyai/design/${canvasId}`)
  assert.equal(page.session.design?.provider.status, 'unavailable')
  const contextPath = join(f.workspace, '.monkeyai', 'design', canvasId!, 'design-context.json')
  assert.equal(existsSync(contextPath), true)
  const context = JSON.parse(readFileSync(contextPath, 'utf8'))
  assert.equal(context.designTypeSource, 'user')
  assert.equal(context.initialArtifactType, 'logo')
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
  const empty = await client.agent.request(M.designCanvasGet.name, { sessionId: id }) as { document: { id: string; nodes: unknown[] } }
  assert.equal(empty.document.id, canvasId)
  assert.deepEqual(empty.document.nodes, [])
  const applied = await client.agent.request(M.designCanvasApply.name, {
    sessionId: id,
    operation: { type: 'node.create', node: { id: 'home', type: 'html', x: 0, y: 0, width: 1440, height: 900, zIndex: 0, entry: 'artifacts/home/index.html' } },
  }) as { document: { nodes: Array<{ id: string }> } }
  assert.equal(applied.document.nodes[0]?.id, 'home')
  const selectedResult = await client.agent.request(M.designCanvasSelectionSet.name, { sessionId: id, nodeIds: ['home'], focusedNodeId: 'home' }) as { selection: { focusedNodeId?: string } }
  assert.equal(selectedResult.selection.focusedNodeId, 'home')
  await assert.rejects(
    client.agent.request(M.designCanvasApply.name, { sessionId: id, operation: { type: 'node.resize', nodeId: 'home', width: 0, height: 100 } }),
    (error: { data?: { reason?: string } }) => error.data?.reason === 'invalid_canvas_node_width',
  )

  const creation = [...f.engineLog()].reverse().find(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.session_id === id)
  const resourceConfig = creation?.message.params?.resource_config as { mcp_config?: { servers?: Array<{ name?: string; url?: string }> } } | undefined
  assert.deepEqual(creation?.message.params?.preload_tools, [
    ...DESIGN_CANVAS_TOOLS.map(name => `mcp__monkeyai-canvas__${name}`),
    ...MEDIA_MCP_TOOLS.map(name => `mcp__monkeyai-media__${name}`),
  ])
  const canvasMcp = resourceConfig?.mcp_config?.servers?.find(server => server.name === 'monkeyai-canvas')
  const mediaMcp = resourceConfig?.mcp_config?.servers?.find(server => server.name === 'monkeyai-media')
  assert.match(canvasMcp?.url ?? '', /^http:\/\/127\.0\.0\.1:\d+\/mcp\//)
  assert.match(mediaMcp?.url ?? '', /^http:\/\/127\.0\.0\.1:\d+\/mcp\//)
  let rpcId = 0
  const mcp = async (method: string, params?: unknown) => {
    const response = await postJson(canvasMcp!.url!, { jsonrpc: '2.0', id: ++rpcId, method, params })
    assert.equal(response.status, 200)
    return response.value as { result?: { tools?: Array<{ name: string; description?: string; inputSchema?: any }>; structuredContent?: Record<string, unknown> } }
  }
  await mcp('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  const tools = await mcp('tools/list')
  assert.ok(tools.result?.tools?.some(tool => tool.name === 'canvas_create_html'), JSON.stringify(tools))
  assert.ok(tools.result?.tools?.some(tool => tool.name === 'canvas_add_artifact_asset'))
  assert.ok(tools.result?.tools?.some(tool => tool.name === 'canvas_get_selection'))
  assert.ok(tools.result?.tools?.some(tool => tool.name === 'design_catalog_search'))
  assert.ok(tools.result?.tools?.some(tool => tool.name === 'design_catalog_detail'))
  assert.ok(tools.result?.tools?.some(tool => tool.name === 'design_catalog_logo_batch'))
  const juryTool = tools.result?.tools?.find(tool => tool.name === 'design_jury_submit')
  assert.deepEqual(juryTool?.inputSchema?.properties?.reviews?.items?.properties?.role?.enum, ['designer', 'critic', 'brand', 'accessibility', 'copy'])
  assert.equal(juryTool?.inputSchema?.properties?.reviews?.items?.additionalProperties, false)
  assert.equal(juryTool?.inputSchema?.properties?.reviews?.items?.properties?.findings?.items?.additionalProperties, false)
  assert.match(juryTool?.description ?? '', /参数错误.*重试原 round.*不得跳轮/)
  const selected = await mcp('tools/call', { name: 'canvas_get_selection', arguments: {} })
  assert.equal((selected.result?.structuredContent as { selection?: { focusedNodeId?: string } })?.selection?.focusedNodeId, 'home')
  const created = await mcp('tools/call', { name: 'canvas_create_html', arguments: { title: 'MCP page', x: 100, y: 120 } })
  const output = created.result?.structuredContent as { node?: { id?: string }; artifact_path?: string } | undefined
  assert.equal(typeof output?.node?.id, 'string')
  assert.equal(typeof output?.artifact_path, 'string')
  writeFileSync(join(output!.artifact_path!, 'index.html'), '<h1>Hello canvas</h1>')
  const committed = await mcp('tools/call', { name: 'canvas_commit_html', arguments: { node_id: output!.node!.id } })
  assert.ok((committed.result?.structuredContent as { document?: { nodes?: unknown[] } })?.document?.nodes?.length)
  const capturePromise = mcp('tools/call', { name: 'canvas_capture_preview', arguments: { node_id: output!.node!.id } })
  await until(() => client.received.previews.length === 1, 'canvas preview request')
  const previewRequest = client.received.previews[0]!
  await client.agent.request(M.designCanvasPreviewResolve.name, { requestId: previewRequest.requestId, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII=' })
  const captured = await capturePromise
  assert.equal(typeof (captured.result?.structuredContent as { preview_path?: string })?.preview_path, 'string')
  const reviews = ['designer', 'critic', 'brand', 'accessibility', 'copy'].map(role => ({ role, score: 8.5, summary: `${role} passed`, findings: [] }))
  const jury = await mcp('tools/call', { name: 'design_jury_submit', arguments: { node_id: output!.node!.id, round: 1, reviews } })
  const juryResult = jury.result?.structuredContent as { passed?: boolean; composite?: number; reviewPath?: string }
  assert.equal(juryResult.passed, true)
  assert.equal(juryResult.composite, 8.5)
  assert.equal(existsSync(juryResult.reviewPath!), true)
  assert.equal(client.received.juries.at(-1)?.passed, true)
  const blockedReviews = reviews.map(review => review.role === 'accessibility' ? { ...review, findings: [{ severity: 'must_fix', message: 'Contrast is insufficient', evidence: 'Primary text is below the required contrast ratio' }] } : review)
  const blockedJury = await mcp('tools/call', { name: 'design_jury_submit', arguments: { node_id: output!.node!.id, round: 2, reviews: blockedReviews } })
  const blockedResult = blockedJury.result?.structuredContent as { passed?: boolean; mustFixCount?: number }
  assert.equal(blockedResult.passed, false)
  assert.equal(blockedResult.mustFixCount, 1)
  assert.equal(client.received.juries.at(-1)?.passed, false)

  const media = async (method: string, params?: unknown) => {
    const response = await postJson(mediaMcp!.url!, { jsonrpc: '2.0', id: ++rpcId, method, params })
    assert.equal(response.status, 200)
    return response.value as { result?: { tools?: Array<{ name: string; description?: string; inputSchema?: any }>; structuredContent?: Record<string, unknown>; isError?: boolean } }
  }
  await media('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  const mediaTools = await media('tools/list')
  const generateTool = mediaTools.result?.tools?.find(tool => tool.name === 'media_generate_image')
  const vectorizeTool = mediaTools.result?.tools?.find(tool => tool.name === 'media_vectorize_image')
  const verbatimTool = mediaTools.result?.tools?.find(tool => tool.name === 'media_generate_user_prompt')
  assert.ok(verbatimTool)
  assert.equal(verbatimTool?.inputSchema?.properties?.prompt, undefined)
  assert.ok(generateTool)
  assert.match(vectorizeTool?.description ?? '', /VTracer.*真实 path.*canvas_create_image/)
  assert.match(generateTool?.description ?? '', /source_path.*canvas_create_image/)
  assert.match(generateTool?.description ?? '', /分层海报底图必须保持为独立图片节点/)
  assert.equal(generateTool?.inputSchema?.properties?.model, undefined)
  const generated = await media('tools/call', { name: 'media_generate_image', arguments: { prompt: 'A polished product hero', parameters: { size: '1K', ratio: '16:9' } } })
  const generatedResult = generated.result?.structuredContent as { source_path?: string; mime_type?: string; model?: string }
  assert.equal(mediaAuthorization, 'gateway-secret')
  assert.equal(generatedResult.model, 'image-model')
  assert.equal(generatedResult.mime_type, 'image/png')
  assert.equal(existsSync(join(f.workspace, generatedResult.source_path!)), true)
  const vectorSource = 'logo-source.png'
  const vectorPng = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ffffff' } }).composite([{ input: Buffer.from('<svg width="64" height="64"><circle cx="32" cy="32" r="20" fill="#111111"/></svg>') }]).png().toBuffer()
  writeFileSync(join(f.workspace, vectorSource), vectorPng)
  const vectorized = await media('tools/call', { name: 'media_vectorize_image', arguments: { source_path: vectorSource, mode: 'color', detail: 'simple' } })
  const vectorizedResult = vectorized.result?.structuredContent as { source_path?: string; mime_type?: string; path_count?: number; vectorizer?: string }
  assert.equal(vectorizedResult.mime_type, 'image/svg+xml')
  assert.equal(vectorizedResult.vectorizer, 'vtracer')
  assert.ok((vectorizedResult.path_count ?? 0) > 0)
  assert.match(readFileSync(join(f.workspace, vectorizedResult.source_path!), 'utf8'), /<path\b/)

  const posterBackground = await mcp('tools/call', { name: 'canvas_create_image', arguments: { source_path: generatedResult.source_path, title: 'Poster background', width: 1080, height: 1440 } })
  const backgroundOutput = posterBackground.result?.structuredContent as { node?: { id?: string; type?: string } }
  assert.equal(backgroundOutput.node?.type, 'image')
  const poster = await mcp('tools/call', { name: 'canvas_create_html', arguments: { title: 'Poster text', width: 1080, height: 1440, pass_through: true } })
  const posterOutput = poster.result?.structuredContent as { node?: { id?: string; passThrough?: boolean }; artifact_path?: string }
  assert.equal(posterOutput.node?.passThrough, true)
  writeFileSync(join(posterOutput.artifact_path!, 'index.html'), '<!doctype html><style>html,body{margin:0;background:transparent}.poster{position:relative;width:1080px;height:1440px}.poster h1{position:absolute;top:96px;left:80px;color:white}</style><div class="poster"><h1>真实海报文字</h1></div>')
  await mcp('tools/call', { name: 'canvas_commit_html', arguments: { node_id: posterOutput.node!.id } })
  const posterCapturePromise = mcp('tools/call', { name: 'canvas_capture_preview', arguments: { node_id: posterOutput.node!.id, include_node_ids: [backgroundOutput.node!.id], layout_mode: 'align' } })
  await until(() => client.received.previews.length === 2, 'poster preview request')
  assert.match(client.received.previews[1]!.path, /artifacts\/.+\/index\.html$/)
  assert.equal(client.received.previews[1]!.compositeMode, 'align')
  assert.deepEqual(client.received.previews[1]!.layers?.map(layer => layer.type), ['image', 'html'])
  assert.equal(client.received.previews[1]!.layers?.[0]?.x, client.received.previews[1]!.layers?.[1]?.x)
  assert.equal(client.received.previews[1]!.layers?.[0]?.width, client.received.previews[1]!.layers?.[1]?.width)
  await client.agent.request(M.designCanvasPreviewResolve.name, { requestId: client.received.previews[1]!.requestId, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII=' })
  const posterCaptured = await posterCapturePromise
  const composite = posterCaptured.result?.structuredContent as { output_path?: string; composite_node?: ImageCanvasNode; document?: { nodes?: ImageCanvasNode[] } }
  assert.equal(composite.composite_node?.type, 'image')
  assert.equal(composite.composite_node?.title, '合成海报')
  assert.equal(composite.document?.nodes?.some(node => node.id === composite.composite_node?.id), true)
  assert.equal(typeof composite.output_path, 'string')
  assert.equal(existsSync(composite.output_path!), true)
  const posterJury = await mcp('tools/call', { name: 'design_jury_submit', arguments: { node_id: posterOutput.node!.id, round: 1, reviews } })
  assert.equal((posterJury.result?.structuredContent as { passed?: boolean }).passed, true)

  const imageNode = await mcp('tools/call', { name: 'canvas_create_image', arguments: { source_path: generatedResult.source_path, title: 'Generated hero' } })
  const imageOutput = imageNode.result?.structuredContent as { node?: { id?: string; type?: string } }
  assert.equal(imageOutput.node?.type, 'image')
  const imageCapturePromise = mcp('tools/call', { name: 'canvas_capture_preview', arguments: { node_id: imageOutput.node!.id } })
  await until(() => client.received.previews.length === 3, 'canvas image preview request')
  assert.match(client.received.previews[2]!.path, /assets\/images\//)
  await client.agent.request(M.designCanvasPreviewResolve.name, { requestId: client.received.previews[2]!.requestId, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII=' })
  const imageCaptured = await imageCapturePromise
  assert.equal(typeof (imageCaptured.result?.structuredContent as { preview_path?: string })?.preview_path, 'string')
  const imageJury = await mcp('tools/call', { name: 'design_jury_submit', arguments: { node_id: imageOutput.node!.id, round: 1, reviews } })
  assert.equal((imageJury.result?.structuredContent as { passed?: boolean }).passed, true)

  await assert.rejects(
    client.agent.request(M.sessionDesignAction.name, { sessionId: id, action: 'sync_snapshot' }),
    (error: { data?: { reason?: string } }) => error.data?.reason === 'design_provider_unavailable',
  )
})

test('canvas crop persists a new PNG node and preserves the original without a media model', async (t) => {
  const f = await startRuntime(t)
  const client = f.client('crop-ui')
  await client.init()
  const sessionId = await client.newSession({ design: selection })
  const initial = await client.agent.request<{ document: { id: string } }>(M.designCanvasGet.name, { sessionId })
  const directory = join(f.workspace, '.monkeyai/design', initial.document.id)
  const source = 'assets/images/crop-source.png'
  const data = await sharp({ create: { width: 100, height: 200, channels: 4, background: '#ff0000' } }).png().toBuffer()
  writeFileSync(join(directory, source), data)
  const original: ImageCanvasNode = { id: 'original', type: 'image', source, x: 10, y: 20, width: 200, height: 400, zIndex: 0 }
  await client.agent.request(M.designCanvasApply.name, { sessionId, operation: { type: 'node.create', node: original } })
  const result = await client.agent.request<CanvasMediaResponse>(M.designCanvasMedia.name, { sessionId, nodeId: original.id, action: 'crop', mask: [{ x: 0.2, y: 0.25 }, { x: 0.8, y: 0.5 }, { x: 0.2, y: 0.75 }] })
  assert.equal(result.document.nodes.length, 2)
  assert.deepEqual(result.document.nodes.find(node => node.id === original.id), original)
  const cropped = result.document.nodes.find(node => node.id === result.nodeIds[0]) as ImageCanvasNode
  assert.deepEqual([cropped.width, cropped.height], [120, 200])
  assert.notEqual(cropped.source, source)
  assert.equal(cropped.mask, undefined)
  assert.equal(cropped.crop, undefined)
  const metadata = await sharp(readFileSync(join(directory, cropped.source))).metadata()
  assert.deepEqual([metadata.width, metadata.height], [60, 100])
  assert.deepEqual(readFileSync(join(directory, source)), data)
})

test('canvas erase reconstructs the brushed region with the media model', async (t) => {
  const repaired = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#0000ffff' } }).png().toBuffer()
  const f = await startRuntime(t, { mediaFetch: backendMediaFetch(() => repaired) })
  const client = f.client('erase-ui')
  await client.init()
  const sessionId = await client.newSession({ design: selection })
  const source = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#ff0000ff' } }).png().toBuffer()
  const imported = await client.agent.request<CanvasMediaResponse>(M.designCanvasImportImage.name, { sessionId, name: 'erase-source.png', dataUrl: `data:image/png;base64,${source.toString('base64')}`, x: 10, y: 20 })
  const original = imported.document.nodes[0] as ImageCanvasNode
  const copy: ImageCanvasNode = { ...original, id: 'erase-copy', x: original.x + original.width + 40, zIndex: original.zIndex + 1 }
  await client.agent.request(M.designCanvasApply.name, { sessionId, operation: { type: 'node.create', node: copy } })
  const result = await client.agent.request<CanvasMediaResponse>(M.designCanvasMedia.name, { sessionId, nodeId: original.id, replaceNodeId: copy.id, action: 'erase', points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], radius: 0.1 })
  const erased = result.document.nodes[1] as ImageCanvasNode
  assert.equal((result.document.nodes[0] as ImageCanvasNode | undefined)?.source, original.source)
  assert.equal(erased.id, copy.id)
  assert.notEqual(erased.source, original.source)
  assert.deepEqual([erased.x, erased.y, erased.width, erased.height], [copy.x, copy.y, copy.width, copy.height])
  const directory = join(f.workspace, '.monkeyai/design', result.document.id)
  const { data, info } = await sharp(readFileSync(join(directory, erased.source))).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([...data.subarray(0, 4)], [255, 0, 0, 255])
  const center = (50 * info.width + 50) * 4
  assert.ok(data[center + 2]! > 200)
  assert.equal(data[center + 3], 255)
})

test('one-click split runs in an isolated agent session and preserves its copy when the agent produces no layers', async (t) => {
  const f = await startRuntime(t, { supportsVision: true })
  const client = f.client('split-ui')
  await client.init()
  const sessionId = await client.newSession({ design: selection })
  const initial = await client.agent.request<{ document: { id: string } }>(M.designCanvasGet.name, { sessionId })
  const directory = join(f.workspace, '.monkeyai/design', initial.document.id)
  const source = 'assets/images/split-source.png'
  writeFileSync(join(directory, source), await sharp({ create: { width: 20, height: 20, channels: 4, background: '#ff0000' } }).png().toBuffer())
  const original: ImageCanvasNode = { id: 'original', type: 'image', source, x: 0, y: 0, width: 200, height: 200, zIndex: 0 }
  const copy: ImageCanvasNode = { ...original, id: 'split-copy', x: 240, zIndex: 1 }
  await client.agent.request(M.designCanvasApply.name, { sessionId, operation: { type: 'node.batch', operations: [original, copy].map(node => ({ type: 'node.create', node })) } })
  await assert.rejects(client.agent.request(M.designCanvasMedia.name, { sessionId, nodeId: copy.id, action: 'extract_layers', replaceNodeId: copy.id }), (error: { code?: number }) => error.code === -32602)
  const isolatedCreate = [...f.engineLog()].reverse().find(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.cwd === f.workspace && entry.message.params?.permission_mode === 'bypassPermissions')
  const isolatedConfig = isolatedCreate?.message.params?.resource_config as { builtin_tools?: { whitelist?: string[] }; mcp_config?: { servers?: Array<{ name?: string; tool_filter?: { whitelist?: string[] } }> } } | undefined
  assert.deepEqual(isolatedConfig?.builtin_tools?.whitelist, ['Read'])
  assert.deepEqual(isolatedCreate?.message.params?.preload_tools, [
    'mcp__monkeyai-media__media_extract_layers',
    'mcp__monkeyai-canvas__canvas_create_layer_group',
  ])
  assert.deepEqual(isolatedConfig?.mcp_config?.servers?.map(server => [server.name, server.tool_filter?.whitelist]), [
    ['monkeyai-media', ['media_extract_layers']],
    ['monkeyai-canvas', ['canvas_create_layer_group']],
  ])
  const isolatedPrompt = f.engineLog().find(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id !== sessionId)
  assert.match(String(isolatedPrompt?.message.params?.message), /已经预加载，可以直接调用/)
  assert.doesNotMatch(String(isolatedPrompt?.message.params?.message), /ToolSearch/)
  assert.match(String(isolatedPrompt?.message.params?.message), /不得省略 layers/)
  assert.notEqual(isolatedPrompt?.message.params?.session_id, sessionId)
  assert.ok(f.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/delete' && entry.message.params?.session_id === isolatedPrompt?.message.params?.session_id))
  await assert.rejects(client.agent.request(M.designCanvasMedia.name, { sessionId, nodeId: copy.id, action: 'remove_background', replaceNodeId: copy.id }), (error: { code?: number }) => error.code === -32603)
  await assert.rejects(client.agent.request(M.designCanvasMedia.name, { sessionId, nodeId: copy.id, action: 'remove_background', replaceNodeId: original.id }), (error: { data?: { reason?: string } }) => error.data?.reason === 'invalid_canvas_layer_target')
  const result = await client.agent.request<{ document: { nodes: ImageCanvasNode[] } }>(M.designCanvasGet.name, { sessionId })
  assert.deepEqual(result.document.nodes, [original, copy])
})

test('dropped images persist at their drop coordinates and reject fake image bytes', async (t) => {
  const f = await startRuntime(t)
  const client = f.client('drop-ui')
  await client.init()
  const sessionId = await client.newSession({ design: selection })
  const bytes = await sharp({ create: { width: 120, height: 80, channels: 4, background: '#ff0000' } }).png().toBuffer()
  const result = await client.agent.request<CanvasMediaResponse>(M.designCanvasImportImage.name, { sessionId, name: 'dragged.png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, x: -123, y: 456 })
  const node = result.document.nodes[0] as ImageCanvasNode
  assert.deepEqual([node.x, node.y, node.width, node.height], [-123, 456, 120, 80])
  assert.ok(existsSync(join(f.workspace, '.monkeyai/design', result.document.id, node.source)))
  await assert.rejects(client.agent.request(M.designCanvasImportImage.name, { sessionId, name: 'fake.png', dataUrl: 'data:image/png;base64,aGVsbG8=', x: 0, y: 0 }))
  const after = await client.agent.request<{ document: { nodes: unknown[] } }>(M.designCanvasGet.name, { sessionId })
  assert.equal(after.document.nodes.length, 1)
})

test('logo session media tool reads the active user message verbatim', async t => {
  const generatedPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z9rIAAAAASUVORK5CYII='
  let sentPrompt = ''
  const f = await startRuntime(t, { mediaFetch: backendMediaFetch(() => Buffer.from(generatedPng, 'base64'), body => { sentPrompt = String(body.prompt) }) })
  const client = f.client('verbatim-logo-ui')
  await client.init()
  const id = await client.newSession({ design: { ...selection, initialArtifactType: 'logo' } })
  const creation = [...f.engineLog()].reverse().find(entry => entry.direction === 'in' && entry.message.method === 'session/create' && entry.message.params?.session_id === id)
  const servers = (creation?.message.params?.resource_config as { mcp_config?: { servers?: Array<{ name: string; url: string }> } })?.mcp_config?.servers
  const url = servers?.find(server => server.name === 'monkeyai-media')?.url
  assert.ok(url)
  const noActiveUser = await postJson(url!, { jsonrpc: '2.0', id: 0, method: 'tools/call', params: { name: 'media_generate_user_prompt', arguments: {} } })
  assert.equal(noActiveUser.value.result?.isError, true)
  const prompt = 'hang\n极简猴子头像 Logo，纯黑背景。白色圆环大眼，黑色圆瞳。'
  const pending = client.prompt(id, prompt)
  await until(() => f.engineLog().some(entry => entry.direction === 'in' && entry.message.method === 'session/sendMessage' && entry.message.params?.session_id === id), 'user prompt to reach engine')
  const response = await postJson(url!, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'media_generate_user_prompt', arguments: {} } })
  assert.equal(response.value.result?.isError, undefined, JSON.stringify(response.value))
  assert.equal(sentPrompt, prompt)
  await client.cancel(id)
  await pending
})

test('ordinary sessions do not initialize a design workspace', async (t) => {
  const f = await startRuntime(t)
  const client = f.client('standard-ui')
  await client.init()
  const id = await client.newSession()
  assert.equal(existsSync(join(f.workspace, '.monkeyai', 'design')), false)
  await assert.rejects(
    client.agent.request(M.designCanvasGet.name, { sessionId: id }),
    (error: { data?: { reason?: string } }) => error.data?.reason === 'not_a_design_session',
  )
})

test('Host Provider results advance checkpoints and only generate may enter APPLICATION', async (t) => {
  const phases: Array<'DESIGNING' | 'DESIGN_REVIEW' | 'READY_TO_GENERATE'> = ['DESIGNING', 'DESIGN_REVIEW', 'READY_TO_GENERATE']
  const provider = {
    async run({ action, session }: Parameters<import('./design-task.ts').DesignProvider['run']>[0]) {
      const current = session.design!
      if (action === 'generate_application') return { ...current, phase: 'APPLICATION' as const, releaseId: 'release-1', applicationWorkspace: 'app' }
      return { ...current, phase: phases.shift() ?? current.phase, snapshot: { localVersion: 1, remoteVersion: 1, status: 'synced' as const } }
    },
  }
  const f = await startRuntime(t, { designProvider: provider })
  const client = f.client('provider-ui')
  await client.init()
  const id = await client.newSession({ design: selection })
  for (let i = 0; i < 3; i++) await client.agent.request(M.sessionDesignAction.name, { sessionId: id, action: 'submit_checkpoint' })
  const generated = await client.agent.request(M.sessionDesignAction.name, { sessionId: id, action: 'generate_application' }) as { design: { phase: string; releaseId?: string } }
  assert.equal(generated.design.phase, 'APPLICATION')
  assert.equal(generated.design.releaseId, 'release-1')
  await assert.rejects(client.agent.request(M.sessionDesignAction.name, { sessionId: id, action: 'sync_snapshot' }))
})
