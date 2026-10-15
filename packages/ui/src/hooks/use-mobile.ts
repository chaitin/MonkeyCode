/**
 * [INPUT]: 依赖 React 状态与窗口媒体查询。
 * [OUTPUT]: 提供 useIsMobile，反映共享窄屏断点。
 * [POS]: UI 布局 hook；组件统一消费断点结果。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import * as React from "react"

const MOBILE_BREAKPOINT = 768

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined)

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    }
    mql.addEventListener("change", onChange)
    setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return !!isMobile
}
