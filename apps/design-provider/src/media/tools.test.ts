import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { MediaService } from './media-service.ts'
import { MEDIA_TOOLS, mediaTools } from './tools.ts'

async function fixture(providerStatus = 200) {
  const width = 12, height = 12, pixels = Buffer.alloc(width * height * 3)
  for (let pixel = 0; pixel < width * height; pixel++) pixels.set([0, 255, 0], pixel * 3)
  for (let y = 3; y < 9; y++) for (let x = 4; x < 8; x++) pixels.set([220, 40, 30], (y * width + x) * 3)
  const generated = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const keyedIsolation = async (hex: string) => {
    const value = Number.parseInt(hex.slice(1), 16)
    const keyed = Buffer.alloc(width * height * 3)
    for (let pixel = 0; pixel < width * height; pixel++) keyed.set([(value >> 16) & 255, (value >> 8) & 255, value & 255], pixel * 3)
    for (let y = 3; y < 9; y++) for (let x = 4; x < 8; x++) keyed.set([220, 40, 30], (y * width + x) * 3)
    return sharp(keyed, { raw: { width, height, channels: 3 } }).png().toBuffer()
  }
  const whitePixels = Buffer.alloc(width * height * 3, 255)
  for (let y = 3; y < 9; y++) for (let x = 4; x < 8; x++) whitePixels.set([220, 40, 30], (y * width + x) * 3)
  const whiteIsolation = await sharp(whitePixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const calls: string[] = [], requestBodies: Record<string, any>[] = [], uploads: Buffer[] = []
  const plan = [{ name: '向日葵', description: '完整向日葵，包含花盘、花瓣、茎和叶，不包含瓢虫', kind: 'object' }, { name: '瓢虫', description: '右侧小瓢虫，不包含向日葵', kind: 'object' }]
  const source = await sharp({ create: { width, height, channels: 3, background: { r: 100, g: 120, b: 140 } } }).png().toBuffer()
  const saved: Buffer[] = []
  let requestBody: Record<string, unknown> = {}
  const server = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'grok-imagine-image-2.0' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: (_sessionId, input) => { saved.push(input.data); return { sourcePath: `.monkeyai/media/generated/${saved.length}.png`, mimeType: input.mimeType, size: input.data.length } },
    fetch: async (input, init) => {
      const url = String(input)
      if (url.endsWith('/images/inputs')) {
        const file = (init?.body as FormData).get('file')
        assert.ok(file instanceof Blob)
        uploads.push(Buffer.from(await file.arrayBuffer()))
        return Response.json({ file_id: `file-${uploads.length}` }, { status: 201 })
      }
      if (url.endsWith('/images/edits') || url.endsWith('/images/generations')) {
        calls.push(url)
        requestBody = JSON.parse(String(init?.body))
        requestBodies.push(requestBody)
        if (providerStatus !== 200) return Response.json({ error: { message: 'reference image unsupported by provider' } }, { status: providerStatus })
        return Response.json({ id: `task-${calls.length}`, status: 'succeeded', outputs: [{ url: `/v1/images/outputs/${calls.length}.png`, mime_type: 'image/png' }] }, { status: 202 })
      }
      const prompt = String(requestBody.prompt)
      const key = prompt.match(/#[0-9A-F]{6}/i)?.[0]
      const image = prompt.includes('pure white') ? whiteIsolation : key ? await keyedIsolation(key) : generated
      return new Response(image, { headers: { 'content-type': 'image/png' } })
    },
  })
  return { server, saved, requestBody: () => requestBody, requestBodies, width, calls, plan, uploads }
}

