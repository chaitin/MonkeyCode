import { useCallback, useEffect } from 'react'
import { useNavigate } from 'react-router'
import { useSidebar } from '@monkeyai/ui/components/sidebar'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { host } from '@/services/host'
import { forwardedCombos } from '@/shared/hotkeys/registry'
import { useHotkey, useHotkeyBindings } from '@/shared/hotkeys/useHotkey'
import { useSearchable, useSidebarSearch } from './sidebar-search'

// 全局快捷键都在这里注册：一个地方能看全，也就不会出现两套监听各有各的失效条件。
// 必须在 SidebarProvider 里面才能用 useSidebar（移动端抽屉和桌面侧栏是两个状态）。
export function GlobalHotkeys() {
  const navigate = useNavigate()
  const { show: openSettings } = useSettingsDialog()
  const { toggleSidebar, open: sidebarOpen, setOpen: setSidebarOpen, isMobile, setOpenMobile } = useSidebar()
  const requestSearch = useSidebarSearch((s) => s.request)
  const searchable = useSearchable()
  const context = useContextPanel()
  const bindings = useHotkeyBindings()

  // 焦点在内嵌浏览器或 HTML 预览里时页面收不到键盘事件，宿主按这份清单拦截并转发回来；网页自己常用的键不在里面
  useEffect(() => {
    if (typeof host.setHotkeys !== 'function') return
    void host.setHotkeys(forwardedCombos(bindings)).catch(() => {})
  }, [bindings])

  useHotkey('newSession', useCallback(() => { void navigate('/', { flushSync: true }) }, [navigate]))
  // 搜索框在侧栏顶上：侧栏收着时先展开，再请侧栏打开搜索。没东西可搜时不占这个键，也不白白把侧栏展开
  useHotkey('searchSessions', useCallback(() => {
    if (isMobile) setOpenMobile(true)
    else if (!sidebarOpen) setSidebarOpen(true)
    requestSearch()
  }, [isMobile, sidebarOpen, setSidebarOpen, setOpenMobile, requestSearch]), searchable)
  useHotkey('settings', useCallback(() => openSettings(), [openSettings]))
  useHotkey('toggleSidebar', toggleSidebar)
  useHotkey('toggleWorkspace', useCallback(() => context.toggle(), [context]), context.available)

  return null
}
