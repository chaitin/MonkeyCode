import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { chromaKeyHex, rankChromaKeys } from './chroma-key.ts'
import { assessTransparentCutout, chromaKeyToAlpha, tryLocalBackgroundRemoval, validateTransparentCutout } from './cutout.ts'

async function alphaAt(data: Buffer, width: number, x: number, y: number): Promise<number> {
  const output = await sharp(data).ensureAlpha().raw().toBuffer()
  return output[(y * width + x) * 4 + 3]!
}

test('cutout finds a varying chroma background when the border is obstructed', async () => {
  const width = 20, height = 20, pixels = Buffer.alloc(width * height * 3, 96)
  for (let y = 2; y < 18; y++) for (let x = 2; x < 18; x++) pixels.set([60, 180 + Math.round(60 * x / width), 20], (y * width + x) * 3)
  for (let y = 6; y < 14; y++) for (let x = 7; x < 13; x++) pixels.set([210, 80, 60], (y * width + x) * 3)
  const png = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const result = await chromaKeyToAlpha({ data: png, mimeType: 'image/png' })
  assert.equal(await alphaAt(result.data, width, 4, 4), 0)
  assert.equal(await alphaAt(result.data, width, 10, 10), 255)
})

test('cutout follows a Grok-painted key on the border when a tight subject leaves little background', async () => {
  const width = 100, height = 100, requested = [255, 0, 255] as const
  const pixels = Buffer.alloc(width * height * 3)
  for (let pixel = 0; pixel < width * height; pixel++) pixels.set([216, 46, 147], pixel * 3)
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) pixels.set([80, 90, 100], (y * width + x) * 3)
  const png = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const result = await chromaKeyToAlpha({ data: png, mimeType: 'image/png' }, undefined, requested)
  assert.equal(await alphaAt(result.data, width, 0, 0), 0, 'painted magenta border becomes transparent')
  assert.equal(await alphaAt(result.data, width, 50, 50), 255, 'tightly framed subject remains opaque')
})

test('model cutout ignores malformed native alpha and rebuilds it from chroma', async () => {
  const width = 12, height = 12, generated = Buffer.alloc(width * height * 4)
  for (let pixel = 0; pixel < width * height; pixel++) generated.set([0, 255, 0, pixel % 2 ? 64 : 0], pixel * 4)
  for (let y = 3; y < 9; y++) for (let x = 4; x < 8; x++) generated.set([220, 40, 30, y % 2 ? 64 : 0], (y * width + x) * 4)
  const isolated = await sharp(generated, { raw: { width, height, channels: 4 } }).png().toBuffer()
  const source = { data: await sharp({ create: { width, height, channels: 3, background: '#8090a0' } }).png().toBuffer(), mimeType: 'image/png' }
  const result = await chromaKeyToAlpha({ data: isolated, mimeType: 'image/png' }, source, [0, 255, 0], { trustNativeAlpha: 'validated' })
  assert.equal(await alphaAt(result.data, width, 1, 1), 0, 'chroma background becomes transparent')
  assert.equal(await alphaAt(result.data, width, 5, 4), 255, 'striped native alpha cannot make the subject translucent')
  assert.equal(await alphaAt(result.data, width, 5, 5), 255, 'adjacent subject rows remain equally opaque')
})

test('grayscale output cannot be mistaken for an observed chroma key', async () => {
  const width = 20, height = 20, pixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const gray = 70 + Math.round(150 * (x + y) / (width + height - 2))
    pixels.set([gray, gray, gray], (y * width + x) * 3)
  }
  const png = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  await assert.rejects(chromaKeyToAlpha({ data: png, mimeType: 'image/png' }, undefined, [0, 255, 0]), /media_cutout_chroma_missing/)
})

test('local cutout removes a uniform background while preserving detached logo components', async () => {
  const width = 80, height = 48, pixels = Buffer.alloc(width * height * 3, 255)
  for (let y = 10; y < 38; y++) for (let x = 10; x < 30; x++) pixels.set([35, 45, 55], (y * width + x) * 3)
  for (let y = 14; y < 34; y++) for (let x = 48; x < 70; x++) pixels.set([180, 150, 70], (y * width + x) * 3)
  const source = { data: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer(), mimeType: 'image/png' }
  const result = await tryLocalBackgroundRemoval(source)
  assert.ok(result)
  assert.equal(await alphaAt(result.data, width, 0, 0), 0)
  assert.equal(await alphaAt(result.data, width, 20, 20), 255)
  assert.equal(await alphaAt(result.data, width, 55, 20), 255, 'detached logo parts must not be discarded')
})

