import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import type { ImageCanvasNode } from '@monkeyai/protocol'
import { cropCanvasImage, sliceCanvasImage } from './crop.ts'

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

test('bezier pen cutout preserves curves and trims to their bounds', async () => {
  const result = await cropCanvasImage(await source(), node, { path: [
    { point: { x: 0.5, y: 0.1 }, handleIn: { x: 0.279, y: 0.1 }, handleOut: { x: 0.721, y: 0.1 } },
    { point: { x: 0.9, y: 0.5 }, handleIn: { x: 0.9, y: 0.279 }, handleOut: { x: 0.9, y: 0.721 } },
    { point: { x: 0.5, y: 0.9 }, handleIn: { x: 0.721, y: 0.9 }, handleOut: { x: 0.279, y: 0.9 } },
    { point: { x: 0.1, y: 0.5 }, handleIn: { x: 0.1, y: 0.721 }, handleOut: { x: 0.1, y: 0.279 } },
  ] })
  const output = await sharp(result.data).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([output.info.width, output.info.height, result.width, result.height], [80, 160, 160, 320])
  const alpha = (x: number, y: number) => output.data[(y * output.info.width + x) * 4 + 3]
  assert.equal(alpha(40, 80), 255)
  assert.equal(alpha(1, 1), 0)
})

test('bezier pen cutout accepts handles beyond the image boundary', async () => {
  const result = await cropCanvasImage(await source(), node, { path: [
    { point: { x: 0.1, y: 0.2 }, handleOut: { x: 0.5, y: -0.3 } },
    { point: { x: 0.9, y: 0.2 }, handleIn: { x: 0.5, y: -0.3 } },
    { point: { x: 0.5, y: 0.9 } },
  ] })
  assert.equal((await sharp(result.data).metadata()).format, 'png')
})

test('bezier pen cutout rejects malformed and degenerate paths', async () => {
  const data = await source()
  await assert.rejects(cropCanvasImage(data, node, { path: [{ point: { x: 0, y: 0 } }, { point: { x: 1, y: 1 } }] }))
  await assert.rejects(cropCanvasImage(data, node, { path: [{ point: { x: 0, y: 0 } }, { point: { x: 0.5, y: 0.5 } }, { point: { x: 1, y: 1 } }] }))
  await assert.rejects(cropCanvasImage(data, node, { path: [{ point: { x: 0, y: 0 } }, { point: { x: 1, y: 0 } }, { point: { x: 1, y: 1 }, handleOut: { x: 6, y: 1 } }] }))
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

test('grid slice covers every pixel exactly once with adjustable lines and visible crop', async () => {
  const data = await sharp({ create: { width: 101, height: 59, channels: 4, background: '#ff0000' } }).png().toBuffer()
  const tiles = await sliceCanvasImage(data, { ...node, crop: { x: 0, y: 0, width: 1, height: 1 } }, [0.3, 0.7], [0.4])
  assert.equal(tiles.length, 6)
  const sizes = await Promise.all(tiles.map(async tile => sharp(tile.data).metadata()))
  assert.deepEqual(sizes.map(size => size.width), [30, 41, 30, 30, 41, 30])
  assert.deepEqual(sizes.map(size => size.height), [24, 24, 24, 35, 35, 35])
  assert.equal(sizes.reduce((area, size) => area + size.width! * size.height!, 0), 101 * 59)
  assert.equal(tiles[1]!.x, 0.3)
  await assert.rejects(sliceCanvasImage(data, node, [0.5, 0.5], [0.5]))
  await assert.rejects(sliceCanvasImage(data, node, [0.5], [NaN]))
  await assert.rejects(sliceCanvasImage(data, node, [0.001], [0.5]))
})
