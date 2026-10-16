import test from 'node:test'
import assert from 'node:assert/strict'
import { cropRatios, fitCrop, dragCrop } from '../src/features/design-canvas/crop-geometry.ts'

const initial = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }
test('crop ratio presets match the grouped menu order', () => {
  assert.deepEqual(Object.keys(cropRatios), ['适应（原始）', '自定义', '16:9', '4:3', '2.35:1', '2:1', '1.85:1', '9:16', '3:4', '5.8寸', '1:1', '1:2'])
  assert.equal(cropRatios['适应（原始）'], 0)
  assert.equal(cropRatios['5.8寸'], 9 / 19.5)
})
test('crop presets preserve their visual ratio on portrait images', () => {
  for (const ratio of Object.values(cropRatios).filter(Boolean)) {
    const normalized = ratio * 800 / 400
    const crop = fitCrop(initial, initial.width, initial.height, normalized)
    assert.ok(Math.abs(crop.width * 400 / (crop.height * 800) - ratio) < 1e-9)
    assert.ok(crop.x >= 0 && crop.y >= 0 && crop.x + crop.width <= 1.000001 && crop.y + crop.height <= 1.000001)
  }
})
test('moving crop stays inside the image without changing dimensions', () => {
  assert.deepEqual(dragCrop(initial, 'move', 10, -10, 0), { ...initial, x: 1 - initial.width, y: 0 })
  assert.deepEqual(initial, { x: 0.1, y: 0.1, width: 0.8, height: 0.8 })
})
test('all resize handles retain fixed ratios and stay in bounds', () => {
  const ratio = 16 / 9
  const crop = fitCrop(initial, 0.8, 0.8, ratio)
  for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    for (const delta of [-2, 0.1, 2]) {
      const next = dragCrop(crop, handle, delta, delta, ratio)
      assert.ok(next.width > 0 && next.height > 0)
      assert.ok(Math.abs(next.width / next.height - ratio) < 1e-9)
      assert.ok(next.x >= -1e-9 && next.y >= -1e-9 && next.x + next.width <= 1.000001 && next.y + next.height <= 1.000001)
    }
  }
})