function backendFetch(output: (body: Record<string, any>) => Buffer | Promise<Buffer>, onBody?: (body: Record<string, any>) => void, mimeType = 'image/png'): typeof fetch {
  let generated: Buffer = Buffer.alloc(0)
  return async (input, init) => {
    const url = String(input)
    if (url.endsWith('/images/inputs')) return Response.json({ file_id: 'file-1' }, { status: 201 })
    if (url.endsWith('/images/edits') || url.endsWith('/images/generations')) {
      const body = JSON.parse(String(init?.body)) as Record<string, any>
      onBody?.(body)
      generated = await output(body)
      return Response.json({ id: 'task-1', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/result', mime_type: mimeType }] }, { status: 202 })
    }
    return new Response(generated, { headers: { 'content-type': mimeType } })
  }
}

test('image tools expose exactly the image gateway request parameters', () => {
  const generate = MEDIA_TOOLS.find(tool => tool.name === 'media_generate_image')!
  const parameters = (generate.inputSchema.properties?.parameters ?? {}) as Record<string, any>
  assert.equal(parameters.additionalProperties, false)
  assert.deepEqual(Object.keys(parameters.properties), ['quality', 'aspect_ratio', 'count'])
  assert.deepEqual(parameters.properties.quality.enum, ['1K', '2K', '4K'])
  assert.equal(parameters.properties.aspect_ratio.pattern, '^[1-9][0-9]*:[1-9][0-9]*$')
  assert.deepEqual(parameters.properties.count.enum, [1])
})

test('video tool exposes the platform modes, references, and normalized parameters', () => {
  const generate = MEDIA_TOOLS.find(tool => tool.name === 'media_generate_video')!
  assert.deepEqual(generate.inputSchema.required, ['prompt', 'mode'])
  assert.equal((generate.inputSchema.properties?.model as Record<string, any>).maxLength, 200)
  assert.deepEqual((generate.inputSchema.properties?.mode as Record<string, any>).enum, ['text_to_video', 'image_to_video', 'last_frame_to_video', 'first_last_to_video', 'reference_image_to_video'])
  const references = generate.inputSchema.properties?.references as Record<string, any>
  assert.equal(references.maxItems, 9)
  assert.deepEqual(references.items.properties.role.enum, ['first_frame', 'last_frame', 'reference_image'])
  const parameters = generate.inputSchema.properties?.parameters as Record<string, any>
  assert.equal(parameters.additionalProperties, false)
  assert.deepEqual(Object.keys(parameters.properties), ['resolution', 'aspect_ratio', 'duration_seconds'])
})

test('verbatim user-prompt tool sends session-owned text to the image provider', async t => {
  const f = await fixture()
  const original = '极简猴子头像 Logo，纯黑背景；白色圆环大眼，黑色圆瞳。'
  const logs: string[] = []
  const handle = mediaTools({ media: f.server, session: headers => String(headers['x-monkeyai-session-id']), userPrompt: async sessionId => sessionId === 'session-1' ? original : '另一会话原文', log: line => logs.push(line) })
  const call = async (args: Record<string, unknown>) => ({ result: await handle('media_generate_user_prompt', args, { headers: { 'x-monkeyai-session-id': 'session-1' }, signal: new AbortController().signal, progress: async () => {} }) })
  const generated = await call({ parameters: { aspect_ratio: '1:1' } })
  assert.equal(generated.result.isError, undefined)
  assert.equal(f.requestBody().prompt, original)
  assert.equal(f.requestBody().aspect_ratio, '1:1')
  const rejected = await call({ prompt: 'Agent 擅自改写的猴头' })
  assert.equal(rejected.result.isError, true)
  assert.equal(f.calls.length, 1)
  assert.match(logs[0] ?? '', /media tool start session_id=session-1 tool=media_generate_user_prompt/)
  assert.match(logs[1] ?? '', /media tool complete session_id=session-1 tool=media_generate_user_prompt.*source_path=/)
  assert.match(logs[2] ?? '', /media tool start session_id=session-1 tool=media_generate_user_prompt/)
  assert.match(logs[3] ?? '', /media tool failed session_id=session-1 tool=media_generate_user_prompt.*invalid_user_prompt_generation/)
  assert.doesNotMatch(logs.join('\n'), /极简猴子头像|Agent 擅自改写/)
})

test('Agent media tasks bind only their explicit canvas anchor without leaking it to gateway parameters', async () => {
  const f = await fixture()
  const targets: Array<{ sessionId: string; nodeId: string; kind: string }> = []
  const handle = mediaTools({ media: f.server, session: () => 'session-1',
    canvasTarget: async (sessionId, nodeId, kind, work) => { targets.push({ sessionId, nodeId, kind }); return work() },
  })
  const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
  const result = await handle('media_generate_image', { prompt: 'test', anchor_node_id: 'target', parameters: { aspect_ratio: '1:1' } }, context)
  assert.equal(result.isError, undefined)
  assert.deepEqual(targets, [{ sessionId: 'session-1', nodeId: 'target', kind: 'image' }])
  assert.equal(f.requestBody().anchor_node_id, undefined)
  await handle('media_generate_image', { prompt: 'new asset' }, context)
  assert.equal(targets.length, 1, '没有目标时不猜测或锁定选区')
  const bad = await handle('media_generate_image', { prompt: 'test', anchor_node_id: 1 }, context)
  assert.equal(bad.isError, true)
  assert.equal(f.calls.length, 2, '无效目标不得提交媒体请求')
})

test('local vectorization produces real optimized SVG paths without embedding the raster source', async () => {
  const source = await sharp({ create: { width: 96, height: 96, channels: 4, background: '#ffffff' } })
    .composite([{ input: Buffer.from('<svg width="96" height="96"><circle cx="48" cy="48" r="30" fill="#d62828"/></svg>') }])
    .png().toBuffer()
  let saved: { data: Buffer; mimeType: string; model: string } | undefined
  let resolvedModel = false
  const service = new MediaService({
    resolveModel: () => { resolvedModel = true; return null },
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'logo.png' }),
    saveArtifact: (_sessionId, input) => { saved = input; return { sourcePath: '.monkeyai/media/generated/logo.svg', mimeType: input.mimeType, size: input.data.length } },
  })
  const result = await service.vectorize('session-1', { source_path: 'logo.png', mode: 'color', detail: 'balanced' })
  const svg = saved!.data.toString('utf8')
  assert.equal(resolvedModel, false, 'local vectorization must not require a configured media model')
  assert.equal(result.mime_type, 'image/svg+xml')
  assert.equal(result.vectorizer, 'vtracer')
  assert.ok(result.path_count > 0)
  assert.equal(saved!.model, 'local-vtracer')
  assert.match(svg, /<svg\b/)
  assert.match(svg, /<path\b/)
  assert.doesNotMatch(svg, /<(?:image|script|foreignObject)\b/i)
})

