import assert from 'node:assert/strict'
import test from 'node:test'
import { bounds, fitSessionView, fitView, hitMinimapNode, iframeViewportPoint, nodeBounds, revealRect } from '../src/features/design-canvas/navigation-geometry.ts'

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

test('fitSessionView frames one slide instead of shrinking a horizontal deck to the zoom floor', () => {
  const slides = Array.from({ length: 20 }, (_, index) => ({ x: index * 1968, y: 0, width: 1920, height: 1080 }))
  const size = { width: 600, height: 500 }
  const fitted = fitSessionView(slides, size)
  assert.equal(Math.round(fitView(slides, size).scale * 100), 1)
  assert.deepEqual(fitted, fitView([slides[0]!], size))
  assert.ok(fitted.scale > 0.2)
  assert.deepEqual(fitSessionView(slides, size, slides[4]), fitView([slides[4]!], size))
})

test('fitSessionView still fits a non-strip composition as a whole', () => {
  const rects = [{ x: 0, y: 0, width: 400, height: 300 }, { x: 480, y: 40, width: 220, height: 160 }]
  assert.deepEqual(fitSessionView(rects, { width: 1000, height: 700 }), fitView(rects, { width: 1000, height: 700 }))
})

test('revealing a layer pans without changing zoom and leaves visible nodes still', () => {
  const size = { width: 800, height: 600 }
  const offset = { x: 100, y: 80 }
  assert.deepEqual(revealRect({ x: 50, y: 50, width: 200, height: 100 }, size, offset, 1), offset)
  assert.deepEqual(revealRect({ x: 900, y: 700, width: 200, height: 100 }, size, offset, 1), { x: -348, y: -248 })
  assert.deepEqual(revealRect({ x: 900, y: 700, width: 1000, height: 800 }, size, offset, 1), { x: -1000, y: -800 })
})

test('scaled slide clicks map into iframe layout coordinates, not the visual offset', () => {
  const frame = { clientWidth: 1920, clientHeight: 1080, clientLeft: 0, clientTop: 0 }
  const rect = { left: 40, top: 20, width: 672, height: 378 }
  const lower = iframeViewportPoint(frame, rect, 40 + 200, 20 + 300)
  assert.equal(Math.round(lower.x), 571)
  assert.equal(Math.round(lower.y), 857)
  assert.ok(lower.y > 300, 'a click low on a scaled-down slide must not resolve to the upper layout band')
})

test('minimap clicks hit the topmost container and tolerate a near miss', () => {
  const nodes = [
    { id: 'back', zIndex: 1, rect: { x: 0, y: 0, width: 200, height: 120 } },
    { id: 'front', zIndex: 4, rect: { x: 40, y: 20, width: 80, height: 50 } },
    { id: 'later', zIndex: 1, rect: { x: 300, y: 0, width: 40, height: 40 } },
  ]
  assert.equal(hitMinimapNode(nodes, { x: 50, y: 30 }), 'front')
  assert.equal(hitMinimapNode(nodes, { x: 10, y: 10 }), 'back')
  assert.equal(hitMinimapNode(nodes, { x: 348, y: 8 }, 12), 'later')
  assert.equal(hitMinimapNode(nodes, { x: 348, y: 8 }), undefined)
})
