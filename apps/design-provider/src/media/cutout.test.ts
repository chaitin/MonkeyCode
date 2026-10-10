import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { chromaKeyHex, rankChromaKeys } from './chroma-key.ts'
import { chromaKeyToAlpha, tryLocalBackgroundRemoval, validateTransparentCutout } from './cutout.ts'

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