test('agent-provided layers are extracted without media-mcp performing recognition', async () => {
  const f = await fixture()
  const progress: Array<{ stage: string; current?: number; total?: number }> = []
  const result = await f.server.extractLayers('session-1', { source_path: 'source.png', layers: f.plan }, value => progress.push(value))
  assert.deepEqual(result.layers.map(layer => layer.name), f.plan.map(layer => layer.name))
  assert.deepEqual(progress, [{ stage: 'generating', current: 1, total: 2 }, { stage: 'generating', current: 2, total: 2 }])
  assert.equal(f.calls.length, 2)
  assert.match(String(f.requestBodies[0]?.prompt), /planned manipulation layer/)
  assert.match(String(f.requestBodies[0]?.prompt), /separately assigned layers[^]*向日葵/)
  assert.match(String(f.requestBodies[1]?.prompt), /separately assigned layers[^]*瓢虫/)
  const rgba = await sharp(f.saved[0]!).ensureAlpha().raw().toBuffer()
  assert.deepEqual([...rgba.subarray((5 * f.width + 5) * 4, (5 * f.width + 5) * 4 + 4)], [100, 120, 140, 255])
  assert.equal(rgba[3], 0)
})

test('layer extraction requires an agent-provided layer plan', async () => {
  const f = await fixture()
  await assert.rejects(f.server.extractLayers('session-1', { source_path: 'source.png' }), /invalid_media_extract_layers/)
  assert.equal(f.calls.length, 0)
})

