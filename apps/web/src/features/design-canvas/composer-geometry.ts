import type { Rect, ViewportInsets } from './navigation-geometry'

export const COMPOSER_HEIGHT = 280
export const CANVAS_EDGE = 24
export const CONTAINER_TOP_SPACE = 72
export const COMPOSER_GAP = 12

export function composerMaxHeight(viewportHeight: number): number {
  return Math.max(1, Math.min(viewportHeight * 0.6, viewportHeight - CANVAS_EDGE * 2))
}

export function editorViewportInsets(viewportHeight: number, composerHeight = 0): ViewportInsets {
  return {
    top: Math.min(CONTAINER_TOP_SPACE, viewportHeight * 0.2),
    bottom: CANVAS_EDGE + (composerHeight > 0 ? Math.min(composerHeight, composerMaxHeight(viewportHeight)) + COMPOSER_GAP : 0),
    left: CANVAS_EDGE,
    right: CANVAS_EDGE,
  }
}

export function imageViewportInsets(viewportHeight: number, composerHeight = COMPOSER_HEIGHT): ViewportInsets {
  return { ...editorViewportInsets(viewportHeight, composerHeight), top: Math.min(60, viewportHeight * 0.2) }
}

/** Keep HTML previews compact without changing the page's layout dimensions. */
export function htmlViewportInsets(viewport: { width: number; height: number }): ViewportInsets {
  const insets = editorViewportInsets(viewport.height)
  const horizontalSpace = Math.max(CANVAS_EDGE, viewport.width * 0.14)
  const availableHeight = Math.max(1, viewport.height - insets.top! - insets.bottom!)
  const extraSpace = Math.max(0, (availableHeight - viewport.height * 0.6) / 2)
  return { left: horizontalSpace, right: horizontalSpace, top: insets.top! + extraSpace, bottom: insets.bottom! + extraSpace }
}

/** Keep video creation and automatic fitting equally compact, including the fixed-size editor UI. */
export function videoViewportInsets(viewport: { width: number; height: number }, composerHeight = COMPOSER_HEIGHT): ViewportInsets {
  const insets = editorViewportInsets(viewport.height, composerHeight)
  const availableHeight = Math.max(1, viewport.height - insets.top! - insets.bottom!)
  const contentHeight = Math.min(availableHeight, Math.min(viewport.width, viewport.height) * 0.44)
  const extraSpace = Math.max(0, (availableHeight - contentHeight) / 2)
  return { ...insets, top: insets.top! + extraSpace, bottom: insets.bottom! + extraSpace }
}

export function composerPlacement(node: Rect, viewport: { width: number; height: number }, input: { width: number; toolbarBelow: boolean }) {
  const edgeX = Math.min(CANVAS_EDGE, viewport.width / 4)
  const availableWidth = Math.max(1, viewport.width - edgeX * 2)
  const width = Math.min(input.width, availableWidth)
  const center = node.x + node.width / 2
  return {
    // 可见性由创建/适配视图保证；手动移动时不能把输入框吸附在视口边缘。
    left: center,
    top: node.y + node.height + (input.toolbarBelow ? 56 : COMPOSER_GAP),
    width,
    maxHeight: composerMaxHeight(viewport.height),
    availableWidth,
  }
}
