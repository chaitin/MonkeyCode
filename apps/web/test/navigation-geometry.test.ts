import assert from 'node:assert/strict'
import test from 'node:test'
import { bounds, centerRect, fitSessionView, fitSideEditorView, fitView, fitWebPageView, hitMinimapNode, iframeViewportPoint, nodeBounds, revealRect, sideEditorPanelPlacement } from '../src/features/design-canvas/navigation-geometry.ts'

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

test('web pages keep their width and top position as generated content grows', () => {
  for (const size of [{ width: 1200, height: 800 }, { width: 800, height: 600 }, { width: 360, height: 640 }]) {
    const insets = { left: size.width * .14, right: size.width * .14, top: 72, bottom: 24 }
    const page = { x: -300, y: 200, width: 1440, height: 4000 }
    const original = structuredClone(page)
    const first = fitWebPageView([page], size, insets)
    const grown = fitWebPageView([{ ...page, height: 40000 }], size, insets)
    assert.deepEqual(grown, first, '增加页面高度不能缩小或移动首屏')
    assert.ok(Math.abs(page.width * first.scale - size.width * .72) < 1e-8)
    assert.ok(Math.abs(first.offset.y + page.y * first.scale - insets.top) < 1e-8)
    assert.ok(Math.abs(first.offset.x + (page.x + page.width / 2) * first.scale - size.width / 2) < 1e-8)
    assert.deepEqual(page, original, '只修改镜头，不修改节点实际尺寸')
  }
})

test('web page width fit centers short pages and includes multiple page widths', () => {
  const size = { width: 1000, height: 700 }
  const short = { x: -100, y: -200, width: 1440, height: 300 }
  const shortView = fitWebPageView([short], size)
  const fullView = fitView([short], size)
  assert.equal(shortView.scale, fullView.scale)
  assert.ok(Math.abs(shortView.offset.x - fullView.offset.x) < 1e-8)
  assert.ok(Math.abs(shortView.offset.y - fullView.offset.y) < 1e-8)
  const pages = [short, { ...short, x: 1400, height: 9000 }]
  const view = fitWebPageView(pages, size)
  assert.ok(Math.abs(bounds(pages).width * view.scale - 904) < 1e-8)
  assert.ok(Math.abs(view.offset.y + short.y * view.scale - 48) < 1e-8)
  assert.deepEqual(fitWebPageView([], size), fitView([], size))
  const tiny = fitWebPageView([short], { width: 1, height: 1 })
  assert.ok(tiny.scale > 0 && Number.isFinite(tiny.offset.x) && Number.isFinite(tiny.offset.y))
})

