import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { refineRemovedBackground } from './cutout-refinement.ts'

const width = 64, height = 64
const foreground = [210, 200, 180] as const

function fixture(): Buffer {
  const pixels = Buffer.alloc(width * height * 4)
  for (let pixel = 0; pixel < width * height; pixel++) pixels.set([0, 0, 255, 0], pixel * 4)
  for (let y = 8; y < 56; y++) for (let x = 8; x < 56; x++) pixels.set([...foreground, 255], (y * width + x) * 4)
  for (let x = 9; x < 55; x++) pixels.set([...foreground, 100], (8 * width + x) * 4)
  return pixels
}

async function image(pixels: Buffer) {
  return { data: await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer(), mimeType: 'image/png', revisedPrompt: 'keep metadata' }
}

async function rgba(input: { data: Buffer }) { return sharp(input.data).ensureAlpha().raw().toBuffer() }

function pixel(data: Buffer, x: number, y: number): number[] { return [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)] }

test('post-cutout finishing repairs isolated alpha spikes and partial notches without changing the footprint or interior', async () => {
  const pixels = fixture()
  for (const x of [16, 32, 33]) pixels[(8 * width + x) * 4 + 3] = 255
  pixels[(8 * width + 24) * 4 + 3] = 20
  const original = await image(pixels), result = await refineRemovedBackground(original), output = await rgba(result)
  assert.equal(result.revisedPrompt, original.revisedPrompt)
  for (const x of [16, 24, 32, 33]) assert.equal(pixel(output, x, 8)[3], 100)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const before = pixel(pixels, x, y), after = pixel(output, x, y)
    assert.equal(before[3]! > 8, after[3]! > 8, '不能删除绒毛、扩大主体或填上真实透明孔洞')
    if (x >= 12 && x < 52 && y >= 12 && y < 52) assert.deepEqual(after, before, '主体内部必须逐像素保持不变')
  }
})

test('post-cutout finishing removes complementary yellow-green overshoot while preserving alpha', async () => {
  const pixels = fixture()
  for (let x = 10; x < 54; x++) pixels.set([230, 255, 215, 100], (8 * width + x) * 4)
  const result = await refineRemovedBackground(await image(pixels)), output = await rgba(result)
  for (let x = 10; x < 54; x++) {
    const [r, g, b, a] = pixel(output, x, 8)
    assert.equal(a, 100)
    assert.ok(g! <= r!, '不能保留反解产生的绿色边缘')
    assert.ok(r! >= g! && g! >= b!, '恢复邻近主体的暖色方向，而非全图去饱和')
  }
})

test('post-cutout finishing reduces a neutral white halo without a chroma-key assumption', async () => {
  const pixels = fixture()
  for (let pixel = 0; pixel < width * height; pixel++) if (!pixels[pixel * 4 + 3]) pixels.set([0, 0, 0, 0], pixel * 4)
  for (let x = 10; x < 54; x++) pixels.set([250, 250, 250, 100], (8 * width + x) * 4)
  const result = await refineRemovedBackground(await image(pixels)), output = await rgba(result)
  const edge = pixel(output, 32, 8)
  assert.equal(edge[3], 100)
  assert.ok(edge[0]! < 240)
  assert.ok(edge[0]! > edge[2]!, '边缘应保留主体色，而非白色雾边')
})

test('post-cutout finishing leaves a clean soft contour unchanged', async () => {
  const original = await image(fixture())
  assert.equal(await refineRemovedBackground(original), original)
})

test('post-cutout finishing preserves thin colored trim, one-pixel fur and real holes', async () => {
  const pixels = fixture()
  for (let x = 10; x < 54; x++) pixels.set([20, 180, 30, 100], (8 * width + x) * 4)
  for (let y = 3; y < 8; y++) pixels.set([...foreground, 255], (y * width + 32) * 4)
  pixels.set([0, 0, 255, 0], (32 * width + 32) * 4)
  const original = await image(pixels), result = await refineRemovedBackground(original)
  assert.deepEqual(await rgba(result), pixels)
})

test('post-cutout finishing does not touch isolated translucent details inside the subject', async () => {
  const pixels = fixture()
  pixels.set([230, 255, 215, 100], (32 * width + 32) * 4)
  const original = await image(pixels)
  assert.equal(await refineRemovedBackground(original), original)
})

test('post-cutout finishing does not progressively erode a longer opaque detail when repeated', async () => {
  const pixels = fixture()
  for (const x of [24, 25, 26]) pixels[(8 * width + x) * 4 + 3] = 255
  pixels.set([230, 255, 215, 100], (8 * width + 40) * 4)
  pixels.set([230, 255, 215, 20], (8 * width + 16) * 4)
  const once = await refineRemovedBackground(await image(pixels)), twice = await refineRemovedBackground(once)
  assert.deepEqual(await rgba(twice), await rgba(once))
  for (const x of [24, 25, 26]) assert.equal(pixel(await rgba(once), x, 8)[3], 255, '连续细节不能因多次精修被逐步削掉')
})

test('post-cutout finishing is independent of scan direction', async () => {
  const pixels = fixture()
  pixels[(8 * width + 16) * 4 + 3] = 255
  pixels.set([230, 255, 215, 100], (8 * width + 32) * 4)
  const original = await image(pixels), expected = await rgba(await refineRemovedBackground(original))
  const flipped = { ...original, data: await sharp(original.data).flip().flop().png().toBuffer() }
  const refined = await refineRemovedBackground(flipped)
  const restored = await sharp(refined.data).flip().flop().ensureAlpha().raw().toBuffer()
  assert.deepEqual(restored, expected)
})

test('post-cutout finishing falls back when matte edits would be disproportionately broad', async () => {
  const pixels = Buffer.alloc(width * height * 4)
  for (let y = 20; y < 26; y++) for (let x = 1; x < 63; x++) pixels.set([...foreground, 255], (y * width + x) * 4)
  for (let x = 2; x < 62; x++) pixels[(20 * width + x) * 4 + 3] = x % 3 ? 100 : 255
  const original = await image(pixels)
  assert.equal(await refineRemovedBackground(original), original)
})

for (const kind of ['opaque', 'empty', 'corrupt'] as const) {
  test(`post-cutout finishing safely retains ${kind} input without adding an error`, async () => {
    const pixels = kind === 'opaque' ? Buffer.alloc(width * height * 4, 255) : Buffer.alloc(width * height * 4)
    const original = kind === 'corrupt' ? { data: Buffer.from('bad image'), mimeType: 'image/png' } : await image(pixels)
    assert.equal(await refineRemovedBackground(original), original)
  })
}
