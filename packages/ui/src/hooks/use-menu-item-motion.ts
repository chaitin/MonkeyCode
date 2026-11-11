/**
 * [INPUT]: 依赖 React ref 生命周期与菜单局部的 DOM 子项变化。
 * [OUTPUT]: 按实际菜单顺序登记渐显延迟，保留调用方 ref 及其清理。
 * [POS]: 公共菜单的错峰动效；仅观察当前浮层，不修改定位或键盘交互。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, type Ref } from 'react'

const menuSurfaces = '[data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"], [data-slot="context-menu-content"]'
const menuItems = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'

export function useMenuItemMotion(ref: Ref<HTMLDivElement> | undefined) {
  return useCallback((node: HTMLDivElement | null) => {
    const cleanup = typeof ref === 'function' ? ref(node) : undefined
    if (ref && typeof ref !== 'function') ref.current = node
    const update = () => {
      let index = 0
      node?.querySelectorAll<HTMLElement>(menuItems).forEach(item => {
        if (item.closest(menuSurfaces) !== node) return
        // 长菜单不应让后面的条目等待整整一秒。
        item.style.setProperty('--menu-item-index', String(Math.min(index++, 17)))
      })
    }
    update()
    const observer = node ? new MutationObserver(update) : null
    if (node) observer?.observe(node, { childList: true, subtree: true })
    return () => {
      observer?.disconnect()
      if (typeof cleanup === 'function') cleanup()
      else if (typeof ref === 'function') ref(null)
      else if (ref) ref.current = null
    }
  }, [ref])
}
