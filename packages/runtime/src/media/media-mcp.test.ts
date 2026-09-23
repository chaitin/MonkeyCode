import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { MediaService } from './media-service.ts'
import { MediaMcpServer } from './media-mcp.ts'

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

function backendFetch(output: (body: Record<string, any>) => Buffer | Promise<Buffer>, onBody?: (body: Record<string, any>) => void): typeof fetch {
  let generated: Buffer = Buffer.alloc(0)
  return async (input, init) => {
    const url = String(input)
    if (url.endsWith('/images/inputs')) return Response.json({ file_id: 'file-1' }, { status: 201 })
    if (url.endsWith('/images/edits') || url.endsWith('/images/generations')) {
      const body = JSON.parse(String(init?.body)) as Record<string, any>
      onBody?.(body)
      generated = await output(body)
      return Response.json({ id: 'task-1', status: 'succeeded', outputs: [{ url: '/v1/images/outputs/result.png', mime_type: 'image/png' }] }, { status: 202 })
    }
    return new Response(generated, { headers: { 'content-type': 'image/png' } })
  }
}

test('verbatim user-prompt tool sends session-owned text to the image provider', async t => {
  const f = await fixture()
  const original = '极简猴子头像 Logo，纯黑背景；白色圆环大眼，黑色圆瞳。'
  const logs: string[] = []
  const server = new MediaMcpServer(f.server, sessionId => sessionId === 'session-1' ? original : '另一会话原文', line => logs.push(line))
  t.after(() => server.close())
  const config = await server.configuration('session-1')
  const call = async (args: Record<string, unknown>) => {
    const response = await fetch(config.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'media_generate_user_prompt', arguments: args } }) })
    return (await response.json()) as { result: { isError?: boolean; content?: Array<{ text: string }> } }
  }
  const generated = await call({ parameters: { ratio: '1:1' } })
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

test('remove background uses the backend image edit capability', async () => {
  const f = await fixture()
  const result = await f.server.removeBackground('session-1', { source_path: 'source.png' })
  const body = f.requestBody() as { images?: Array<{ file_id?: string }> }
  assert.equal(body.images?.[0]?.file_id, 'file-1')
  assert.equal(result.mime_type, 'image/png')
  const rgba = await sharp(f.saved[0]!).ensureAlpha().raw().toBuffer()
  assert.equal(rgba[(1 * f.width + 1) * 4 + 3], 0)
  assert.equal(rgba[(5 * f.width + 5) * 4 + 3], 255)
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
