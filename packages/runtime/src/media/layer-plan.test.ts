import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { identifyLayers, parseLayers } from './layer-plan.ts'
import { extractBoundedSubject, extractMaskedLayer } from './layer-mask.ts'
import type { EngineModelConfig } from '../engines/types.ts'

const layers = [{ name: '花朵', description: '中央花朵，不含右侧瓢虫', kind: 'object' }]
for (const type of ['openai-chat', 'openai-responses', 'anthropic'] as const) {
  test(`element identification supports ${type} and sends image content`, async () => {
    const data = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer()
    const config: EngineModelConfig = { name: 'vision', type, base_url: 'https://vision.test/v1', api_key: 'secret', model: 'vision', supports_images: true }
    const result = await identifyLayers(config, { data, mimeType: 'image/png' }, async (url, init) => {
      const request = JSON.parse(String(init?.body))
      assert.equal(request.model, 'vision')
      assert.match(JSON.stringify(request), /image/)
      assert.match(JSON.stringify(request), /one domain-independent decision rule/)
      assert.match(JSON.stringify(request), /select, move, hide, or style as one unit/)
      assert.match(String(url), new RegExp(type === 'anthropic' ? '/messages$' : type === 'openai-responses' ? '/responses$' : '/chat/completions$'))
      const text = '```json\n' + JSON.stringify({ layers }) + '\n```'
      return Response.json(type === 'anthropic' ? { content: [{ type: 'text', text }] } : type === 'openai-responses' ? { output: [{ content: [{ type: 'output_text', text }] }] } : { choices: [{ message: { content: text } }] })
    })
    assert.deepEqual(result, layers)
    await assert.rejects(identifyLayers({ ...config, supports_images: false }, { data, mimeType: 'image/png' }), /不支持图片识别/)
    await assert.rejects(identifyLayers(config, { data, mimeType: 'image/png' }, async () => Response.json({})), /未返回有效清单/)
  })
}

test('element identification recovers JSON wrapped in reasoning and retries malformed output once', async () => {
  const data = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer()
  const config: EngineModelConfig = { name: 'vision', type: 'openai-chat', base_url: 'https://vision.test/v1', api_key: 'secret', model: 'vision', supports_images: true }
  let calls = 0
  const result = await identifyLayers(config, { data, mimeType: 'image/png' }, async () => Response.json({ choices: [{ message: { content: ++calls === 1 ? 'not json' : `<think>done</think>\nResult:\n\`\`\`json\n${JSON.stringify({ layers })}\n\`\`\`` } }] }))
  assert.equal(calls, 3)
  assert.deepEqual(result, layers)
})

test('automatic planning removes redundant standalone small-object shadows', async () => {
  const data = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).png().toBuffer()
  const config: EngineModelConfig = { name: 'vision', type: 'openai-chat', base_url: 'https://vision.test/v1', api_key: 'secret', model: 'vision', supports_images: true }
  const planned = [...layers, { name: '瓢虫阴影', description: '瓢虫下方投影', kind: 'effect' }]
  const result = await identifyLayers(config, { data, mimeType: 'image/png' }, async () => Response.json({ choices: [{ message: { content: JSON.stringify({ layers: planned }) } }] }))
  assert.deepEqual(result, layers)
})

test('automatic planning removes duplicate instances with the same identity and bounds', async () => {
  const data = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).png().toBuffer()
  const config: EngineModelConfig = { name: 'vision', type: 'openai-chat', base_url: 'https://vision.test/v1', api_key: 'secret', model: 'vision', supports_images: true }
  const planned = [
    { name: '瓢虫1', description: '花朵右侧的瓢虫', kind: 'object', bounds: { x: 0.7, y: 0.35, width: 0.1, height: 0.15 } },
    { name: '瓢虫2', description: '同一只瓢虫', kind: 'object', bounds: { x: 0.705, y: 0.35, width: 0.1, height: 0.15 } },
  ]
  const result = await identifyLayers(config, { data, mimeType: 'image/png' }, async () => Response.json({ choices: [{ message: { content: JSON.stringify({ layers: planned }) } }] }))
  assert.equal(result.length, 1)
  assert.equal(result[0]?.name, '瓢虫1')
})