test('remove background uses the local fast path for a uniform logo background without resolving a model', async () => {
  const width = 60, height = 40, pixels = Buffer.alloc(width * height * 3, 255)
  for (let y = 8; y < 32; y++) for (let x = 12; x < 48; x++) pixels.set([45, 55, 65], (y * width + x) * 3)
  const source = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  let resolved = false, saved: Buffer | undefined
  const service = new MediaService({
    resolveModel: () => { resolved = true; return null },
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'logo.png' }),
    saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/local.png', mimeType: input.mimeType, size: input.data.length } },
  })
  const result = await service.removeBackground('session-1', { source_path: 'logo.png', prompt: '只要银色 logo' })
  assert.equal(resolved, false, 'a single flat-background foreground should stay local even with a semantic label')
  assert.equal(result.model, 'local-uniform-cutout')
  const alpha = await sharp(saved!).ensureAlpha().extractChannel('alpha').raw().toBuffer()
  assert.equal(alpha[0], 0)
  assert.equal(alpha[20 * width + 30], 255)
})

test('remove background isolates the subject on a chroma key and returns real alpha', async () => {
  const f = await fixture()
  const result = await f.server.removeBackground('session-1', { source_path: 'source.png', prompt: '只要红色方块' })
  const body = f.requestBody() as { images?: Array<{ file_id?: string }>; aspect_ratio?: string; prompt?: string }
  assert.equal(f.calls.length, 1)
  assert.equal(body.images?.[0]?.file_id, 'file-1')
  assert.match(String(body.prompt), /#[0-9A-F]{6}/)
  assert.match(String(body.prompt), /只要红色方块/)
  assert.doesNotMatch(String(body.prompt), /pure white/)
  assert.equal(body.aspect_ratio, undefined)
  assert.equal(result.mime_type, 'image/png')
  const rgba = await sharp(f.saved[0]!).ensureAlpha().raw().toBuffer()
  assert.equal(rgba[3], 0, '色键背景应变成透明')
  const subject = (6 * f.width + 6) * 4
  assert.deepEqual([...rgba.subarray(subject, subject + 4)], [220, 40, 30, 255], '复杂背景使用模型隔离结果，避免生成蒙版与原图错位')
})

test('remove background falls back to strict white isolation when the model ignores chroma', async () => {
  const width = 40, height = 40
  const sourcePixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) sourcePixels.set([10 + x * 3, 15 + y * 2, 35 + x], (y * width + x) * 3)
  for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) sourcePixels.set([230, 230, 235], (y * width + x) * 3)
  const source = await sharp(sourcePixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  let calls = 0, saved: Buffer | undefined
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'headphones.png' }),
    saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/white-fallback.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: backendFetch(body => {
      calls++
      if (!String(body.prompt).includes('pure white')) return source
      const pixels = Buffer.alloc(width * height * 3, 255)
      for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) pixels.set([170, 175, 185], (y * width + x) * 3)
      return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
    }),
  })
  await service.removeBackground('session-1', { source_path: 'headphones.png', prompt: '只要耳机产品' })
  assert.equal(calls, 2)
  const alpha = await sharp(saved!).ensureAlpha().extractChannel('alpha').raw().toBuffer()
  assert.equal(alpha[0], 0)
  assert.equal(alpha[20 * width + 20], 255)
})

test('remove background uses direct semantic editing without injecting processed-image parameters', async () => {
  const width = 18, height = 12
  const source = await sharp({ create: { width, height, channels: 3, background: '#708090' } }).png().toBuffer()
  let request: Record<string, any> = {}, saved: Buffer | undefined
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'wide.png' }),
    saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/wide.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: backendFetch(async body => {
      request = body
      const key = String(body.prompt).match(/#[0-9A-F]{6}/i)?.[0] ?? '#00FF00'
      const value = Number.parseInt(key.slice(1), 16)
      const pixels = Buffer.alloc(width * height * 3)
      for (let pixel = 0; pixel < width * height; pixel++) pixels.set([(value >> 16) & 255, (value >> 8) & 255, value & 255], pixel * 3)
      for (let y = 3; y < 9; y++) for (let x = 6; x < 12; x++) pixels.set([30, 30, 30], (y * width + x) * 3)
      return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
    }),
  })
  await service.removeBackground('session-1', { source_path: 'wide.png' })
  assert.equal(request.aspect_ratio, undefined)
  assert.match(String(request.prompt), /#[0-9A-F]{6}/)
  assert.equal((await sharp(saved!).metadata()).width, width)
  assert.equal((await sharp(saved!).metadata()).hasAlpha, true)
})

