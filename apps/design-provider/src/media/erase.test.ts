import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { prepareEraseEdit } from './erase.ts'

test('prepareEraseEdit marks the selected region without making the source transparent', async () => {
  const source = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#ff0000ff' } }).png().toBuffer()
  const result = await prepareEraseEdit({ data: source, mimeType: 'image/png' }, { strokes: [{ points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], radius: 0.1 }] })
  const marked = await sharp(result.marked.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const pixel = (x: number, y: number) => [...marked.data.subarray((y * marked.info.width + x) * 4, (y * marked.info.width + x) * 4 + 4)]
  assert.deepEqual(pixel(50, 50), [255, 0, 255, 255])
  assert.deepEqual(pixel(50, 20), [255, 0, 0, 255])
  const original = await sharp(result.source.data).ensureAlpha().raw().toBuffer()
  assert.equal(original[(50 * 100 + 50) * 4 + 3], 255)
})

test('prepareEraseEdit keeps separate strokes disconnected', async () => {
  const source = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#ff0000ff' } }).png().toBuffer()
  const result = await prepareEraseEdit({ data: source, mimeType: 'image/png' }, { strokes: [{ points: [{ x: 0.2, y: 0.2 }], radius: 0.05 }, { points: [{ x: 0.8, y: 0.8 }], radius: 0.1 }] })
  const marked = await sharp(result.marked.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const pixel = (x: number, y: number) => [...marked.data.subarray((y * marked.info.width + x) * 4, (y * marked.info.width + x) * 4 + 3)]
  assert.deepEqual(pixel(20, 20), [255, 0, 255])
  assert.deepEqual(pixel(80, 80), [255, 0, 255])
  assert.deepEqual(pixel(50, 50), [255, 0, 0])
})

test('prepareEraseEdit validates stroke bounds and brush radius', async () => {
  const source = await sharp({ create: { width: 10, height: 10, channels: 4, background: '#ffffffff' } }).png().toBuffer()
  const media = { data: source, mimeType: 'image/png' }
  await assert.rejects(prepareEraseEdit(media, { strokes: [] }))
  await assert.rejects(prepareEraseEdit(media, { strokes: [{ points: [{ x: 2, y: 0 }], radius: 0.1 }] }))
  await assert.rejects(prepareEraseEdit(media, { strokes: [{ points: [{ x: 0, y: 0 }], radius: 0 }] }))
})
