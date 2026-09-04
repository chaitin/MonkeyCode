import { useLocation } from 'react-router'
import { usePrefs } from '@/shared/prefs/store'

// 右栏（浏览器 / 产物 / 进度）是会话的上下文，只在会话路由存在。
// contextOpen 偏好只决定会话页里它是展开还是收起。
export function useContextPanel() {
  const { pathname } = useLocation()
  const available = pathname.startsWith('/sessions/')
  const open = usePrefs((s) => s.contextOpen)
  const update = usePrefs((s) => s.update)
  return {
    available,
    visible: available && open,
    toggle: () => update({ contextOpen: !open }),
    show: () => update({ contextOpen: true }),
    hide: () => update({ contextOpen: false }),
  }
}