test('remove background rejects a result that is not isolated on the chroma key', async () => {
  const source = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#708090' } }).png().toBuffer()
  const notIsolated = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#204080' } }).png().toBuffer()
  let saved = false
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: () => { saved = true; return { sourcePath: '.monkeyai/media/generated/opaque.png', mimeType: 'image/png', size: notIsolated.length } },
    fetch: backendFetch(() => notIsolated),
  })
  await assert.rejects(service.removeBackground('session-1', { source_path: 'source.png' }), /media_remove_background_not_isolated/)
  assert.equal(saved, false)
})

test('layer extraction uses edit capability without a provider extract_layers operation', async () => {
  const f = await fixture()
  const result = await f.server.extractLayers('session-1', { source_path: 'source.png', layers: [
    { name: '背景', description: '完整背景', kind: 'background' },
    { name: '主体', description: '红色主体', kind: 'object' },
  ] })
  assert.equal(result.layers.length, 2)
  assert.deepEqual(result.layers.map(layer => layer.z_index), [0, 1])
  assert.equal(f.saved.length, 2)
})

test('effect layers use footprint semantics instead of object-category assumptions', async () => {
  const f = await fixture()
  await f.server.extractLayers('session-1', { source_path: 'source.png', layers: [
    { name: '柔光', description: '主体周围独立可调的柔和光效', kind: 'effect' },
  ] })
  assert.match(String(f.requestBody().prompt), /visual phenomenon/)
  assert.match(String(f.requestBody().prompt), /complete visible footprint/)
  assert.doesNotMatch(String(f.requestBody().prompt), /semantic entity/)
})

test('provider rejection is preserved rather than replaced by a local capability error', async () => {
  const f = await fixture(400)
  await assert.rejects(f.server.removeBackground('session-1', { source_path: 'source.png' }), /reference image unsupported by provider/)
  assert.equal(f.calls.length, 1, 'provider failures must not trigger a second paid edit')
  assert.notDeepEqual(f.requestBody(), {})
  assert.equal(f.saved.length, 0)
})

test('erase uses the model to reconstruct only the brushed region', async () => {
  const f = await fixture()
  await f.server.eraseRegion('session-1', { source_path: 'source.png', points: [{ x: 0.5, y: 0.5 }], radius: 0.12 })
  assert.equal(f.calls.length, 1)
  const body = f.requestBody() as { prompt?: string; images?: Array<{ file_id?: string }> }
  assert.match(body.prompt ?? '', /associated cast shadow/)
  assert.equal(body.images?.[0]?.file_id, 'file-1')
  const marked = await sharp(f.uploads[0]!).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const markedCenter = (6 * marked.info.width + 6) * marked.info.channels
  assert.deepEqual([...marked.data.subarray(markedCenter, markedCenter + 3)], [255, 0, 255])
  const output = await sharp(f.saved[0]!).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([...output.data.subarray(0, 4)], [100, 120, 140, 255], 'pixels outside the repair mask stay unchanged')
  const center = (6 * output.info.width + 6) * 4
  assert.ok(output.data[center]! > 180 && output.data[center + 1]! < 60, 'the generated repair is composited inside the mask')
  assert.equal(output.data[center + 3], 255, 'erase reconstructs pixels instead of making a transparent hole')
})

test('upscale edits the source with backend image parameters', async () => {
  const f = await fixture()
  await f.server.upscale('session-1', { source_path: 'source.png', prompt: 'Refine the leaf veins' })
  const body = f.requestBody() as { quality?: string; aspect_ratio?: string; prompt?: string; images?: Array<{ file_id?: string }> }
  assert.equal(body.quality, '2K')
  assert.equal(body.aspect_ratio, '1:1')
  assert.equal(body.images?.[0]?.file_id, 'file-1')
  assert.match(body.prompt ?? '', /Preserve every original object/)
  assert.match(body.prompt ?? '', /Refine the leaf veins/)
})

