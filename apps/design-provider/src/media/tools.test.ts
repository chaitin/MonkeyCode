/**
 * [INPUT]: 依赖媒体工具、网关替身和真实图片算法。
 * [OUTPUT]: 验证图片模型查询、生成、编辑、抠图及视频工具契约。
 * [POS]: 媒体工具回归；模型配置响应同时携带只读图片状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import type { VideoModelConfig } from '@monkeyai/protocol'
import { imageProcessing } from './image-processing.ts'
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
  assert.equal(references.maxItems, 30)
  assert.deepEqual(references.items.properties.role.enum, ['first_frame', 'last_frame', 'reference_image', 'reference_audio', 'reference_video'])
  assert.equal(references.items.properties.start_seconds.type, 'number')
  assert.equal(references.items.properties.start_seconds.minimum, 0)
  assert.equal(references.items.properties.require_audio.type, 'boolean')
  const parameters = generate.inputSchema.properties?.parameters as Record<string, any>
  assert.equal(parameters.additionalProperties, false)
  assert.deepEqual(Object.keys(parameters.properties), ['resolution', 'aspect_ratio', 'duration_seconds', 'generate_audio', 'seed'])
  assert.equal(parameters.properties.duration_seconds.maximum, 30)
  assert.ok(parameters.properties.resolution.enum.includes('720P'))
  assert.ok(parameters.properties.resolution.enum.includes('4k'))
  assert.match(generate.description!, /media_get_video_model/)
  assert.match(parameters.properties.generate_audio.description, /false/)
  const query = MEDIA_TOOLS.find(tool => tool.name === 'media_get_video_model')!
  assert.deepEqual(Object.keys(query.inputSchema.properties!), ['model'])
  assert.equal(query.inputSchema.additionalProperties, false)
})

test('internal image configuration queries use session selection without exposing credentials or generating media', async () => {
  const calls: Array<[string, string | undefined]> = []
  const config = { default_quality: '2K', default_aspect_ratio: '16:9' }
  const service = new MediaService({
    resolveModel: (sessionId, modelId) => {
      calls.push([sessionId, modelId])
      if (modelId === 'missing') return null
      return { id: modelId ?? `${sessionId}-image`, protocol: 'monkeyai_image', model: 'provider-image', baseUrl: 'https://gateway.test/v1', apiKey: 'private-key', headers: { Authorization: 'secret' }, ...(modelId === 'legacy' ? {} : { config }) }
    },
    readSource: () => { throw new Error('must not read sources') },
    saveArtifact: () => { throw new Error('must not save artifacts') },
    fetch: async () => { throw new Error('must not generate media') },
  })
  assert.deepEqual(await service.getImageModel('a'), { model: 'a-image', image_config: config, features: { imageProcessing: imageProcessing.snapshot() } })
  assert.equal((await service.getImageModel('b')).model, 'b-image')
  const explicit = await service.getImageModel('a', 'chosen')
  assert.deepEqual(explicit, { model: 'chosen', image_config: config, features: { imageProcessing: imageProcessing.snapshot() } })
  assert.doesNotMatch(JSON.stringify(explicit), /private-key|Authorization|apiKey|baseUrl/)
  assert.deepEqual(calls, [['a', undefined], ['b', undefined], ['a', 'chosen']])
  assert.equal((await service.getImageModel('a', 'legacy')).image_config, null)
  await assert.rejects(service.getImageModel('a', 'missing'), /media_model_not_configured/)
  assert.equal(MEDIA_TOOLS.some(tool => tool.name === 'media_get_image_model'), true, 'Agent 可以在比例提问前查询当前所选图片模型')
})

test('video capability queries resolve the session default or explicit model without exposing credentials or performing media work', async () => {
  const calls: Array<[string, string | undefined]> = []
  const config: VideoModelConfig = { modes: ['text_to_video'], params: [{ name: 'duration_seconds', type: 'integer', min: 4, max: 12 }], defaults: { text_to_video: { duration_seconds: 5 } }, param_rules: [], references: [], reference_modes: [], prompt_max_characters: 2000, prompt_required_when: [{ modes: ['text_to_video'] }] }
  const service = new MediaService({
    resolveModel: () => { throw new Error('must not resolve an image model') },
    resolveVideoModel: (sessionId, modelId) => {
      calls.push([sessionId, modelId])
      if (sessionId === 'unconfigured' || modelId !== undefined && ['missing', 'default', '/', 'agnes'].includes(modelId)) return null
      return { id: modelId ?? `${sessionId}-default`, protocol: 'monkeyai_video', model: 'agnes-video-2.5@resource', baseUrl: 'https://gateway.test/v1', apiKey: 'private-key', headers: { Authorization: 'secret' }, ...(modelId === 'legacy' ? {} : { config }) }
    },
    readSource: () => { throw new Error('must not read sources') },
    saveArtifact: () => { throw new Error('must not save artifacts') },
    fetch: async () => { throw new Error('must not call a media gateway') },
  })
  const handle = mediaTools({ media: service, session: headers => String(headers['x-monkeyai-session-id']) })
  const query = (session: string, args: Record<string, unknown> = {}) => handle('media_get_video_model', args, { headers: { 'x-monkeyai-session-id': session }, signal: new AbortController().signal, progress: async () => {} })
  assert.equal((await query('a')).structuredContent?.model, 'a-default')
  assert.equal((await query('b')).structuredContent?.model, 'b-default')
  const explicit = await query('a', { model: 'chosen' })
  assert.deepEqual(explicit.structuredContent, { model: 'chosen', provider_model: 'agnes-video-2.5@resource', video_config: config })
  assert.doesNotMatch(JSON.stringify(explicit), /private-key|Authorization|apiKey|baseUrl/)
  assert.deepEqual(calls, [['a', undefined], ['b', undefined], ['a', 'chosen']])
  assert.equal((await query('a', { model: 'legacy' })).structuredContent?.video_config, null)
  for (const model of ['missing', 'default', '/', 'agnes']) {
    const rejected = await query('a', { model })
    assert.equal(rejected.isError, true)
    assert.equal(rejected.structuredContent?.error, 'media_video_model_resolution_failed')
    assert.equal(rejected.structuredContent?.model, model)
    assert.equal(rejected.structuredContent?.submitted, false)
    assert.match(String(rejected.structuredContent?.guidance), /省略 model/)
    assert.doesNotMatch(JSON.stringify(rejected), /media_video_model_not_configured|private-key|Authorization|apiKey|baseUrl/)
    assert.deepEqual(calls.at(-1), ['a', model], 'an invalid explicit ID must never fall back to the default')
  }
  const unconfigured = await query('unconfigured')
  assert.equal(unconfigured.isError, true)
  assert.match(JSON.stringify(unconfigured), /media_video_model_not_configured/)
  assert.equal((await query('a', { model: '' })).isError, true)
  assert.equal((await query('a', { model: null })).isError, true)
  assert.equal((await query('a', { model: 1 })).isError, true)
  assert.equal((await query('a', { prompt: 'not a generation' })).isError, true)
  assert.equal((await query('a', { anchor_node_id: 'node' })).isError, true)
})

test('verbatim user-prompt tool sends session-owned text to the image provider', async t => {
  const f = await fixture()
  const original = '极简猴子头像 Logo，纯黑背景；白色圆环大眼，黑色圆瞳。'
  const logs: string[] = []
  const handle = mediaTools({ media: f.server, session: headers => String(headers['x-monkeyai-session-id']), userPrompt: async sessionId => sessionId === 'session-1' ? original : '另一会话原文', imagePrompt: async () => { throw new Error('逐字 Logo 不追加风格') }, log: line => logs.push(line) })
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

test('ordinary image generation appends session style to the actual provider request only', async () => {
  const f = await fixture()
  const handle = mediaTools({ media: f.server, session: () => 'session-1',
    imagePrompt: async (sessionId, prompt) => {
      assert.equal(sessionId, 'session-1')
      return prompt + '\n\nSelected visual style: Black and white film\nVisible film grain.'
    },
  })
  const args = { prompt: '窗边的猫', parameters: { aspect_ratio: '1:1' } }
  const context = { headers: {}, signal: new AbortController().signal, progress: async () => {} }
  assert.notEqual((await handle('media_generate_image', args, context)).isError, true)
  assert.equal(f.requestBody().prompt, args.prompt + '\n\nSelected visual style: Black and white film\nVisible film grain.')
  assert.equal(args.prompt, '窗边的猫', '不得回写聊天记录或修改基础提示词')
  const calls = f.calls.length
  for (const prompt of ['', '   ', 42]) {
    assert.equal((await handle('media_generate_image', { prompt }, context)).isError, true)
  }
  assert.equal(f.calls.length, calls, '风格不能把空白或无效主体变成可付费生成的请求')
  assert.equal((await handle('media_generate_image', { prompt: 'a'.repeat(20_000) }, context)).isError, true)
  assert.equal(f.calls.length, calls, '追加后超长在本地拒绝，不截断或提交')
  assert.equal(f.requestBody().aspect_ratio, '1:1')
  assert.notEqual((await handle('media_edit_image', { source_path: 'source.png', prompt: '保留原画风' }, context)).isError, true)
  assert.equal(f.requestBody().prompt, '保留原画风', '图片编辑不自动叠加全局风格')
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

for (const existing of [false, true]) {
  test(`remove background cleans blue spill from ${existing ? 'an existing cutout locally' : 'a native-alpha model output in one generation'}`, async () => {
    const width = 64, height = 64, pixels = Buffer.alloc(width * height * 4)
    for (let pixel = 0; pixel < width * height; pixel++) pixels.set([0, 0, 255, 0], pixel * 4)
    for (let y = 10; y < 54; y++) for (let x = 10; x < 54; x++) pixels.set([84, 80, 225, 128], (y * width + x) * 4)
    for (let y = 11; y < 53; y++) for (let x = 11; x < 53; x++) pixels.set([210, 200, 180, 255], (y * width + x) * 4)
    const cutout = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
    const source = existing ? cutout : await sharp({ create: { width, height, channels: 3, background: '#708090' } }).png().toBuffer()
    let calls = 0, saved: Buffer | undefined
    const service = new MediaService({
      resolveModel: () => { assert.equal(existing, false, '已有透明图应在本地清理，不额外付费生图'); return { id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' } },
      readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
      saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/despilled.png', mimeType: input.mimeType, size: input.data.length } },
      fetch: backendFetch(() => { calls++; return cutout }),
    })
    await service.removeBackground('session-1', { source_path: 'source.png' })
    assert.equal(calls, existing ? 0 : 1)
    const rgba = await sharp(saved!).ensureAlpha().raw().toBuffer()
    const edge = (32 * width + 10) * 4
    assert.deepEqual([...rgba.subarray(edge, edge + 4)], [210, 200, 180, 128])
    assert.deepEqual(await sharp(saved!).extractChannel('alpha').raw().toBuffer(), await sharp(cutout).extractChannel('alpha').raw().toBuffer())
  })
}

for (const route of ['local', 'native', 'chroma', 'white'] as const) {
  test(`remove background applies the shared edge finishing step to the ${route} route`, async () => {
    const width = 64, height = 64, foreground = [210, 200, 180]
    const native = route === 'local' || route === 'native'
    const render = async (key: number[]) => {
      const pixels = Buffer.alloc(width * height * 4)
      for (let pixel = 0; pixel < width * height; pixel++) pixels.set([...key, native ? 0 : 255], pixel * 4)
      for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) pixels.set([...foreground, 255], (y * width + x) * 4)
      const mixed = foreground.map((value, channel) => Math.round(value * 100 / 255 + key[channel]! * 155 / 255))
      for (let x = 10; x < 54; x++) pixels.set(native ? [...foreground, 100] : [...mixed, 255], (8 * width + x) * 4)
      pixels.set([...foreground, 255], (8 * width + 24) * 4)
      if (native) pixels.set([230, 255, 215, 100], (8 * width + 40) * 4)
      return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
    }
    const source = route === 'local' ? await render([0, 0, 255]) : await sharp({ create: { width, height, channels: 3, background: '#708090' } }).png().toBuffer()
    let calls = 0, saved: Buffer | undefined
    const service = new MediaService({
      resolveModel: () => { assert.notEqual(route, 'local'); return { id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' } },
      readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
      saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/finished.png', mimeType: input.mimeType, size: input.data.length } },
      fetch: backendFetch(body => {
        calls++
        const key = Number.parseInt(String(body.prompt).match(/#[0-9A-F]{6}/i)![0].slice(1), 16)
        return render(route === 'white' ? [255, 255, 255] : native ? [0, 0, 255] : [(key >> 16) & 255, (key >> 8) & 255, key & 255])
      }),
    })
    await service.removeBackground('session-1', { source_path: 'source.png' })
    assert.equal(calls, route === 'local' ? 0 : 1, '边缘精修不增加生图次数')
    const rgba = await sharp(saved!).ensureAlpha().raw().toBuffer()
    assert.ok(Math.abs(rgba[(8 * width + 24) * 4 + 3]! - 100) <= 3, '孤立不透明亮点应由保存前的统一后处理修正')
    const edge = (8 * width + 40) * 4
    if (native) assert.ok(rgba[edge + 1]! <= rgba[edge]!, '半透明黄绿色过冲应被清理')
    assert.deepEqual([...rgba.subarray((32 * width + 32) * 4, (32 * width + 32) * 4 + 4)], [...foreground, 255])
  })
}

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

for (const output of ['native-alpha', 'white-background', 'invalid-native-alpha'] as const) {
  test(`remove background reuses ${output} output without an extra paid edit`, async () => {
    const width = 40, height = 40
    const sourcePixels = Buffer.alloc(width * height * 3)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) sourcePixels.set([10 + x * 3, 15 + y * 2, 35 + x], (y * width + x) * 3)
    const source = await sharp(sourcePixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
    let calls = 0, saved: Buffer | undefined
    const service = new MediaService({
      resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
      readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
      saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/reused.png', mimeType: input.mimeType, size: input.data.length } },
      fetch: backendFetch(body => {
        calls++
        const hex = String(body.prompt).match(/#[0-9A-F]{6}/i)![0]
        const key = Number.parseInt(hex.slice(1), 16)
        const pixels = Buffer.alloc(width * height * 4)
        for (let pixel = 0; pixel < width * height; pixel++) {
          pixels.set(output === 'white-background' ? [255, 255, 255, 255] : output === 'native-alpha' ? [0, 0, 0, 0] : [(key >> 16) & 255, (key >> 8) & 255, key & 255, pixel % 2 ? 64 : 0], pixel * 4)
        }
        for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) pixels.set([170, 175, 185, output === 'invalid-native-alpha' ? y % 2 ? 64 : 0 : 255], (y * width + x) * 4)
        return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
      }),
    })
    await service.removeBackground('session-1', { source_path: 'source.png', prompt: '只要耳机' })
    assert.equal(calls, 1, '合格结果应复用，不再请求白底兜底')
    const alpha = await sharp(saved!).ensureAlpha().extractChannel('alpha').raw().toBuffer()
    assert.equal(alpha[0], 0)
    assert.equal(alpha[20 * width + 20], 255)
    assert.equal(alpha[21 * width + 20], 255, '异常条纹透明度应由色键重建')
  })
}

test('remove background returns a visible native-alpha result even when mask artifacts remain after retry', async () => {
  const width = 40, height = 40, sourcePixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) sourcePixels.set([10 + x * 3, 15 + y * 2, 35 + x], (y * width + x) * 3)
  const source = await sharp(sourcePixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) pixels.set([170, 175, 185, 255], (y * width + x) * 4)
  for (const y of [34, 36, 38]) for (let x = 0; x < width; x++) pixels.set([170, 175, 185, 255], (y * width + x) * 4)
  const generated = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
  let calls = 0, saves = 0, saved: Buffer | undefined
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: (_sessionId, input) => { saves++; saved = input.data; return { sourcePath: '.monkeyai/media/generated/partial.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: backendFetch(async () => { calls++; return generated }),
  })
  const result = await service.removeBackground('session-1', { source_path: 'source.png', prompt: '只要耳机' })
  assert.equal(calls, 2, '质量不合格仍尝试改善，但不增加生成次数上限')
  assert.equal(saves, 1)
  assert.ok('cutout_quality' in result && result.cutout_quality === 'best_effort')
  assert.deepEqual(await sharp(saved!).ensureAlpha().raw().toBuffer(), pixels, '保留带瑕疵的透明主体，不因条纹质量校验直接报错')
})

for (const output of ['chroma', 'white', 'native-alpha'] as const) {
  test(`remove background accepts an edge-touching ${output} subject without another paid generation`, async () => {
    const width = 40, height = 40, sourcePixels = Buffer.alloc(width * height * 3)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) sourcePixels.set([20 + x * 3, 30 + y * 2, 45 + x], (y * width + x) * 3)
    const source = await sharp(sourcePixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
    let calls = 0, saved: Buffer | undefined
    const service = new MediaService({
      resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
      readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
      saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/tight.png', mimeType: input.mimeType, size: input.data.length } },
      fetch: backendFetch(body => {
        calls++
        const key = Number.parseInt(String(body.prompt).match(/#[0-9A-F]{6}/i)![0].slice(1), 16)
        const background = output === 'white' ? [255, 255, 255, 255] : output === 'native-alpha' ? [0, 0, 0, 0] : [(key >> 16) & 255, (key >> 8) & 255, key & 255, 255]
        const pixels = Buffer.alloc(width * height * 4)
        for (let pixel = 0; pixel < width * height; pixel++) pixels.set(background, pixel * 4)
        for (let y = 4; y < height; y++) for (let x = 0; x < width; x++) pixels.set([60, 80, 100, 255], (y * width + x) * 4)
        return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
      }),
    })
    await service.removeBackground('session-1', { source_path: 'source.png' })
    assert.equal(calls, 1, '贴边主体不应误判并触发第二次付费生成')
    const rgba = await sharp(saved!).ensureAlpha().raw().toBuffer()
    assert.equal(rgba[3], 0)
    assert.deepEqual([...rgba.subarray((39 * width + 39) * 4)], [60, 80, 100, 255])
  })
}

test('remove background corrects model-generated mixed edges before saving', async () => {
  const width = 40, height = 40, sourcePixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) sourcePixels.set([20 + x * 3, 30 + y * 2, 45 + x], (y * width + x) * 3)
  const source = await sharp(sourcePixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  let calls = 0, saved: Buffer | undefined
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/clean-edge.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: backendFetch(body => {
      calls++
      const value = Number.parseInt(String(body.prompt).match(/#[0-9A-F]{6}/i)![0].slice(1), 16)
      const key = [(value >> 16) & 255, (value >> 8) & 255, value & 255]
      const foreground = [60, 80, 100], pixels = Buffer.alloc(width * height * 3)
      for (let pixel = 0; pixel < width * height; pixel++) pixels.set(key, pixel * 3)
      const mixed = foreground.map((channel, index) => Math.round((channel + key[index]!) / 2))
      for (let y = 9; y < 31; y++) for (let x = 9; x < 31; x++) pixels.set(mixed, (y * width + x) * 3)
      for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) pixels.set(foreground, (y * width + x) * 3)
      return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
    }),
  })
  await service.removeBackground('session-1', { source_path: 'source.png' })
  assert.equal(calls, 1)
  const rgba = await sharp(saved!).ensureAlpha().raw().toBuffer()
  const edge = (20 * width + 9) * 4
  assert.ok(Math.abs(rgba[edge + 3]! - 128) <= 2)
  for (const [channel, expected] of [60, 80, 100].entries()) assert.ok(Math.abs(rgba[edge + channel]! - expected) <= 3)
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

test('remove background preserves the source with a warning when no generated result can be separated', async () => {
  const source = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#708090' } }).png().toBuffer()
  const notIsolated = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#204080' } }).png().toBuffer()
  let calls = 0, saved: Buffer | undefined
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/retained.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: backendFetch(() => { calls++; return notIsolated }),
  })
  const result = await service.removeBackground('session-1', { source_path: 'source.png' })
  assert.equal(calls, 2)
  assert.ok('cutout_quality' in result && result.cutout_quality === 'best_effort')
  assert.ok('warning' in result && result.warning.includes('保留原图'))
  assert.deepEqual(await sharp(saved!).ensureAlpha().raw().toBuffer(), await sharp(source).ensureAlpha().raw().toBuffer())
})

for (const output of ['tiny-native-subject', 'tiny-background', 'empty-generated'] as const) {
  test(`remove background returns a visible result for ${output} instead of a quality error`, async () => {
    const width = 100, height = 100, sourcePixels = Buffer.alloc(width * height * 3)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) sourcePixels.set([20 + x, 30 + y, 80], (y * width + x) * 3)
    const source = await sharp(sourcePixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
    let calls = 0, saved: Buffer | undefined
    const service = new MediaService({
      resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
      readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
      saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/best-effort.png', mimeType: input.mimeType, size: input.data.length } },
      fetch: backendFetch(() => {
        calls++
        const pixels = Buffer.alloc(width * height * 4)
        if (output === 'tiny-native-subject') pixels.set([60, 80, 100, 64], (50 * width + 50) * 4)
        if (output === 'tiny-background') {
          for (let pixel = 0; pixel < width * height; pixel++) pixels.set([60, 80, 100, 255], pixel * 4)
          pixels.set([255, 255, 255, 255], 0)
        }
        return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
      }),
    })
    const result = await service.removeBackground('session-1', { source_path: 'source.png' })
    assert.equal(calls, 2)
    assert.ok('cutout_quality' in result && result.cutout_quality === 'best_effort')
    const rgba = await sharp(saved!).ensureAlpha().raw().toBuffer()
    assert.ok(rgba.some((value, index) => index % 4 === 3 && value > 8), '不能用一张全透明图替代报错')
    if (output === 'tiny-native-subject') assert.deepEqual([...rgba.subarray((50 * width + 50) * 4, (50 * width + 50) * 4 + 4)], [60, 80, 100, 64])
    if (output === 'tiny-background') { assert.equal(rgba[3], 0); assert.equal(rgba[(50 * width + 50) * 4 + 3], 255) }
  })
}

test('remove background keeps an earlier visible cutout when the final generation is empty', async () => {
  const width = 40, height = 40, sourcePixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) sourcePixels.set([20 + x * 3, 30 + y * 2, 80], (y * width + x) * 3)
  const source = await sharp(sourcePixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const firstPixels = Buffer.alloc(width * height * 4)
  for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) firstPixels.set([60, 80, 100, 255], (y * width + x) * 4)
  for (const y of [34, 36, 38]) for (let x = 0; x < width; x++) firstPixels.set([60, 80, 100, 255], (y * width + x) * 4)
  let calls = 0, saved: Buffer | undefined
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/earlier.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: backendFetch(() => sharp(++calls === 1 ? firstPixels : Buffer.alloc(width * height * 4), { raw: { width, height, channels: 4 } }).png().toBuffer()),
  })
  await service.removeBackground('session-1', { source_path: 'source.png' })
  assert.equal(calls, 2)
  assert.deepEqual(await sharp(saved!).ensureAlpha().raw().toBuffer(), firstPixels)
})

for (const degraded of [false, true]) {
  test(`remove background propagates ${degraded ? 'best-effort' : 'normal'} save errors without requesting more images`, async () => {
    const width = 40, height = 40, source = await sharp({ create: { width, height, channels: 3, background: '#708090' } }).png().toBuffer()
    let calls = 0, saves = 0
    const failure = new Error('disk_write_failed')
    const service = new MediaService({
      resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
      readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
      saveArtifact: () => { saves++; throw failure },
      fetch: backendFetch(body => {
        calls++
        const value = Number.parseInt(String(body.prompt).match(/#[0-9A-F]{6}/i)?.[0].slice(1) ?? '00ff00', 16)
        const pixels = Buffer.alloc(width * height * 3)
        for (let pixel = 0; pixel < width * height; pixel++) pixels.set(degraded ? [20, 40, 80] : [(value >> 16) & 255, (value >> 8) & 255, value & 255], pixel * 3)
        if (!degraded) for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) pixels.set([60, 80, 100], (y * width + x) * 3)
        return sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
      }),
    })
    await assert.rejects(service.removeBackground('session-1', { source_path: 'source.png' }), error => error === failure)
    assert.equal(calls, degraded ? 2 : 1)
    assert.equal(saves, 1)
  })
}

test('remove background does not hide a provider error during the white retry', async () => {
  const width = 40, height = 40
  const source = await sharp({ create: { width, height, channels: 3, background: '#708090' } }).png().toBuffer()
  const notIsolated = await sharp({ create: { width, height, channels: 3, background: '#204080' } }).png().toBuffer()
  let calls = 0, saves = 0
  const baseFetch = backendFetch(() => notIsolated)
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: () => { saves++; throw new Error('provider failure must not be saved as success') },
    fetch: (input, init) => {
      if (String(input).endsWith('/images/edits') && ++calls === 2) return Promise.resolve(Response.json({ error: { message: 'quota_exceeded' } }, { status: 400 }))
      return baseFetch(input, init)
    },
  })
  await assert.rejects(service.removeBackground('session-1', { source_path: 'source.png' }), /quota_exceeded/)
  assert.equal(calls, 2)
  assert.equal(saves, 0)
})

test('remove background does not treat corrupt generated bytes as a quality fallback', async () => {
  const source = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#708090' } }).png().toBuffer()
  let calls = 0, saves = 0
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: () => { saves++; throw new Error('corrupt image must not be saved') },
    fetch: backendFetch(() => { calls++; return Buffer.from('not-an-image') }),
  })
  await assert.rejects(service.removeBackground('session-1', { source_path: 'source.png' }), /invalid_generated_image|unsupported image format/i)
  assert.equal(calls, 1)
  assert.equal(saves, 0)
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

for (const output of ['chroma', 'native-alpha', 'invalid-native-alpha'] as const) {
  test(`transparent repair cleans ${output} edges and finishes the matte in one model call`, async () => {
    const width = 64, height = 64, foreground = [210, 200, 180], detail = [20, 180, 30]
    const sourcePixels = Buffer.alloc(width * height * 4)
    for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) sourcePixels.set([...foreground, 255], (y * width + x) * 4)
    sourcePixels.set([...detail, 255], (32 * width + 32) * 4)
    const source = await sharp(sourcePixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
    let calls = 0, saved: Buffer | undefined
    const service = new MediaService({
      resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
      readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
      saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/repaired-edge.png', mimeType: input.mimeType, size: input.data.length } },
      fetch: backendFetch(body => {
        calls++
        const value = Number.parseInt(String(body.prompt).match(/uniform RGB #([0-9A-F]{6})/i)![1], 16)
        const key = output === 'native-alpha' ? [0, 0, 255] : [(value >> 16) & 255, (value >> 8) & 255, value & 255]
        const pixels = Buffer.alloc(width * height * 4)
        for (let pixel = 0; pixel < width * height; pixel++) pixels.set([...key, output === 'native-alpha' ? 0 : output === 'invalid-native-alpha' ? pixel % 2 ? 64 : 0 : 255], pixel * 4)
        for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) pixels.set([...foreground, output === 'invalid-native-alpha' ? y % 2 ? 64 : 0 : 255], (y * width + x) * 4)
        const mixed = foreground.map((channel, index) => Math.round(channel * 100 / 255 + key[index]! * 155 / 255))
        for (let x = 10; x < 54; x++) pixels.set([...mixed, output === 'native-alpha' ? 100 : output === 'invalid-native-alpha' ? 64 : 255], (8 * width + x) * 4)
        pixels.set([...foreground, output === 'invalid-native-alpha' ? 64 : 255], (8 * width + 24) * 4)
        pixels.set([...detail, output === 'invalid-native-alpha' ? 64 : 255], (32 * width + 32) * 4)
        if (output === 'native-alpha') pixels.set([230, 255, 215, 100], (8 * width + 40) * 4)
        return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
      }),
    })
    const result = await service.repair('session-1', { source_path: 'source.png' })
    assert.equal(calls, 1, '补边缘处理不能增加修复生图次数')
    assert.deepEqual([result.width, result.height], [width, height])
    const rgba = await sharp(saved!).ensureAlpha().raw().toBuffer()
    assert.equal(rgba[3], 0)
    assert.deepEqual([...rgba.subarray((32 * width + 32) * 4, (32 * width + 32) * 4 + 4)], [...detail, 255], '真实绿色细节保留，异常原生Alpha由色键重建')
    const edge = (8 * width + 16) * 4
    for (let channel = 0; channel < 3; channel++) assert.ok(Math.abs(rgba[edge + channel]! - foreground[channel]!) <= 3, '临时色键不能残留在半透明轮廓上')
    assert.ok(Math.abs(rgba[edge + 3]! - 100) <= 3)
    assert.ok(Math.abs(rgba[(8 * width + 24) * 4 + 3]! - 100) <= 3, '修复后也必须经过统一Alpha孤立亮点精修')
    if (output === 'native-alpha') assert.ok(rgba[(8 * width + 40) * 4 + 1]! <= rgba[(8 * width + 40) * 4]!, '原生透明修复输出也要清理黄绿过冲')
  })
}

test('opaque repair does not apply cutout edge processing to the model result', async () => {
  const width = 64, height = 64
  const source = await sharp({ create: { width, height, channels: 3, background: '#708090' } }).png().toBuffer()
  const pixels = Buffer.alloc(width * height * 4)
  for (let pixel = 0; pixel < width * height; pixel++) pixels.set([0, 0, 255, 0], pixel * 4)
  for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) pixels.set([210, 200, 180, 255], (y * width + x) * 4)
  for (let x = 10; x < 54; x++) pixels.set([230, 255, 215, 100], (8 * width + x) * 4)
  pixels.set([210, 200, 180, 255], (8 * width + 24) * 4)
  const generated = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
  let calls = 0, saved: Buffer | undefined
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: (_sessionId, input) => { saved = input.data; return { sourcePath: '.monkeyai/media/generated/opaque-repair.png', mimeType: input.mimeType, size: input.data.length } },
    fetch: backendFetch(body => { calls++; assert.doesNotMatch(String(body.prompt), /uniform RGB/); return generated }),
  })
  await service.repair('session-1', { source_path: 'source.png' })
  assert.equal(calls, 1)
  assert.deepEqual(await sharp(saved!).ensureAlpha().raw().toBuffer(), pixels, '不透明原图仍沿用原修复处理，不误套抠图后处理')
})

test('repair still propagates provider rejection without a paid retry', async () => {
  const f = await fixture(400)
  await assert.rejects(f.server.repair('session-1', { source_path: 'source.png' }), /reference image unsupported by provider/)
  assert.equal(f.calls.length, 1)
  assert.equal(f.saved.length, 0)
})

test('transparent repair propagates save failures without another model call', async () => {
  const width = 16, height = 16, pixels = Buffer.alloc(width * height * 4)
  for (let y = 4; y < 12; y++) for (let x = 4; x < 12; x++) pixels.set([210, 200, 180, 255], (y * width + x) * 4)
  const source = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer()
  let calls = 0, saves = 0
  const failure = new Error('disk_write_failed')
  const service = new MediaService({
    resolveModel: () => ({ id: 'media-1', protocol: 'monkeyai_image', baseUrl: 'https://gateway.test/v1', apiKey: 'secret', model: 'image-model' }),
    readSource: () => ({ data: source, mimeType: 'image/png', sourcePath: 'source.png' }),
    saveArtifact: () => { saves++; throw failure },
    fetch: backendFetch(() => { calls++; return source }),
  })
  await assert.rejects(service.repair('session-1', { source_path: 'source.png' }), error => error === failure)
  assert.equal(calls, 1)
  assert.equal(saves, 1)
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
