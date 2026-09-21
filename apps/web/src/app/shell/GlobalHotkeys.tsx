import { useCallback, useEffect } from 'react'
import { useNavigate } from 'react-router'
import { useSidebar } from '@monkeyai/ui/components/sidebar'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { host } from '@/services/host'
import { useHotkey, useHotkeyBindings } from '@/shared/hotkeys/useHotkey'

// 全局快捷键都在这里注册：一个地方能看全，也就不会出现两套监听各有各的失效条件。
// 必须在 SidebarProvider 里面才能用 useSidebar（移动端抽屉和桌面侧栏是两个状态）。
export function GlobalHotkeys() {
  const navigate = useNavigate()
  const { show: openSettings } = useSettingsDialog()
  const { toggleSidebar } = useSidebar()
  const context = useContextPanel()
  const bindings = useHotkeyBindings()

  // 焦点在内嵌浏览器或 HTML 预览里时页面收不到键盘事件，宿主按这份清单拦截并转发回来
  useEffect(() => {
    if (typeof host.setHotkeys !== 'function') return
    void host.setHotkeys(Object.values(bindings)).catch(() => {})
  }, [bindings])

  useHotkey('newSession', useCallback(() => { void navigate('/', { flushSync: true }) }, [navigate]))
  useHotkey('settings', useCallback(() => openSettings(), [openSettings]))
  useHotkey('toggleSidebar', toggleSidebar)
  useHotkey('toggleWorkspace', useCallback(() => context.toggle(), [context]), context.available)

  return null
}