test('a single oversized node fits completely even below one percent zoom', () => {
  const rect = { x: -500000, y: 300000, width: 1000000, height: 1000000 }
  const size = { width: 1000, height: 700 }
  const view = fitSessionView([rect], size)
  assert.ok(view.scale > 0 && view.scale < .01)
  assert.ok(rect.width * view.scale <= size.width - 96)
  assert.ok(rect.height * view.scale <= size.height - 96)
  assert.ok(view.offset.x + rect.x * view.scale >= 48 - 1e-8)
  assert.ok(view.offset.y + rect.y * view.scale >= 48 - 1e-8)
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

test('fitSessionView keeps a non-strip overview even when it hits the zoom floor', () => {
  const rects = [{ x: 0, y: 0, width: 800, height: 600 }, { x: 0, y: 10000, width: 800, height: 600 }]
  const size = { width: 600, height: 500 }
  assert.ok(fitView(rects, size).scale <= 0.05)
  assert.deepEqual(fitSessionView(rects, size, rects[1]), fitView(rects, size))
})

test('fitSessionView ignores one runaway node instead of zooming into a short sibling', () => {
  const giant = { x: 8830, y: -6553, width: 40221, height: 40221 }
  const audio = { x: 924, y: 304, width: 249, height: 82 }
  const rects = [giant, audio, { x: 297, y: -65, width: 244, height: 244 }, { x: 730, y: -69, width: 244, height: 244 }, { x: 1210, y: 244, width: 480, height: 112 }]
  const size = { width: 1000, height: 700 }
  const view = fitSessionView(rects, size, audio)
  assert.ok(fitView(rects, size).scale <= 0.05)
  assert.ok(view.scale < 1.5, '合适不应把短音频放大到铺满视口')
  assert.ok(view.scale > 0.2)
  assert.deepEqual(view, fitView(rects.filter(rect => rect !== giant), size))
})

test('fitSessionView keeps a fitting poster pair together when one is selected', () => {
  const posters = [{ x: 80, y: 40, width: 420, height: 640 }, { x: 560, y: 40, width: 420, height: 640 }]
  const size = { width: 1200, height: 800 }
  assert.ok(fitView(posters, size).scale > 0.05)
  assert.deepEqual(fitSessionView(posters, size, posters[1]), fitView(posters, size))
})

test('revealing a layer pans without changing zoom and leaves visible nodes still', () => {
  const size = { width: 800, height: 600 }
  const offset = { x: 100, y: 80 }
  assert.deepEqual(revealRect({ x: 50, y: 50, width: 200, height: 100 }, size, offset, 1), offset)
  assert.deepEqual(revealRect({ x: 900, y: 700, width: 200, height: 100 }, size, offset, 1), { x: -348, y: -248 })
  assert.deepEqual(revealRect({ x: 900, y: 700, width: 1000, height: 800 }, size, offset, 1), { x: -1000, y: -800 })
})

test('centering a layer uses the visible area beside an obscuring sidebar', () => {
  const rect = { x: 50, y: 50, width: 200, height: 100 }
  const next = centerRect(rect, { width: 800, height: 600 }, 1, { left: 264 })
  assert.deepEqual(next, { x: 382, y: 200 })
  assert.equal(next.x + rect.x + rect.width / 2, 532)
  assert.equal(next.y + rect.y + rect.height / 2, 300)
})

test('side editor view frames the editor and node as one balanced group', () => {
  const rect = { x: 120, y: 80, width: 360, height: 640 }
  const size = { width: 1000, height: 700 }
  const view = fitSideEditorView(rect, size)
  const nodeLeft = view.offset.x + rect.x * view.scale
  const nodeTop = view.offset.y + rect.y * view.scale
  const nodeRight = nodeLeft + rect.width * view.scale
  const panelWidth = Math.min(360, Math.max(300, rect.width * view.scale * 0.82))
  const panelLeft = nodeRight + 16
  assert.ok(view.scale < 1, '竖版视频应缩小以同时容纳属性面板')
  assert.ok(nodeLeft >= 16 && panelLeft + panelWidth <= size.width - 16)
  assert.ok(nodeTop >= 16 && nodeTop + rect.height * view.scale <= size.height - 16)
  assert.ok(Math.abs((nodeLeft + panelLeft + panelWidth) / 2 - size.width / 2) < 1, '组合应水平居中')
})

test('watermark editor stays operable beside wide canvases and stacks below videos in narrow canvases', () => {
  for (const viewport of [{ width: 1000, height: 700 }, { width: 812, height: 855 }, { width: 640, height: 480 }, { width: 420, height: 700 }, { width: 320, height: 480 }]) {
    for (const dimensions of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 240, height: 240 }]) {
      const rect = { x: -300, y: 240, ...dimensions }
      const view = fitSideEditorView(rect, viewport)
      const video = { x: view.offset.x + rect.x * view.scale, y: view.offset.y + rect.y * view.scale, width: rect.width * view.scale, height: rect.height * view.scale }
      const panel = sideEditorPanelPlacement(video, viewport)
      if (viewport.width >= 720) {
        assert.equal(panel.x, video.x + video.width + 16)
        assert.equal(panel.y, video.y)
        assert.equal(panel.height, video.height)
        assert.ok(Math.abs((video.x + panel.x + panel.width) / 2 - viewport.width / 2) < 1e-8)
      } else {
        assert.equal(panel.y, video.y + video.height + 16)
        assert.ok(Math.abs(panel.x + panel.width / 2 - viewport.width / 2) < 1e-8)
      }
      assert.ok(panel.height >= 180, '标题、滚动正文与确认区必须有可操作空间')
      assert.ok(panel.height <= 640 * 2 / 3 + 1e-8, '目标高度缩短到原来的 2/3')
      assert.ok(Math.abs(video.width / video.height - rect.width / rect.height) < 1e-8, '视频不能被拉伸')
      assert.ok(video.x >= 16 - 1e-8 && panel.x + panel.width <= viewport.width - 16 + 1e-8)
      assert.ok(video.y >= 64 - 1e-8 && panel.y >= 64 - 1e-8, '面板上方预留工具栏空间')
      assert.ok(Math.max(video.y + video.height, panel.y + panel.height) <= viewport.height - 16 + 1e-8)
    }
  }
})

test('watermark editor reaches two thirds of its former height when space permits and scales down together in a small viewport', () => {
  const rect = { x: 120, y: -200, width: 240, height: 240 }
  const roomy = { width: 1600, height: 900 }, constrained = { width: 640, height: 400 }
  const roomyView = fitSideEditorView(rect, roomy)
  const constrainedView = fitSideEditorView(rect, constrained)
  assert.ok(Math.abs(rect.height * roomyView.scale - 640 * 2 / 3) < 1e-8, '小尺寸视频也应放大到目标显示高度')
  assert.ok(constrainedView.scale < roomyView.scale, '空间不足时缩小画面和面板')
  assert.equal(rect.width, 240, '适配只能修改视图，不能改写视频尺寸')
})

test('side editor follows panning without flipping to the left', () => {
  const viewport = { width: 1000, height: 700 }, video = { x: 700, y: 80, width: 200, height: 300 }
  const panel = sideEditorPanelPlacement(video, viewport)
  const moved = sideEditorPanelPlacement({ ...video, x: video.x + 50, y: video.y - 100 }, viewport)
  assert.equal(panel.x, 916)
  assert.equal(moved.x, panel.x + 50)
  assert.equal(moved.height, panel.height)
  assert.equal(moved.y, panel.y - 100, '平移后仍保持上边缘对齐，不独立吸附到视口边缘')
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
