import assert from 'node:assert/strict'
import test from 'node:test'
import { bounds, fitView, nodeBounds, revealRect } from '../src/features/design-canvas/navigation-geometry.ts'

test('navigation bounds include negative coordinates and rotated images', () => {
  const rect = nodeBounds({ id: 'one', type: 'image', source: 'assets/images/a.png', x: 0, y: 0, width: 200, height: 100, zIndex: 0, rotation: 90 })
  assert.ok(Math.abs(rect.x - 50) < 1e-8)
  assert.ok(Math.abs(rect.y + 50) < 1e-8)
  assert.deepEqual(bounds([{ x: -400, y: -200, width: 100, height: 100 }, { x: 100, y: 0, width: 200, height: 300 }]), { x: -400, y: -200, width: 700, height: 500 })
})

test('fit centers all content and reserves viewport margins', () => {
  const rect = { x: -1200, y: 400, width: 2400, height: 1600 }
  const view = fitView([rect], { width: 1000, height: 700 })
  assert.equal(view.offset.x + (rect.x + rect.width / 2) * view.scale, 500)
  assert.equal(view.offset.y + (rect.y + rect.height / 2) * view.scale, 350)
  assert.ok(rect.width * view.scale <= 904)
  assert.ok(rect.height * view.scale <= 604)
})

test('empty and tiny viewports never yield NaN or negative zoom', () => {
  assert.deepEqual(fitView([], { width: 800, height: 600 }), { offset: { x: 400, y: 300 }, scale: 1 })
  const view = fitView([{ x: 0, y: 0, width: 100, height: 100 }], { width: 1, height: 1 })
  assert.ok(view.scale > 0 && Number.isFinite(view.offset.x))
})

test('revealing a layer pans without changing zoom and leaves visible nodes still', () => {
  const size = { width: 800, height: 600 }
  const offset = { x: 100, y: 80 }
  assert.deepEqual(revealRect({ x: 50, y: 50, width: 200, height: 100 }, size, offset, 1), offset)
  assert.deepEqual(revealRect({ x: 900, y: 700, width: 200, height: 100 }, size, offset, 1), { x: -348, y: -248 })
  assert.deepEqual(revealRect({ x: 900, y: 700, width: 1000, height: 800 }, size, offset, 1), { x: -1000, y: -800 })
})
