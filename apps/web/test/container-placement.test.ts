import test from 'node:test'
import assert from 'node:assert/strict'
import { blankContainerPlacement, estimatedNodeLabelWidth, nodeLabelStackLevels } from '../src/features/design-canvas/container-placement.ts'

test('blank containers stay inside the visible canvas', () => {
  assert.deepEqual(blankContainerPlacement({
    kind: 'html', origin: { x: 700, y: 500 }, viewport: { width: 1000, height: 700 }, offset: { x: 0, y: 0 }, scale: 1,
  }), { x: 188, y: 164, width: 672, height: 420 })

  assert.deepEqual(blankContainerPlacement({
    kind: 'video', origin: { x: 100, y: 100 }, viewport: { width: 1600, height: 1000 }, offset: { x: 0, y: 0 }, scale: 0.5,
  }), { x: 128, y: 316, width: 880, height: 880 })

  assert.deepEqual(blankContainerPlacement({
    kind: 'image', origin: { x: 100, y: 100 }, viewport: { width: 1600, height: 1000 }, offset: { x: 0, y: 0 }, scale: 0.5,
  }), { x: 128, y: 120, width: 880, height: 880 })
})

test('remembered long edges override viewport sizing while preserving each new container ratio', () => {
  for (const scale of [0.01, 0.5, 1, 4]) {
    for (const viewport of [{ width: 800, height: 600 }, { width: 1600, height: 1000 }]) {
      for (const [kind, expected] of [
        ['image', [720, 720]], ['video', [720, 720]], ['text', [720, 720]],
        ['html', [720, 450]], ['video-project', [720, 450]], ['slide', [720, 405]],
      ] as const) {
        const node = blankContainerPlacement({ kind, viewport, scale, offset: { x: 120, y: -80 }, origin: { x: 100, y: 100 }, longEdge: 720 })
        assert.deepEqual([node.width, node.height], [...expected], '继承的是画布尺寸，不能因缩放或窗口变化而改变')
        assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y))
      }
    }
  }
  const large = blankContainerPlacement({ kind: 'image', viewport: { width: 800, height: 600 }, scale: 1, offset: { x: 0, y: 0 }, origin: { x: 0, y: 0 }, longEdge: 5000 })
  assert.equal(large.width, 5000, '默认适配上限不应覆盖用户手动选择的尺寸')
})

test('blank container placement respects pan, zoom, and viewport edges', () => {
  assert.deepEqual(blankContainerPlacement({
    kind: 'image', origin: { x: -1000, y: 1000 }, viewport: { width: 800, height: 600 }, offset: { x: 200, y: -100 }, scale: 2,
  }), { x: -11, y: 86, width: 106, height: 106 })

  assert.deepEqual(blankContainerPlacement({
    kind: 'video', origin: { x: -1000, y: 1000 }, viewport: { width: 800, height: 600 }, offset: { x: 200, y: -100 }, scale: 2,
  }), { x: -11, y: 86, width: 106, height: 106 })
})

test('a new video container keeps the screenshot proportion instead of a fixed pixel size', () => {
  for (const scale of [0.5, 1, 2]) {
    const viewport = { width: 930, height: 940 }
    const node = blankContainerPlacement({ kind: 'video', origin: { x: 200, y: 200 }, viewport, offset: { x: 0, y: 0 }, scale })
    const screen = node.width * scale
    assert.equal(node.width, node.height)
    assert.ok(Math.abs(screen / Math.min(viewport.width, viewport.height) - 0.44) < 0.02)
  }
})

test('new image containers stay large at low zoom and leave room for their editor', () => {
  const viewport = { width: 1000, height: 850 }
  for (const scale of [0.1, 0.29, 0.5, 1, 2]) {
    const offset = { x: 120, y: -80 }
    const node = blankContainerPlacement({ kind: 'image', origin: { x: 0, y: 0 }, viewport, offset, scale })
    const screen = node.width * scale
    assert.equal(node.width, node.height)
    const expected = Math.min(374, 4096 * scale)
    assert.ok(screen > expected - scale - 1e-8 && screen <= expected, '除位图尺寸上限外，屏幕尺寸不随画布缩放变小')
    assert.ok(offset.y + node.y * scale >= 60)
    assert.ok(offset.y + (node.y + node.height) * scale + 12 + 280 <= viewport.height - 24)
  }
})

test('blank image, video and text containers have the same default size across viewports and zoom levels', () => {
  for (const viewport of [{ width: 1600, height: 1000 }, { width: 930, height: 940 }, { width: 800, height: 600 }]) {
    for (const scale of [0.01, 0.02, 0.05, 0.1, 0.29, 0.5, 1, 2]) {
      const input = { origin: { x: 100, y: 100 }, viewport, offset: { x: 120, y: -80 }, scale }
      const image = blankContainerPlacement({ ...input, kind: 'image' })
      const video = blankContainerPlacement({ ...input, kind: 'video' })
      assert.deepEqual([image.width, image.height], [video.width, video.height])
      assert.deepEqual(blankContainerPlacement({ ...input, kind: 'text' }), image)
    }
  }
})

test('video projects match blank webpage size and placement across viewports and zoom levels', () => {
  for (const viewport of [{ width: 1600, height: 1000 }, { width: 930, height: 940 }, { width: 800, height: 600 }]) {
    for (const scale of [0.01, 0.1, 0.29, 0.5, 1, 2]) {
      for (const origin of [{ x: -1000, y: -1000 }, { x: 100, y: 100 }, { x: 1e6, y: 1e6 }]) {
        const input = { origin, viewport, offset: { x: 120, y: -80 }, scale }
        assert.deepEqual(blankContainerPlacement({ ...input, kind: 'video-project' }), blankContainerPlacement({ ...input, kind: 'html' }))
      }
    }
  }
})

test('image and video creation at extreme zoom cap world dimensions without overflowing the editor layout', () => {
  for (const kind of ['image', 'video'] as const) {
    for (const viewport of [{ width: 1600, height: 1000 }, { width: 1000, height: 850 }]) {
      for (const scale of [0.01, 0.02, 0.05]) {
        const offset = { x: 120, y: -80 }
        const input = { kind, origin: { x: 1e6, y: 1e6 }, viewport, offset, scale }
        const node = blankContainerPlacement(input)
        assert.equal(node.width, 4096, `${kind} at ${scale} must not grow to tens of thousands of pixels`)
        assert.equal(node.height, 4096)
        const screen = { left: offset.x + node.x * scale, top: offset.y + node.y * scale, width: node.width * scale, height: node.height * scale }
        const groupWidth = Math.max(screen.width, Math.min(620, Math.max(520, screen.width), viewport.width - 48))
        const centerX = screen.left + screen.width / 2
        assert.ok(centerX - groupWidth / 2 >= 24 - 1e-8)
        assert.ok(centerX + groupWidth / 2 <= viewport.width - 24 + 1e-8)
        assert.ok(screen.top >= 60)
        assert.ok(screen.top + screen.height + 12 + 280 <= viewport.height - 24 + 1e-8)
        assert.deepEqual(blankContainerPlacement(input), node, 'recomputing placement must not compound the dimensions')
      }
    }
  }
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
