import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import type { ImageCanvasNode } from '@monkeyai/protocol'
import { cropCanvasImage } from './crop.ts'

const node: ImageCanvasNode = { id: 'source', type: 'image', source: 'assets/images/source.png', x: 0, y: 0, width: 200, height: 400, zIndex: 0 }
const source = () => sharp({ create: { width: 100, height: 200, channels: 4, background: '#ff0000' } }).png().toBuffer()

test('rectangle crop creates tightly sized PNG without mutating source', async () => {
  const data = await source()
  const result = await cropCanvasImage(data, node, { crop: { x: 0.2, y: 0.25, width: 0.5, height: 0.25 } })
  const metadata = await sharp(result.data).metadata()
  assert.deepEqual([metadata.width, metadata.height, result.width, result.height], [50, 50, 100, 100])
  assert.equal((await sharp(data).metadata()).width, 100)
})

test('free crop removes the full-image margins and preserves transparent corners', async () => {
  const result = await cropCanvasImage(await source(), node, { mask: [{ x: 0.2, y: 0.25 }, { x: 0.8, y: 0.5 }, { x: 0.2, y: 0.75 }] })
  const { data, info } = await sharp(result.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([info.width, info.height, result.width, result.height], [60, 100, 120, 200])
  assert.equal(data[(2 * info.width + 57) * 4 + 3], 0)
  assert.equal(data[(50 * info.width + 5) * 4 + 3], 255)
})

test('repeated crop operates on the already cropped visible image', async () => {
  const result = await cropCanvasImage(await source(), { ...node, crop: { x: 0.5, y: 0, width: 0.5, height: 1 } }, { crop: { x: 0, y: 0, width: 0.5, height: 1 } })
  assert.equal((await sharp(result.data).metadata()).width, 25)
})

test('crop rejects empty and non-finite selections', async () => {
  const data = await source()
  await assert.rejects(cropCanvasImage(data, node, {}))
  await assert.rejects(cropCanvasImage(data, node, { crop: { x: NaN, y: 0, width: 1, height: 1 } }))
  await assert.rejects(cropCanvasImage(data, node, { mask: [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }] }))
})
