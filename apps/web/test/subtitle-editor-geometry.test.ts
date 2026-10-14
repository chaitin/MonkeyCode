import assert from 'node:assert/strict'
import test from 'node:test'
import { fitSubtitleEditorView, subtitleEditorPanelPlacement, subtitleTimelinePlacement } from '../src/features/design-canvas/subtitle-editor-geometry.ts'

for (const viewport of [{ width: 812, height: 855 }, { width: 1200, height: 800 }, { width: 640, height: 480 }]) {
  for (const dimensions of [{ width: 400, height: 400 }, { width: 1920, height: 1080 }, { width: 1080, height: 1920 }]) {
    test(`subtitle editor centers video and panel without covering toolbar at ${viewport.width}×${viewport.height}, video ${dimensions.width}×${dimensions.height}`, () => {
      const rect = { x: -320, y: 450, ...dimensions }
      const view = fitSubtitleEditorView(rect, viewport)
      const video = { x: view.offset.x + rect.x * view.scale, y: view.offset.y + rect.y * view.scale, width: rect.width * view.scale, height: rect.height * view.scale }
      const panel = subtitleEditorPanelPlacement(video, viewport)
      const timeline = subtitleTimelinePlacement(video, viewport)
      assert.ok(panel.x >= Math.max(video.x + video.width, timeline.x + timeline.width) + 16 - 1e-8, '面板必须在视频右侧，不得覆盖视频')
      assert.equal(panel.y, video.y, '参数面板顶部位于工具栏下方，与视频顶部对齐')
      assert.ok(Math.abs(panel.y + panel.height - timeline.y - timeline.height) < 1e-8, '仅底边与时间轴对齐，不是压缩为同高')
      assert.ok(panel.height > timeline.height, '参数面板应覆盖视频和时间轴的总高度')
      assert.ok(video.y >= 120, '顶部导航与容器工具栏都有独立空间')
      assert.ok(video.x >= 24 - 1e-8 && panel.x + panel.width <= viewport.width - 24 + 1e-8)
      const bottom = Math.max(video.y + video.height, timeline.y + timeline.height, panel.y + panel.height)
      assert.ok(bottom <= viewport.height - Math.min(64, viewport.height * .1) + 1e-8)
      assert.ok(Math.abs((Math.min(video.x, timeline.x) + panel.x + panel.width) / 2 - viewport.width / 2) < 1e-8, '容器与面板组合水平居中')
      assert.ok(Math.abs((video.y + bottom) / 2 - viewport.height / 2) < 1e-8, '容器与面板组合垂直居中')
      assert.ok(view.scale > 0 && view.scale <= 1)
    })
  }
}

test('narrow subtitle editors stack below the video instead of obscuring it', () => {
  const rect = { x: 200, y: -300, width: 1080, height: 1920 }, viewport = { width: 420, height: 700 }
  const view = fitSubtitleEditorView(rect, viewport)
  const video = { x: view.offset.x + rect.x * view.scale, y: view.offset.y + rect.y * view.scale, width: rect.width * view.scale, height: rect.height * view.scale }
  const panel = subtitleEditorPanelPlacement(video, viewport)
  const timeline = subtitleTimelinePlacement(video, viewport)
  assert.ok(panel.y >= timeline.y + timeline.height + 16 - 1e-8)
  assert.equal(panel.height, timeline.height, '窄屏堆叠时也保持同高')
  assert.equal(panel.x + panel.width / 2, viewport.width / 2)
  assert.equal(video.x + video.width / 2, viewport.width / 2)
  assert.ok(panel.y + panel.height <= viewport.height - 64 + 1e-8)
})

test('short narrow subtitle editors keep the picture, timeline and scrollable settings inside the canvas', () => {
  for (const viewport of [{ width: 400, height: 400 }, { width: 320, height: 360 }, { width: 420, height: 480 }]) {
    for (const dimensions of [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 1000000, height: 1000000 }]) {
      const rect = { x: -300, y: 100, ...dimensions }
      const view = fitSubtitleEditorView(rect, viewport)
      const video = { x: view.offset.x + rect.x * view.scale, y: view.offset.y + rect.y * view.scale, width: rect.width * view.scale, height: rect.height * view.scale }
      const timeline = subtitleTimelinePlacement(video, viewport), panel = subtitleEditorPanelPlacement(video, viewport)
      assert.ok(video.y >= 8 - 1e-8)
      assert.ok(timeline.height >= 172, '至少保留一条完整时间轴和确认按钮')
      assert.ok(panel.height >= 96, '参数正文可滚动且不裁掉固定操作区')
      assert.ok(panel.y >= timeline.y + timeline.height + 16 - 1e-8)
      assert.ok(panel.y + panel.height <= viewport.height - 8 + 1e-8)
      assert.ok(timeline.x >= 0 && timeline.x + timeline.width <= viewport.width)
    }
  }
})

test('subtitle panels follow the video when the canvas pans or zooms', () => {
  const viewport = { width: 812, height: 855 }
  const original = { x: 80, y: 128, width: 400, height: 400 }
  const first = subtitleEditorPanelPlacement(original, viewport)
  const moved = subtitleEditorPanelPlacement({ ...original, x: original.x + 30, y: original.y - 20 }, viewport)
  assert.equal(moved.x, first.x + 30)
  assert.equal(moved.y, first.y - 20)
  const zoomed = subtitleEditorPanelPlacement({ ...original, width: 200, height: 200 }, viewport)
  const timeline = subtitleTimelinePlacement({ ...original, width: 200, height: 200 }, viewport)
  assert.equal(zoomed.x, timeline.x + timeline.width + 16)
  assert.equal(zoomed.width, first.width, '设置面板本身不随画布缩放')
  assert.equal(zoomed.y, original.y)
  assert.equal(zoomed.height, timeline.y + timeline.height - original.y)
})

test('subtitle timeline reserves five complete rows by default and only shrinks in constrained viewports', () => {
  const rect = { x: 100, y: 200, width: 1080, height: 1920 }
  for (const viewport of [{ width: 812, height: 855 }, { width: 900, height: 720 }, { width: 640, height: 480 }, { width: 420, height: 700 }]) {
    const view = fitSubtitleEditorView(rect, viewport)
    const video = { x: view.offset.x + rect.x * view.scale, y: view.offset.y + rect.y * view.scale, width: rect.width * view.scale, height: rect.height * view.scale }
    const timeline = subtitleTimelinePlacement(video, viewport)
    const panel = subtitleEditorPanelPlacement(video, viewport)
    assert.equal((timeline.height - 138) % 34, 0, '轨道区按完整行分配高度，不能截断最后一条')
    assert.ok(timeline.height >= 172 && timeline.height <= 308)
    assert.ok(timeline.y >= video.y + video.height + 16 - 1e-8)
    assert.ok(Math.max(timeline.y + timeline.height, panel.y + panel.height) <= viewport.height - 64 + 1e-8, '时间轴和面板仍完整位于视口内')
    if (viewport.width >= 812) assert.equal(timeline.height, 308, '常用视口默认就预留五条完整字幕，不随数量增减')
    else assert.ok(timeline.height < 308, '空间不足时限制整行数量，其余字幕滚动查看')
  }
})