test('repair restores the full image while preserving content and canvas dimensions', async () => {
  const f = await fixture()
  const result = await f.server.repair('session-1', { source_path: 'source.png' })
  const body = f.requestBody() as { quality?: string; prompt?: string; images?: Array<{ file_id?: string }> }
  assert.equal(body.quality, '1K')
  assert.equal(body.images?.[0]?.file_id, 'file-1')
  assert.match(body.prompt ?? '', /enhanced restoration/)
  assert.match(body.prompt ?? '', /compression artifacts, noise, banding, scratches/)
  assert.match(body.prompt ?? '', /exact readable text and spelling/)
  assert.match(body.prompt ?? '', /Do not add, remove, replace, move, duplicate/)
  assert.deepEqual([result.width, result.height], [f.width, f.width])
})

test('repair fills accidental transparent holes while retaining the true transparent background', async () => {
  const sourcePixels = Buffer.alloc(5 * 5 * 4)
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) {
    if (x === 2 && y === 2) continue
    sourcePixels.set([80, 170, 70, 255], (y * 5 + x) * 4)
  }
  const source = await sharp(sourcePixels, { raw: { width: 5, height: 5, channels: 4 } }).png().toBuffer()
  let saved: Buffer | undefined, prompt = ''
  const server = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'grok-imagine-image-2.0' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/repaired.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: backendFetch(async body => {
      prompt = String(body.prompt)
      const hex = prompt.match(/uniform RGB #(\w{6})/)?.[1]
      assert.ok(hex)
      const key = [0, 2, 4].map(index => Number.parseInt(hex.slice(index, index + 2), 16))
      const generatedPixels = Buffer.alloc(5 * 5 * 3)
      for (let pixel = 0; pixel < 25; pixel++) generatedPixels.set(key, pixel * 3)
      for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) generatedPixels.set([80, 170, 70], (y * 5 + x) * 3)
      return sharp(generatedPixels, { raw: { width: 5, height: 5, channels: 3 } }).png().toBuffer()
    }),
  })

  await server.repair('session-1', { source_path: 'source.png' })

  assert.match(prompt, /repair accidental transparent pinholes, mottled gaps/)
  const { data } = await sharp(saved!).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.equal(data[3], 0, 'the exterior remains transparent')
  assert.deepEqual([...data.subarray((2 * 5 + 2) * 4, (2 * 5 + 2) * 4 + 4)], [80, 170, 70, 255], 'the interior hole is reconstructed')
})

test('upscale preserves the source alpha exactly and cannot punch holes or add regions', async () => {
  const sourcePixels = Buffer.alloc(2 * 2 * 4)
  sourcePixels.set([255, 0, 0, 255], 0)
  const source = await sharp(sourcePixels, { raw: { width: 2, height: 2, channels: 4 } }).png().toBuffer()
  const generatedPixels = Buffer.alloc(4 * 4 * 4)
  for (let pixel = 0; pixel < 16; pixel++) generatedPixels.set([0, 255, 0, 255], pixel * 4)
  generatedPixels.set([255, 0, 0, 0], (1 * 4 + 1) * 4)
  generatedPixels.set([255, 0, 0, 255], (3 * 4 + 3) * 4)
  const generated = await sharp(generatedPixels, { raw: { width: 4, height: 4, channels: 4 } }).png().toBuffer()
  let saved: Buffer | undefined, requestBody: Record<string, any> = {}
  const server = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'grok-imagine-image-2.0' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/upscaled.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: backendFetch(() => generated, body => { requestBody = body }),
  })
  await server.upscale('session-1', { source_path: 'source.png' })
  assert.match(String(requestBody.prompt), /do not move, shrink, expand, erase, or cut holes/)
  const { data, info } = await sharp(saved!).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([info.width, info.height], [4, 4])
  assert.equal(data[(0 * 4 + 0) * 4 + 3], 255)
  assert.equal(data[(1 * 4 + 1) * 4 + 3], 255)
  assert.equal(data[(3 * 4 + 3) * 4 + 3], 0)
})
