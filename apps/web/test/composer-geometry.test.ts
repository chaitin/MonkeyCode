import test from 'node:test'
import assert from 'node:assert/strict'
import { blankContainerPlacement } from '../src/features/design-canvas/container-placement.ts'
import { COMPOSER_HEIGHT, COMPOSER_GAP, CANVAS_EDGE, CONTAINER_TOP_SPACE, composerMaxHeight, composerPlacement, editorViewportInsets, htmlViewportInsets, imageViewportInsets, videoViewportInsets } from '../src/features/design-canvas/composer-geometry.ts'
import { fitSessionView } from '../src/features/design-canvas/navigation-geometry.ts'

for (const kind of ['image', 'video'] as const) {
  test(`${kind} creation reserves room for the composer at all viewport edges and zoom levels`, () => {
    for (const viewport of [{ width: 1000, height: 700 }, { width: 480, height: 360 }]) {
      for (const scale of [0.1, 0.5, 1, 2, 4]) {
        for (const origin of [{ x: -10000, y: -10000 }, { x: 10000, y: 10000 }]) {
          const offset = { x: 200, y: -100 }
          const node = blankContainerPlacement({ kind, viewport, origin, offset, scale })
          const screen = { x: offset.x + node.x * scale, y: offset.y + node.y * scale, width: node.width * scale, height: node.height * scale }
          const insets = kind === 'image' ? imageViewportInsets(viewport.height) : editorViewportInsets(viewport.height, COMPOSER_HEIGHT)
          assert.ok(screen.x >= 24 && screen.x + screen.width <= viewport.width - 24)
          assert.ok(screen.y >= insets.top! - 1e-8)
          assert.ok(screen.y + screen.height + 12 + Math.min(COMPOSER_HEIGHT, composerMaxHeight(viewport.height)) <= viewport.height - 24 + 1e-8)
          const composer = composerPlacement(screen, viewport, { width: 520, toolbarBelow: false })
          assert.ok(composer.left - composer.width / 2 >= 24)
          assert.ok(composer.left + composer.width / 2 <= viewport.width - 24)
          assert.ok(composer.top >= screen.y + screen.height + 12 - 1e-8, 'creation should not need to overlap the container')
        }
      }
    }
  })
}

test('image fitting gives the picture more space while keeping the toolbar and composer visible', () => {
  const viewport = { width: 1000, height: 850 }
  const rect = { x: 0, y: 0, width: 1080, height: 1440 }
  const before = fitSessionView([rect], viewport, undefined, editorViewportInsets(viewport.height, COMPOSER_HEIGHT))
  const after = fitSessionView([rect], viewport, undefined, imageViewportInsets(viewport.height))
  assert.ok(after.scale > before.scale)
  assert.ok(after.offset.y >= 58, '工具栏仍有显示空间')
  assert.ok(after.offset.y + rect.height * after.scale + COMPOSER_GAP + COMPOSER_HEIGHT <= viewport.height - CANVAS_EDGE + 1e-8)
})

test('fit includes the fixed-height composer instead of expanding the container to the bottom edge', () => {
  const rect = { x: 100, y: 100, width: 315, height: 315 }
  for (const viewport of [{ width: 1000, height: 700 }, { width: 480, height: 360 }]) {
    for (const height of [264, 466]) {
      const insets = editorViewportInsets(viewport.height, height)
      const view = fitSessionView([rect], viewport, rect, insets)
      const top = view.offset.y + rect.y * view.scale
      const bottom = top + rect.height * view.scale
      assert.ok(top >= insets.top! - 1e-8)
      assert.ok(bottom + 12 + Math.min(height, composerMaxHeight(viewport.height)) <= viewport.height - 24 + 1e-8)
    }
  }
})

