import test from 'node:test'
import assert from 'node:assert/strict'
import { blankContainerPlacement, estimatedNodeLabelWidth, nodeLabelStackLevels } from '../src/features/design-canvas/container-placement.ts'

test('blank containers shrink to the visible canvas without being enlarged', () => {
  assert.deepEqual(blankContainerPlacement({
    kind: 'html', origin: { x: 700, y: 500 }, viewport: { width: 1000, height: 700 }, offset: { x: 0, y: 0 }, scale: 1,
  }), { x: 256, y: 226, width: 720, height: 450 })

  assert.deepEqual(blankContainerPlacement({
    kind: 'video', origin: { x: 100, y: 100 }, viewport: { width: 1600, height: 1000 }, offset: { x: 0, y: 0 }, scale: 0.5,
  }), { x: 100, y: 100, width: 640, height: 360 })

  assert.deepEqual(blankContainerPlacement({
    kind: 'image', origin: { x: 100, y: 100 }, viewport: { width: 1600, height: 1000 }, offset: { x: 0, y: 0 }, scale: 0.5,
  }), { x: 100, y: 100, width: 480, height: 480 })
})

test('blank container placement respects pan, zoom, and viewport edges', () => {
  assert.deepEqual(blankContainerPlacement({
    kind: 'image', origin: { x: -1000, y: 1000 }, viewport: { width: 800, height: 600 }, offset: { x: 200, y: -100 }, scale: 2,
  }), { x: -88, y: 203, width: 135, height: 135 })

  assert.deepEqual(blankContainerPlacement({
    kind: 'video', origin: { x: -1000, y: 1000 }, viewport: { width: 800, height: 600 }, offset: { x: 200, y: -100 }, scale: 2,
  }), { x: -88, y: 215, width: 220, height: 123 })
})

test('label width follows its visible content instead of the container width', () => {
  assert.equal(estimatedNodeLabelWidth('合成海报', '图片', 800), 107)
  assert.equal(estimatedNodeLabelWidth('Jev', undefined, 800), 21)
  assert.equal(estimatedNodeLabelWidth('很长的标题', '图片', 72), 72)
})

test('adjacent large containers do not stack short non-overlapping labels', () => {
  const width = estimatedNodeLabelWidth('合成海报', '图片', 800)
  const levels = nodeLabelStackLevels([
    { id: 'left', x: 0, y: 80, width, zIndex: 1 },
    { id: 'right', x: 200, y: 80, width, zIndex: 2 },
  ], 18)

  assert.equal(levels.get('left'), 0)
  assert.equal(levels.get('right'), 0)
})

test('coincident container labels stack in z-index order', () => {
  const levels = nodeLabelStackLevels([
    { id: 'background', x: 120, y: 80, zIndex: 1 },
    { id: 'text', x: 120, y: 80, zIndex: 2 },
    { id: 'separate', x: 121, y: 80, zIndex: 3 },
  ])

  assert.equal(levels.get('background'), 0)
  assert.equal(levels.get('text'), 1)
  assert.equal(levels.get('separate'), 0)
})

test('nearby container labels stack within the visual tolerance', () => {
  const levels = nodeLabelStackLevels([
    { id: 'background', x: 120, y: 80, zIndex: 1 },
    { id: 'text', x: 120.5, y: 79.5, zIndex: 2 },
    { id: 'separate', x: 130, y: 80, zIndex: 3 },
  ], 1)

  assert.equal(levels.get('background'), 0.5)
  assert.equal(levels.get('text'), 1)
  assert.equal(levels.get('separate'), 0)
})

test('labels stack when overlapping containers have offset left edges', () => {
  const levels = nodeLabelStackLevels([
    { id: 'poster', x: 120, y: 80, width: 220, zIndex: 4 },
    { id: 'flower', x: 145, y: 82, width: 180, zIndex: 3 },
    { id: 'cat', x: 210, y: 79, width: 160, zIndex: 2 },
    { id: 'separate', x: 400, y: 80, width: 120, zIndex: 1 },
  ], 8)

  assert.equal(79 - levels.get('cat')! * 8, 79)
  assert.equal(82 - levels.get('flower')! * 8, 71)
  assert.equal(80 - levels.get('poster')! * 8, 63)
  assert.equal(levels.get('separate'), 0)
})

test('vertically offset labels keep moving until their final positions do not overlap', () => {
  const levels = nodeLabelStackLevels([
    { id: 'upper', x: 100, y: 100, width: 240, zIndex: 2 },
    { id: 'lower', x: 120, y: 120, width: 240, zIndex: 1 },
  ], 24)

  assert.equal(120 - levels.get('lower')! * 24, 100)
  assert.equal(100 - levels.get('upper')! * 24, 76)
  assert.equal(Math.abs(100 - (100 - levels.get('upper')! * 24)), 24)
})

test('label rows are reused when only adjacent containers overlap', () => {
  const levels = nodeLabelStackLevels([
    { id: 'left', x: 0, y: 40, width: 100, zIndex: 3 },
    { id: 'middle', x: 90, y: 40, width: 100, zIndex: 2 },
    { id: 'right', x: 180, y: 40, width: 100, zIndex: 1 },
  ])

  assert.equal(levels.get('right'), 0)
  assert.equal(levels.get('middle'), 1)
  assert.equal(levels.get('left'), 0)
})

test('extreme coordinates cannot trap label stacking in an infinite loop', () => {
  const levels = nodeLabelStackLevels([
    { id: 'front', x: 0, y: -1e20, width: 100, zIndex: 2 },
    { id: 'back', x: 0, y: -1e20, width: 100, zIndex: 1 },
  ], 18)

  assert.equal(levels.get('back'), 0)
  assert.equal(Number.isFinite(levels.get('front')), true)
})
