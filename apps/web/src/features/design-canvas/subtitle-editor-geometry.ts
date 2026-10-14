import type { Point, Rect } from './navigation-geometry'

const PANEL_WIDTH = 280
const GAP = 16
const TIMELINE_CHROME_HEIGHT = 138
const TIMELINE_ROW_HEIGHT = 34
const MIN_STAGE_WIDTH = 320

function subtitleEditorMetrics(viewport: { width: number; height: number }) {
  const edge = Math.min(24, viewport.width * .05)
  const availableWidth = Math.max(1, viewport.width - edge * 2)
  const panelWidth = Math.min(PANEL_WIDTH, availableWidth)
  const stacked = availableWidth < panelWidth + GAP + 160
  // 短窄画布先收紧留白，再让参数正文滚动，不能把整个面板推出视口。
  const top = Math.min(128, viewport.height * .25, stacked ? Math.max(8, (viewport.height - 396) / 2) : Infinity)
  const bottom = top
  const availableHeight = Math.max(1, viewport.height - top - bottom)
  return { top, bottom, availableWidth, availableHeight, panelWidth, stacked }
}

function subtitleTimelineHeight(metrics: ReturnType<typeof subtitleEditorMetrics>) {
  const budget = metrics.stacked ? (metrics.availableHeight - 64 - GAP * 2) / 2 : metrics.availableHeight - 64 - GAP
  const availableRows = Math.max(1, Math.floor((budget - TIMELINE_CHROME_HEIGHT) / TIMELINE_ROW_HEIGHT))
  const rows = Math.min(5, availableRows)
  // 默认预留五条完整字幕；仅在视口不足时减少整行数量。
  return TIMELINE_CHROME_HEIGHT + rows * TIMELINE_ROW_HEIGHT
}

function subtitlePanelHeight(metrics: ReturnType<typeof subtitleEditorMetrics>, timelineHeight: number) {
  return Math.min(timelineHeight, Math.max(96, metrics.availableHeight - 64 - GAP * 2 - timelineHeight))
}

/** 只改变镜头，将视频、下方时间轴和字幕面板组合居中；不改变视频节点。 */
export function fitSubtitleEditorView(rect: Rect, viewport: { width: number; height: number }): { offset: Point; scale: number } {
  const metrics = subtitleEditorMetrics(viewport)
  const width = metrics.stacked ? metrics.availableWidth : Math.max(1, metrics.availableWidth - metrics.panelWidth - GAP)
  const timelineHeight = subtitleTimelineHeight(metrics)
  const panelHeight = subtitlePanelHeight(metrics, timelineHeight)
  const height = Math.max(1, metrics.availableHeight - timelineHeight - GAP - (metrics.stacked ? panelHeight + GAP : 0))
  const scale = Math.min(1, width / Math.max(1, rect.width), height / Math.max(1, rect.height))
  const nodeWidth = rect.width * scale, nodeHeight = rect.height * scale
  const stageWidth = Math.max(nodeWidth, Math.min(MIN_STAGE_WIDTH, width))
  const groupWidth = metrics.stacked ? Math.max(stageWidth, metrics.panelWidth) : stageWidth + GAP + metrics.panelWidth
  const stageHeight = nodeHeight + GAP + timelineHeight
  const groupHeight = metrics.stacked ? stageHeight + GAP + panelHeight : stageHeight
  const left = (viewport.width - groupWidth) / 2
  const top = Math.max(metrics.top, Math.min((viewport.height - groupHeight) / 2, viewport.height - metrics.bottom - groupHeight))
  return {
    scale,
    offset: {
      x: left + ((metrics.stacked ? groupWidth : stageWidth) - nodeWidth) / 2 - rect.x * scale,
      y: top - rect.y * scale,
    },
  }
}

/** 时间轴以视频底部为锚点，最小可操作宽度不随视频缩小。 */
export function subtitleTimelinePlacement(node: Rect, viewport: { width: number; height: number }): Rect {
  const metrics = subtitleEditorMetrics(viewport)
  const availableWidth = metrics.stacked ? metrics.availableWidth : Math.max(1, metrics.availableWidth - metrics.panelWidth - GAP)
  const width = Math.max(node.width, Math.min(MIN_STAGE_WIDTH, availableWidth))
  return { x: node.x + (node.width - width) / 2, y: node.y + node.height + GAP, width, height: subtitleTimelineHeight(metrics) }
}

/** 并排时参数面板从工具栏下的视频顶部延伸到时间轴底部；窄屏时堆叠。 */
export function subtitleEditorPanelPlacement(node: Rect, viewport: { width: number; height: number }): Rect {
  const metrics = subtitleEditorMetrics(viewport)
  const timeline = subtitleTimelinePlacement(node, viewport)
  return {
    x: metrics.stacked ? node.x + (node.width - metrics.panelWidth) / 2 : timeline.x + timeline.width + GAP,
    y: metrics.stacked ? timeline.y + timeline.height + GAP : node.y,
    width: metrics.panelWidth,
    height: metrics.stacked ? subtitlePanelHeight(metrics, timeline.height) : timeline.y + timeline.height - node.y,
  }
}
