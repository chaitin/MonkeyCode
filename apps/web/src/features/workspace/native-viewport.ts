import type { BrowserBounds } from '@monkeyai/host-bridge'

const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="tooltip"], [data-slot="popover-content"], [data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"], [data-slot="sheet-overlay"], .design-chat-drag-shield'
/** 悬停展开的侧栏是固定浮层，原生预览画在它上面；贴边的 1px 误差不算挡住。 */
const SIDEBARS = '[data-slot="sidebar-container"], [data-slot="sidebar"][data-mobile="true"]'
const SIDEBAR_OVERLAP = 8

function hidden(style: CSSStyleDeclaration): boolean {
  return style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none'
}

function overlaps(bounds: DOMRect, rect: DOMRect, minimum: number): boolean {
  const width = Math.min(bounds.right, rect.right) - Math.max(bounds.left, rect.left)
  const height = Math.min(bounds.bottom, rect.bottom) - Math.max(bounds.top, rect.top)
  return width > minimum && height > minimum
}

/** 所有矩形都使用页面 CSS 坐标；菜单在聊天栏内时不遮挡右侧原生视图。 */
export function nativeViewportObscured(viewport: HTMLElement, bounds = viewport.getBoundingClientRect()): boolean {
  const document = viewport.ownerDocument
  const coveredBySidebar = [...document.querySelectorAll<HTMLElement>(SIDEBARS)].some(element => {
    if (element.contains(viewport)) return false
    if (hidden(getComputedStyle(element))) return false
    return [...element.getClientRects()].some(rect => overlaps(bounds, rect, SIDEBAR_OVERLAP))
  })
  if (coveredBySidebar) return true
  return [...document.querySelectorAll<HTMLElement>(OVERLAYS)].some(element => {
    // 预览也可能处于弹窗内部，其祖先弹窗不构成遮挡。
    if (element.contains(viewport)) return false
    const style = getComputedStyle(element)
    if (hidden(style)) return false
    return [...element.getClientRects()].some(rect => {
      const left = Math.max(bounds.left, rect.left), right = Math.min(bounds.right, rect.right)
      const top = Math.max(bounds.top, rect.top), bottom = Math.min(bounds.bottom, rect.bottom)
      if (right <= left || bottom <= top) return false
      // Base UI 的透明点击拦截层没有可见内容，不应挡住下方真正弹层的命中测试。
      const painted = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2)
        .find(hit => !hit.hasAttribute('data-base-ui-inert'))
      if (painted && element.contains(painted)) return true
      // 不可交互的提示及退场动画仍会绘制，但浏览器不会将其纳入命中测试。
      return style.pointerEvents === 'none' || !!element.closest('[inert]')
    })
  })
}

const PANEL = '.design-session-canvas, .design-session-chat, .workspace-panel'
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
  const panel = viewport.closest<HTMLElement>(PANEL)
  let radius = 0
  if (panel) {
    const box = panel.getBoundingClientRect()
    const style = getComputedStyle(panel)
    const corner = Math.max(cssPx(style.borderTopLeftRadius), cssPx(style.borderTopRightRadius), cssPx(style.borderBottomRightRadius), cssPx(style.borderBottomLeftRadius), cssPx(style.borderRadius))
    const near = (a: number, b: number) => Math.abs(a - b) <= CORNER_SLACK
    const touches = corner > 0 && (
      (near(rect.left, box.left) && near(rect.top, box.top)) ||
      (near(rect.right, box.right) && near(rect.top, box.top)) ||
      (near(rect.right, box.right) && near(bottom, box.bottom)) ||
      (near(rect.left, box.left) && near(bottom, box.bottom))
    )
    if (touches) radius = corner
  }
  return { x: rect.left, y: top, width: rect.width, height: bottom - top, radius }
}