test('semantic review merges structural parts before layer generation', async () => {
  const data = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).png().toBuffer()
  const config: EngineModelConfig = { name: 'vision', type: 'openai-chat', base_url: 'https://vision.test/v1', api_key: 'secret', model: 'vision', supports_images: true }
  const draft = [
    { name: '花盘', description: '花盘，排除茎叶和瓢虫', kind: 'object', bounds: { x: 0.1, y: 0.1, width: 0.8, height: 0.65 } },
    { name: '茎叶', description: '同一植物的茎和叶', kind: 'object', bounds: { x: 0.35, y: 0.65, width: 0.3, height: 0.35 } },
    { name: '瓢虫', description: '独立瓢虫', kind: 'object', bounds: { x: 0.75, y: 0.4, width: 0.08, height: 0.08 } },
  ]
  const reviewed = [
    { name: '完整植物', description: '完整植物主体，包含花盘、茎和叶，排除瓢虫', kind: 'object', bounds: { x: 0.1, y: 0.1, width: 0.8, height: 0.9 } },
    draft[2],
  ]
  let calls = 0
  const result = await identifyLayers(config, { data, mimeType: 'image/png' }, async (_input, init) => {
    const request = JSON.parse(String(init?.body))
    if (++calls === 2) assert.match(JSON.stringify(request), /Prefer fewer reliable layers/)
    return Response.json({ choices: [{ message: { content: JSON.stringify({ layers: calls === 1 ? draft : reviewed }) } }] })
  })
  assert.equal(calls, 2)
  assert.deepEqual(result.map(layer => layer.name), ['完整植物', '瓢虫'])
})

test('layer plans reject empty, duplicate, excessive, and malformed elements', () => {
  const ten = Array.from({ length: 10 }, (_, index) => ({ ...layers[0], name: `元素${index}` }))
  assert.equal(parseLayers(ten).length, 10)
  const parsedBounds = parseLayers([{ name: '瓢虫', kind: 'object', description: '位于 (0.7, 0.4) 到 (0.8, 0.6)' }])[0]?.bounds
  assert.ok(parsedBounds)
  assert.deepEqual([parsedBounds.x, parsedBounds.y], [0.7, 0.4])
  assert.ok(Math.abs(parsedBounds.width - 0.1) < 1e-9 && Math.abs(parsedBounds.height - 0.2) < 1e-9)
  for (const value of [[], [...layers, ...layers], [...ten, { ...layers[0], name: '额外元素' }], [{ name: 'x', kind: 'unknown', description: 'x' }]]) assert.throws(() => parseLayers(value))
})

