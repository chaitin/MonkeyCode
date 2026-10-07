import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { chromaKeyHex, rankChromaKeys } from './chroma-key.ts'
import { chromaKeyToAlpha } from './cutout.ts'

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
