/**
 * [INPUT]: 依赖 DOM 布局、含祖先透明度的计算样式和命中测试；使用宿主的 BrowserBounds 契约。
 * [OUTPUT]: 导出含无 role 悬浮提示、文件树抽屉本体与遮罩、调宽遮罩、输入框展开、拖动遮罩、Toast 和登录导入气泡的遮挡来源、命中规则、动画目标筛选与原生视图圆角边界；工具栏下方的顶边保留直角。
 * [POS]: workspace 原生视图的几何判断；供 NativeViewport 同步遮挡和裁切边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { BrowserBounds, NativeViewportObstructionReason } from '@monkeyai/host-bridge'

export interface NativeViewportObstruction {
  element: HTMLElement
  reason: NativeViewportObstructionReason
  bounds: DOMRect
  overlap: BrowserBounds
  style: CSSStyleDeclaration
}

// Base UI 的悬浮提示不一定输出 role，使用共享组件的稳定标记识别。
// 文件树可能盖住遮罩的命中点，抽屉本体也参与判断；宽面板的并排目录不属于浮层。
const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="tooltip"], [data-slot="tooltip-content"], [data-slot="popover-content"], [data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"], [data-slot="sheet-overlay"], [data-sonner-toast], .workspace-chat-drag-shield, .workspace-chat-resize-shield, .composer-scrim, .conversation-composer[data-expanded] .composer-stack, .design-browser-login, .files-tree-scrim, .files-workspace[data-narrow="true"] .files-tree, .files-tree-resize-shield'
/** 悬停展开的侧栏是固定浮层，原生预览画在它上面；贴边的 1px 误差不算挡住。 */
const SIDEBARS = '[data-slot="sidebar-container"], [data-slot="sidebar"][data-mobile="true"]'
const SIDEBAR_OVERLAP = 8

/** 浮层及其祖先的动画可改变遮挡；视口祖先的动画可改变原生视图位置。 */
export function nativeViewportMotionTarget(target: Element, viewport: HTMLElement): boolean {
  const selector = `${OVERLAYS}, ${SIDEBARS}`
  return target.contains(viewport) || target.matches(selector) || target.querySelector(selector) !== null
}

function hidden(element: HTMLElement, style = getComputedStyle(element)): boolean {
  if (style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none') return true
  // 退场节点仍可保留矩形、inert 和 pointer-events:none；透明度为零时已经不再绘制。
  // opacity 不继承，但祖先为零会让整棵子树不可见。
  for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    if ((ancestor === element ? style : getComputedStyle(ancestor)).opacity === '0') return true
  }
  return false
}

function intersection(bounds: DOMRect, rect: DOMRect, minimum = 0): BrowserBounds | null {
  const x = Math.max(bounds.left, rect.left), y = Math.max(bounds.top, rect.top)
  const width = Math.min(bounds.right, rect.right) - x
  const height = Math.min(bounds.bottom, rect.bottom) - y
  return width > minimum && height > minimum ? { x, y, width, height } : null
}

/** 所有矩形都使用页面 CSS 坐标；菜单在聊天栏内时不遮挡右侧原生视图。 */
export function nativeViewportObstruction(viewport: HTMLElement, bounds = viewport.getBoundingClientRect()): NativeViewportObstruction | null {
  const document = viewport.ownerDocument
  for (const element of document.querySelectorAll<HTMLElement>(SIDEBARS)) {
    if (element.contains(viewport)) continue
    const style = getComputedStyle(element)
    if (hidden(element, style)) continue
    for (const rect of element.getClientRects()) {
      const overlap = intersection(bounds, rect, SIDEBAR_OVERLAP)
      if (overlap) return { element, reason: 'sidebar-overlap', bounds: rect, overlap, style }
    }
  }
  for (const element of document.querySelectorAll<HTMLElement>(OVERLAYS)) {
    // 预览也可能处于弹窗内部，其祖先弹窗不构成遮挡。
    if (element.contains(viewport)) continue
    const style = getComputedStyle(element)
    if (hidden(element, style)) continue
    for (const rect of element.getClientRects()) {
      const overlap = intersection(bounds, rect)
      if (!overlap) continue
      // Base UI 的透明点击拦截层没有可见内容，不应挡住下方真正弹层的命中测试。
      const painted = document.elementsFromPoint(overlap.x + overlap.width / 2, overlap.y + overlap.height / 2)
        .find(hit => !hit.hasAttribute('data-base-ui-inert'))
      let reason: NativeViewportObstructionReason
      if (painted && element.contains(painted)) reason = 'hit-test'
      // 不可交互的提示及退场动画仍会绘制，但浏览器不会将其纳入命中测试。
      else if (style.pointerEvents === 'none') reason = 'pointer-events-none'
      else if (element.closest('[inert]')) reason = 'inert'
      else continue
      return { element, reason, bounds: rect, overlap, style }
    }
  }
  return null
}

export function nativeViewportObscured(viewport: HTMLElement, bounds = viewport.getBoundingClientRect()): boolean {
  return nativeViewportObstruction(viewport, bounds) !== null
}

const PANEL = '.workbench-pane, .session-workspace-tools, .session-workspace-chat, .workspace-panel'
const CHROME = '.design-browser-chrome, .workspace-browser-toolbar'
const CORNER_SLACK = 4

function cssPx(value: string): number {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 原生 WebContentsView 不跟随 CSS overflow / border-radius，贴着圆角面板时要自己裁。 */
export function nativeViewportBounds(viewport: HTMLElement): BrowserBounds {
  const rect = viewport.getBoundingClientRect()
  let top = rect.top
  let bottom = rect.bottom
  const chrome = viewport.closest('.workspace-browser')?.querySelector<HTMLElement>(CHROME)
  if (chrome) {
    const bar = chrome.getBoundingClientRect()
    if (bar.height > 0 && top < bar.bottom) top = bar.bottom
  }
  if (bottom < top) bottom = top
  let radius = 0, touchesTop = false
  for (let panel = viewport.closest<HTMLElement>(PANEL); panel; panel = panel.parentElement?.closest<HTMLElement>(PANEL) ?? null) {
    const box = panel.getBoundingClientRect()
    const style = getComputedStyle(panel)
    const corner = Math.max(cssPx(style.borderTopLeftRadius), cssPx(style.borderTopRightRadius), cssPx(style.borderBottomRightRadius), cssPx(style.borderBottomLeftRadius), cssPx(style.borderRadius))
    const near = (a: number, b: number) => Math.abs(a - b) <= CORNER_SLACK
    const topCorner = corner > 0 && near(top, box.top) && (near(rect.left, box.left) || near(rect.right, box.right))
    touchesTop ||= topCorner
    const touches = corner > 0 && (
      topCorner ||
      (near(rect.right, box.right) && near(bottom, box.bottom)) ||
      (near(rect.left, box.left) && near(bottom, box.bottom))
    )
    if (touches) radius = Math.max(radius, corner)
  }
  return { x: rect.left, y: top, width: rect.width, height: bottom - top, radius, ...(radius > 0 && !touchesTop ? { squareTop: true } : {}) }
}