test('local cutout declines a gradient photographic background', async () => {
  const width = 80, height = 48, pixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const shade = 150 + Math.round(80 * x / (width - 1))
    pixels.set([shade, shade - 10, shade - 20], (y * width + x) * 3)
  }
  const source = { data: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer(), mimeType: 'image/png' }
  assert.equal(await tryLocalBackgroundRemoval(source), undefined)
})

test('local cutout passes through an existing useful alpha channel', async () => {
  const width = 20, height = 20, pixels = Buffer.alloc(width * height * 4)
  for (let y = 4; y < 16; y++) for (let x = 4; x < 16; x++) pixels.set([50, 60, 70, 255], (y * width + x) * 4)
  const source = { data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
  const result = await tryLocalBackgroundRemoval(source)
  assert.ok(result)
  assert.equal(await alphaAt(result.data, width, 0, 0), 0)
  assert.equal(await alphaAt(result.data, width, 10, 10), 255)
})

test('transparent cutout validation rejects horizontal full-width mask artifacts', async () => {
  const width = 100, height = 100, pixels = Buffer.alloc(width * height * 4)
  for (let y = 20; y < 80; y += 3) for (let x = 20; x < 80; x++) pixels.set([80, 90, 100, 255], (y * width + x) * 4)
  for (let y = 88; y < 100; y += 3) for (let x = 0; x < width; x++) pixels.set([80, 90, 100, 255], (y * width + x) * 4)
  const image = { data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
  await assert.rejects(validateTransparentCutout(image), /media_cutout_quality_failed/)
})

test('transparent cutout validation accepts a contained coherent subject', async () => {
  const width = 100, height = 100, pixels = Buffer.alloc(width * height * 4)
  for (let y = 20; y < 80; y++) for (let x = 20; x < 80; x++) pixels.set([80, 90, 100, 255], (y * width + x) * 4)
  const image = { data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
  await validateTransparentCutout(image)
})

for (const background of [[0, 255, 0], [255, 0, 255], [0, 255, 255], [216, 46, 147], [255, 255, 255]] as const) {
  for (const coverage of [0.25, 0.5, 0.75]) {
    test(`cutout removes ${background.join(',')} edge contamination at coverage ${coverage}`, async () => {
      const width = 40, height = 32, foreground = [60, 80, 100] as const
      const pixels = Buffer.alloc(width * height * 3)
      for (let pixel = 0; pixel < width * height; pixel++) pixels.set(background, pixel * 3)
      const mixed = foreground.map((value, channel) => Math.round(value * coverage + background[channel]! * (1 - coverage)))
      for (let y = 7; y < 25; y++) for (let x = 11; x < 29; x++) pixels.set(mixed, (y * width + x) * 3)
      for (let y = 8; y < 24; y++) for (let x = 12; x < 28; x++) pixels.set(foreground, (y * width + x) * 3)
      const source = { data: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer(), mimeType: 'image/png' }
      const white = background.every(value => value === 255)
      const result = white
        ? await tryLocalBackgroundRemoval(source, { refineEdges: true })
        : await chromaKeyToAlpha(source, undefined, background[0] === 216 ? [255, 0, 255] : background, { refineEdges: true })
      assert.ok(result)
      const rgba = await sharp(result.data).ensureAlpha().raw().toBuffer()
      const edge = (16 * width + 11) * 4
      assert.ok(Math.abs(rgba[edge + 3]! - coverage * 255) <= 3, '边缘 Alpha 应接近真实覆盖率，而非简单颜色距离')
      for (let channel = 0; channel < 3; channel++) assert.ok(Math.abs(rgba[edge + channel]! - foreground[channel]!) <= 4, '半透明边缘不能残留底色')
      assert.deepEqual([...rgba.subarray((16 * width + 18) * 4, (16 * width + 18) * 4 + 4)], [...foreground, 255], '主体内部不变色')
      assert.equal(rgba[3], 0)
    })
  }
}

test('edge refinement preserves sharp colored details and existing native transparency', async () => {
  const width = 40, height = 32, pixels = Buffer.alloc(width * height * 3, 255)
  for (let y = 8; y < 24; y++) for (let x = 12; x < 28; x++) pixels.set([40, 50, 60], (y * width + x) * 3)
  pixels.set([20, 180, 30], (16 * width + 12) * 3)
  const source = { data: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer(), mimeType: 'image/png' }
  const result = await tryLocalBackgroundRemoval(source, { refineEdges: true })
  assert.ok(result)
  const rgba = await sharp(result.data).ensureAlpha().raw().toBuffer()
  const detail = (16 * width + 12) * 4
  assert.deepEqual([...rgba.subarray(detail, detail + 4)], [20, 180, 30, 255])
  rgba.set([180, 210, 240, 90], detail)
  const native = { data: await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
  for (const output of [await tryLocalBackgroundRemoval(native, { refineEdges: true }), await chromaKeyToAlpha(native, undefined, [0, 255, 0], { refineEdges: true, trustNativeAlpha: 'validated' })]) {
    assert.ok(output)
    assert.deepEqual(await sharp(output.data).ensureAlpha().raw().toBuffer(), rgba, '可信原生透明图不重复去色或羽化')
  }
})

for (const background of [[0, 0, 255], [0, 255, 0], [255, 0, 255], [0, 255, 255]] as const) {
  test(`native alpha removes ${background.join(',')} spill from both opaque and soft edges without changing the mask`, async () => {
    const width = 64, height = 64, foreground = [210, 200, 180] as const, pixels = Buffer.alloc(width * height * 4)
    for (let pixel = 0; pixel < width * height; pixel++) pixels.set([...background, 0], pixel * 4)
    const mixed = foreground.map((value, channel) => Math.round(value * 0.4 + background[channel]! * 0.6))
    for (let y = 10; y < 54; y++) for (let x = 10; x < 54; x++) pixels.set([...mixed, 96], (y * width + x) * 4)
    for (let y = 11; y < 53; y++) for (let x = 11; x < 53; x++) pixels.set([...mixed, 255], (y * width + x) * 4)
    for (let y = 12; y < 52; y++) for (let x = 12; x < 52; x++) pixels.set([...foreground, 255], (y * width + x) * 4)
    const interior = (32 * width + 32) * 4
    pixels.set([25, 60, 210, 255], interior)
    pixels.set([25, 60, 210, 96], interior + 4)
    const source = { data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
    const originalAlpha = await sharp(source.data).extractChannel('alpha').raw().toBuffer()
    const unchanged = await tryLocalBackgroundRemoval(source)
    assert.ok(unchanged)
    assert.deepEqual(await sharp(unchanged.data).ensureAlpha().raw().toBuffer(), pixels, '默认不启用边缘去色的调用保持原样')
    for (const result of [await tryLocalBackgroundRemoval(source, { refineEdges: true }), await chromaKeyToAlpha(source, undefined, background, { refineEdges: true, trustNativeAlpha: 'validated' })]) {
      assert.ok(result)
      const rgba = await sharp(result.data).ensureAlpha().raw().toBuffer()
      assert.deepEqual(await sharp(result.data).extractChannel('alpha').raw().toBuffer(), originalAlpha, '清理颜色不收缩、不羽化原生蒙版')
      for (const x of [10, 11]) {
        const offset = (32 * width + x) * 4
        assert.deepEqual([...rgba.subarray(offset, offset + 3)], foreground, '半透明与完全不透明的污染边缘都要清理')
      }
      assert.deepEqual([...rgba.subarray(interior, interior + 8)], [...pixels.subarray(interior, interior + 8)], '主体内部及孤立半透明细节不得去色')
    }
  })
}

for (const blackBackground of [false, true]) {
  test(`native edge cleanup preserves real blue subjects with ${blackBackground ? 'black' : 'blue'} transparent RGB`, async () => {
    const width = 64, height = 64, pixels = Buffer.alloc(width * height * 4)
    for (let pixel = 0; pixel < width * height; pixel++) pixels.set(blackBackground ? [0, 0, 0, 0] : [0, 0, 255, 0], pixel * 4)
    for (let y = 10; y < 54; y++) for (let x = 10; x < 54; x++) pixels.set([120, 155, 245, 128], (y * width + x) * 4)
    for (let y = 11; y < 53; y++) for (let x = 11; x < 53; x++) pixels.set([25, 60, 210, 255], (y * width + x) * 4)
    const source = { data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
    const result = await tryLocalBackgroundRemoval(source, { refineEdges: true })
    assert.ok(result)
    assert.deepEqual(await sharp(result.data).ensureAlpha().raw().toBuffer(), pixels, '不能把主体真实蓝色当成蓝底污染去掉')
  })
}

test('native edge cleanup requires a consistent transparent key rather than guessing from scattered colors', async () => {
  const width = 64, height = 64, pixels = Buffer.alloc(width * height * 4)
  for (let pixel = 0; pixel < width * height; pixel++) pixels.set(pixel % 2 ? [0, 0, 255, 0] : [0, 255, 0, 0], pixel * 4)
  for (let y = 10; y < 54; y++) for (let x = 10; x < 54; x++) pixels.set([100, 120, 240, 128], (y * width + x) * 4)
  for (let y = 11; y < 53; y++) for (let x = 11; x < 53; x++) pixels.set([210, 200, 180, 255], (y * width + x) * 4)
  const source = { data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
  const result = await tryLocalBackgroundRemoval(source, { refineEdges: true })
  assert.ok(result)
  assert.deepEqual(await sharp(result.data).ensureAlpha().raw().toBuffer(), pixels)
})

test('keyed edge cleanup also removes spill that does not fit an exact uniform foreground mixture', async () => {
  const width = 64, height = 64, pixels = Buffer.alloc(width * height * 3)
  for (let pixel = 0; pixel < width * height; pixel++) pixels.set([0, 0, 255], pixel * 3)
  for (let y = 10; y < 54; y++) for (let x = 10; x < 54; x++) pixels.set([100, 115, 240], (y * width + x) * 3)
  for (let y = 11; y < 53; y++) for (let x = 11; x < 53; x++) pixels.set([210, 200, 180], (y * width + x) * 3)
  const source = { data: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer(), mimeType: 'image/png' }
  const result = await chromaKeyToAlpha(source, undefined, [0, 0, 255], { refineEdges: true })
  const rgba = await sharp(result.data).ensureAlpha().raw().toBuffer()
  const edge = (32 * width + 10) * 4
  assert.deepEqual([...rgba.subarray(edge, edge + 3)], [210, 200, 180])
  assert.equal(rgba[3], 0)
  assert.deepEqual([...rgba.subarray((32 * width + 32) * 4, (32 * width + 32) * 4 + 4)], [210, 200, 180, 255])
})

for (const vertical of [false, true]) {
  test(`cutout validation accepts a continuous ${vertical ? 'vertical' : 'horizontal'} edge-touching subject`, async () => {
    const width = 100, height = 100, pixels = Buffer.alloc(width * height * 4)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (vertical ? x >= 10 && x < 90 : y >= 10 && y < 100) pixels.set([80, 90, 100, 255], (y * width + x) * 4)
    }
    await validateTransparentCutout({ data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' })
  })
}

test('cutout validation still rejects vertical mask stripes and near-opaque results', async () => {
  const width = 100, height = 100, pixels = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x += 3) pixels.set([80, 90, 100, 255], (y * width + x) * 4)
  await assert.rejects(validateTransparentCutout({ data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }), /media_cutout_quality_failed/)
  const opaque = await sharp({ create: { width, height, channels: 4, background: '#708090' } }).png().toBuffer()
  await assert.rejects(validateTransparentCutout({ data: opaque, mimeType: 'image/png' }), /media_cutout_quality_failed/)
})

test('known white background supports subjects occupying the corners without weakening automatic detection', async () => {
  const width = 100, height = 100, pixels = Buffer.alloc(width * height * 3, 255)
  for (let y = 0; y < height; y++) for (let x = 10; x < 100; x++) pixels.set([80, 90, 100], (y * width + x) * 3)
  const source = { data: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer(), mimeType: 'image/png' }
  assert.equal(await tryLocalBackgroundRemoval(source), undefined)
  const result = await tryLocalBackgroundRemoval(source, { background: [255, 255, 255], refineEdges: true })
  assert.ok(result)
  assert.equal(await alphaAt(result.data, width, 0, 0), 0)
  assert.equal(await alphaAt(result.data, width, 99, 99), 255)
  await validateTransparentCutout(result)
})

test('cutout assessment distinguishes poor quality from an empty image without throwing', async () => {
  const width = 100, height = 100, pixels = Buffer.alloc(width * height * 4)
  pixels.set([60, 80, 100, 64], (50 * width + 50) * 4)
  const image = { data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
  assert.deepEqual(await assessTransparentCutout(image), { valid: false, hasVisiblePixels: true })
  await assert.rejects(validateTransparentCutout(image), /media_cutout_quality_failed/, '其他严格调用方的契约保持不变')
  const empty = { data: await sharp(Buffer.alloc(width * height * 4), { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
  assert.deepEqual(await assessTransparentCutout(empty), { valid: false, hasVisiblePixels: false })
})

for (const tinyForeground of [false, true]) {
  test(`best-effort local cutout keeps a ${tinyForeground ? 'tiny foreground' : 'tiny background'} below strict area limits`, async () => {
    const width = 100, height = 100, pixels = Buffer.alloc(width * height * 3)
    for (let pixel = 0; pixel < width * height; pixel++) pixels.set(tinyForeground ? [255, 255, 255] : [60, 80, 100], pixel * 3)
    const target = tinyForeground ? 50 * width + 50 : 0
    pixels.set(tinyForeground ? [60, 80, 100] : [255, 255, 255], target * 3)
    const source = { data: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer(), mimeType: 'image/png' }
    assert.equal(await tryLocalBackgroundRemoval(source, { background: [255, 255, 255] }), undefined)
    const result = await tryLocalBackgroundRemoval(source, { background: [255, 255, 255], bestEffort: true, refineEdges: true })
    assert.ok(result)
    assert.equal(await alphaAt(result.data, width, 0, 0), 0)
    assert.equal(await alphaAt(result.data, width, 50, 50), 255)
  })
}

test('best-effort local cutout bypasses sharp-boundary confidence but not empty-output protection', async () => {
  const width = 100, height = 100, pixels = Buffer.alloc(width * height * 3, 255)
  for (let y = 10; y < 90; y++) for (let x = 10; x < 90; x++) pixels.set([215, 215, 215], (y * width + x) * 3)
  for (let y = 11; y < 89; y++) for (let x = 11; x < 89; x++) pixels.set([205, 205, 205], (y * width + x) * 3)
  const source = { data: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer(), mimeType: 'image/png' }
  assert.equal(await tryLocalBackgroundRemoval(source), undefined)
  const partial = await tryLocalBackgroundRemoval(source, { bestEffort: true })
  assert.ok(partial)
  assert.equal(await alphaAt(partial.data, width, 50, 50), 255)
  const solid = { data: await sharp({ create: { width, height, channels: 3, background: '#ffffff' } }).png().toBuffer(), mimeType: 'image/png' }
  assert.equal(await tryLocalBackgroundRemoval(solid, { bestEffort: true }), undefined, '不能把整张图片当成背景删空')
  const empty = { data: await sharp(Buffer.alloc(width * height * 4), { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png' }
  assert.equal(await tryLocalBackgroundRemoval(empty, { bestEffort: true }), undefined)
})

test('dynamic key selection is scoped to each layer bounds', async () => {
  const width = 20, height = 10, pixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.set(x < width / 2 ? [20, 180, 30] : [210, 20, 200], (y * width + x) * 3)
  const source = { data: await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer(), mimeType: 'image/png' }
  const greenLayerKey = (await rankChromaKeys(source, { x: 0, y: 0, width: 0.5, height: 1 }))[0]!
  const magentaLayerKey = (await rankChromaKeys(source, { x: 0.5, y: 0, width: 0.5, height: 1 }))[0]!
  assert.notEqual(chromaKeyHex(greenLayerKey), '#00FF00')
  assert.notEqual(chromaKeyHex(magentaLayerKey), '#FF00FF')
})

test('dynamic key avoids green foreground and keeps enclosed background gaps', async () => {
  const width = 11, height = 11
  const sourcePixels = Buffer.alloc(width * height * 3, 245)
  for (let y = 3; y <= 7; y++) for (let x = 3; x <= 7; x++) sourcePixels.set([35, 155, 45], (y * width + x) * 3)
  const source = await sharp(sourcePixels, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const key = (await rankChromaKeys({ data: source, mimeType: 'image/png' }))[0]!
  assert.notEqual(chromaKeyHex(key), '#00FF00')

  const isolated = Buffer.alloc(width * height * 3)
  for (let pixel = 0; pixel < width * height; pixel++) isolated.set(key, pixel * 3)
  for (let y = 3; y <= 7; y++) for (let x = 3; x <= 7; x++) isolated.set([35, 155, 45], (y * width + x) * 3)
  isolated.set(key, (5 * width + 5) * 3)
  const png = await sharp(isolated, { raw: { width, height, channels: 3 } }).png().toBuffer()
  const result = await chromaKeyToAlpha({ data: png, mimeType: 'image/png' }, undefined, key)
  assert.equal(await alphaAt(result.data, width, 4, 4), 255, 'green foreground must remain opaque')
  assert.equal(await alphaAt(result.data, width, 5, 5), 0, 'exact enclosed key remains a real background gap')
})
