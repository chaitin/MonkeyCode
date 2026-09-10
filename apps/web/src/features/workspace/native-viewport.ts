const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="tooltip"], [data-slot="popover-content"], [data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"], [data-slot="sheet-overlay"]'

/** 所有矩形都使用页面 CSS 坐标；菜单在聊天栏内时不遮挡右侧原生视图。 */
export function nativeViewportObscured(viewport: HTMLElement, bounds = viewport.getBoundingClientRect()): boolean {
  const document = viewport.ownerDocument
  return [...document.querySelectorAll<HTMLElement>(OVERLAYS)].some(element => {
    // 预览也可能处于弹窗内部，其祖先弹窗不构成遮挡。
    if (element.contains(viewport)) return false
    const style = getComputedStyle(element)
    if (style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none') return false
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