test('HTML creation and fitting scale with the visible viewport instead of filling it', () => {
  for (const viewport of [{ width: 1450, height: 945 }, { width: 800, height: 600 }, { width: 480, height: 360 }, { width: 360, height: 640 }]) {
    const insets = htmlViewportInsets(viewport)
    for (const rect of [{ x: 100, y: 100, width: 1440, height: 900 }, { x: 100, y: 100, width: 1080, height: 1920 }]) {
      const view = fitSessionView([rect], viewport, undefined, insets)
      const width = rect.width * view.scale, height = rect.height * view.scale
      assert.ok(width <= viewport.width * 0.72 + 1e-8)
      assert.ok(height <= viewport.height * 0.6 + 1e-8)
      assert.ok(Math.abs(view.offset.x + (rect.x + rect.width / 2) * view.scale - viewport.width / 2) < 1e-8)
      assert.ok(view.offset.y + rect.y * view.scale >= insets.top! - 1e-8)
    }
    for (const scale of [0.1, 0.5, 1, 2, 4]) {
      const offset = { x: 200, y: -100 }
      const node = blankContainerPlacement({ kind: 'html', origin: { x: 10000, y: 10000 }, viewport, offset, scale })
      assert.ok(node.width * scale <= viewport.width * 0.72 + 1e-8)
      assert.ok(node.height * scale <= viewport.height * 0.6 + 1e-8)
      assert.ok(offset.x + node.x * scale >= insets.left! - 1e-8)
      assert.ok(offset.x + (node.x + node.width) * scale <= viewport.width - insets.right! + 1e-8)
      assert.ok(offset.y + (node.y + node.height) * scale <= viewport.height - insets.bottom! + 1e-8)
    }
  }
})

test('video fitting stays compact and reserves toolbar, composer and breathing room', () => {
  for (const viewport of [{ width: 1450, height: 945 }, { width: 1200, height: 800 }, { width: 800, height: 600 }, { width: 480, height: 360 }]) {
    for (const rect of [{ x: 100, y: 100, width: 400, height: 400 }, { x: 100, y: 100, width: 1920, height: 1080 }]) {
      const insets = videoViewportInsets(viewport)
      const view = fitSessionView([rect], viewport, undefined, insets)
      const top = view.offset.y + rect.y * view.scale
      const height = rect.height * view.scale
      const composer = composerPlacement({ x: view.offset.x + rect.x * view.scale, y: top, width: rect.width * view.scale, height }, viewport, { width: 620, toolbarBelow: false })
      assert.ok(top >= CONTAINER_TOP_SPACE - 1e-8)
      assert.ok(height <= Math.min(viewport.width, viewport.height) * 0.44 + 1e-8)
      assert.ok(composer.top + Math.min(COMPOSER_HEIGHT, composerMaxHeight(viewport.height)) <= viewport.height - CANVAS_EDGE + 1e-8)
      if (viewport.height >= 800) {
        assert.ok(top > CONTAINER_TOP_SPACE)
        assert.ok(composer.top + COMPOSER_HEIGHT < viewport.height - CANVAS_EDGE)
      }
    }
  }
})

test('manual movement keeps the composer anchored to the container even outside the viewport', () => {
  const viewport = { width: 800, height: 600 }
  const original = { x: 300, y: 100, width: 200, height: 100 }
  for (const toolbarBelow of [false, true]) {
    const before = composerPlacement(original, viewport, { width: 520, toolbarBelow })
    for (const delta of [{ x: -1600, y: -900 }, { x: 1600, y: 900 }]) {
      const node = { ...original, x: original.x + delta.x, y: original.y + delta.y }
      const after = composerPlacement(node, viewport, { width: 520, toolbarBelow })
      assert.equal(after.left - before.left, delta.x)
      assert.equal(after.top - before.top, delta.y)
      assert.equal(after.left, node.x + node.width / 2)
      assert.equal(after.top, node.y + node.height + (toolbarBelow ? 56 : 12))
      assert.ok(after.top < 0 || after.top > viewport.height)
    }
  }
})

test('tiny canvas sizes still produce finite composer geometry', () => {
  for (const size of [1, 32, 64]) {
    const placement = composerPlacement({ x: 100, y: 100, width: 300, height: 300 }, { width: size, height: size }, { width: 520, toolbarBelow: false })
    assert.ok(Object.values(placement).every(value => Number.isFinite(value) && value > 0))
  }
})
