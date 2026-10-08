import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { layerBounds } from './layer-bounds.ts'
import { chromaKeyToAlpha } from './cutout.ts'

test('alpha bounds retain faint edges and transparent holes, with original offsets', async () => {
  const pixels = Buffer.alloc(10 * 8 * 4)
  pixels.set([255, 0, 0, 255], (3 * 10 + 4) * 4)
  pixels.set([255, 0, 0, 1], (5 * 10 + 7) * 4)
  const png = await sharp(pixels, { raw: { width: 10, height: 8, channels: 4 } }).png().toBuffer()
  assert.deepEqual(await layerBounds(png), { x: 0.4, y: 0.375, width: 0.4, height: 0.375 })
})

test('opaque backgrounds keep full dimensions and empty layers are rejected', async () => {
  const opaque = await sharp({ create: { width: 10, height: 8, channels: 3, background: '#fff' } }).png().toBuffer()
  assert.deepEqual(await layerBounds(opaque), { x: 0, y: 0, width: 1, height: 1 })
  const empty = await sharp({ create: { width: 10, height: 8, channels: 4, background: '#0000' } }).png().toBuffer()
  await assert.rejects(layerBounds(empty), /media_layer_empty/)
})

test('native transparent layers retain green foreground and partial alpha', async () => {
  const pixels = Buffer.alloc(4 * 4 * 4)
  pixels.set([0, 255, 0, 255], (1 * 4 + 1) * 4)
  pixels.set([0, 180, 0, 90], (1 * 4 + 2) * 4)
  const png = await sharp(pixels, { raw: { width: 4, height: 4, channels: 4 } }).png().toBuffer()
  const result = await chromaKeyToAlpha({ data: png, mimeType: 'image/png' })
  assert.deepEqual(await sharp(result.data).ensureAlpha().raw().toBuffer(), pixels)
})