test('bounded fallback extracts an obvious red subject from a yellow crop', async () => {
  const width = 100, height = 80
  const data = Buffer.alloc(width * height * 3)
  for (let i = 0; i < width * height; i++) data.set([245, 215, 35], i * 3)
  for (let y = 20; y < 65; y++) for (let x = 35; x < 70; x++) if (((x - 52) / 18) ** 2 + ((y - 42) / 23) ** 2 <= 1) data.set([205, 25, 20], (y * width + x) * 3)
  for (let y = 15; y < 18; y++) for (let x = 72; x < 75; x++) data.set([30, 60, 220], (y * width + x) * 3)
  const png = await sharp(data, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const output = await extractBoundedSubject({ data: png, mimeType: 'image/png' }, { x: 0.32, y: 0.2, width: 0.42, height: 0.65 })
  const alpha = await sharp(output.data).ensureAlpha().extractChannel('alpha').raw().toBuffer()
  assert.equal(alpha[0], 0)
  assert.equal(alpha[42 * width + 52], 255)
  assert.equal(alpha[16 * width + 73], 0, 'disconnected background debris must be removed')
})

test('white isolation preserves source pixels and removes only border-connected white', async () => {
  const source5 = await sharp({ create: { width: 5, height: 5, channels: 3, background: '#00ff00' } }).png().toBuffer()
  const whitePixels = Buffer.alloc(5 * 5 * 3, 255)
  for (const index of [6, 7, 8, 11, 13, 16, 17, 18]) whitePixels.set([255, 0, 0], index * 3)
  const whiteIsolation = await sharp(whitePixels, { raw: { width: 5, height: 5, channels: 3 } }).png().toBuffer()
  const expected = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 }
  const whiteOutput = await extractMaskedLayer({ data: source5, mimeType: 'image/png' }, { data: whiteIsolation, mimeType: 'image/png' }, expected)
  const whiteAlpha = await sharp(whiteOutput.data).ensureAlpha().extractChannel('alpha').raw().toBuffer()
  assert.equal(whiteAlpha[0], 0)
  assert.equal(whiteAlpha[12], 255, 'enclosed white detail must remain opaque')
  const pixels = await sharp(whiteOutput.data).ensureAlpha().raw().toBuffer()
  assert.deepEqual([...pixels.subarray(12 * 4, 12 * 4 + 3)], [0, 255, 0], 'RGB must come from the source')
  await assert.rejects(extractMaskedLayer({ data: source5, mimeType: 'image/png' }, { data: whiteIsolation, mimeType: 'image/png' }, { x: 0, y: 0, width: 0.1, height: 0.1 }), /位置|尺寸|目标区域/)
  const greenPixels = Buffer.alloc(5 * 5 * 3)
  for (let i = 0; i < 25; i++) greenPixels.set([0, 255, 0], i * 3)
  for (const index of [6, 7, 8, 11, 13, 16, 17, 18]) greenPixels.set([255, 0, 0], index * 3)
  const greenIsolation = await sharp(greenPixels, { raw: { width: 5, height: 5, channels: 3 } }).png().toBuffer()
  const greenOutput = await extractMaskedLayer({ data: source5, mimeType: 'image/png' }, { data: greenIsolation, mimeType: 'image/png' }, expected)
  const greenAlpha = await sharp(greenOutput.data).ensureAlpha().extractChannel('alpha').raw().toBuffer()
  assert.equal(greenAlpha[0], 0)
  assert.equal(greenAlpha[12], 255, 'enclosed green detail must remain opaque')
  await assert.rejects(extractMaskedLayer({ data: source5, mimeType: 'image/png' }, { data: source5, mimeType: 'image/png' }), /为空/)

  const rectangular = await sharp({ create: { width: 239, height: 212, channels: 3, background: '#00ff00' } }).png().toBuffer()
  const mapped = await extractMaskedLayer({ data: rectangular, mimeType: 'image/png' }, { data: greenIsolation, mimeType: 'image/png' })
  assert.deepEqual(await sharp(mapped.data).metadata().then(({ width, height }) => ({ width, height })), { width: 239, height: 212 })
})

test('lower layers use edited replacement pixels where a higher layer occludes them', async () => {
  const sourcePixels = Buffer.alloc(5 * 5 * 3, 255)
  sourcePixels.set([220, 20, 20], 12 * 3)
  const source = await sharp(sourcePixels, { raw: { width: 5, height: 5, channels: 3 } }).png().toBuffer()
  const isolatedPixels = Buffer.alloc(5 * 5 * 3)
  for (let pixel = 0; pixel < 25; pixel++) isolatedPixels.set([0, 255, 0], pixel * 3)
  for (const pixel of [6, 7, 8, 11, 12, 13, 16, 17, 18]) isolatedPixels.set([250, 220, 20], pixel * 3)
  const isolated = await sharp(isolatedPixels, { raw: { width: 5, height: 5, channels: 3 } }).png().toBuffer()
  const exclusionPixels = Buffer.alloc(5 * 5 * 4)
  exclusionPixels.set([220, 20, 20, 255], 12 * 4)
  const exclusion = await sharp(exclusionPixels, { raw: { width: 5, height: 5, channels: 4 } }).png().toBuffer()
  const output = await extractMaskedLayer({ data: source, mimeType: 'image/png' }, { data: isolated, mimeType: 'image/png' }, undefined, [{ data: exclusion, mimeType: 'image/png' }])
  const rgba = await sharp(output.data).ensureAlpha().raw().toBuffer()
  assert.deepEqual([...rgba.subarray(12 * 4, 12 * 4 + 4)], [250, 220, 20, 255])
  assert.deepEqual([...rgba.subarray(11 * 4, 11 * 4 + 4)], [255, 255, 255, 255], 'unoccluded target pixels must still come from the source')
})
