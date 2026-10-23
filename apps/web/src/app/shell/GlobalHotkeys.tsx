/**
 * [INPUT]: 依赖路由、侧栏上下文、设置与搜索弹窗、工作区面板、快捷键绑定和宿主转发能力。
 * [OUTPUT]: 导出 GlobalHotkeys，注册工作台快捷键并同步宿主转发清单。
 * [POS]: SidebarProvider 内的全局快捷键接线层；按键行为独立于入口提示的显示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect } from 'react'
import { useNavigate } from 'react-router'
import { useSidebar } from '@monkeyai/ui/components/sidebar'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { host } from '@/services/host'
import { forwardedCombos } from '@/shared/hotkeys/registry'
import { useHotkey, useHotkeyBindings } from '@/shared/hotkeys/useHotkey'
import { useSearchable, useSearchDialog } from './search-dialog'

// 全局快捷键都在这里注册：一个地方能看全，也就不会出现两套监听各有各的失效条件。
// 必须在 SidebarProvider 里面才能用 useSidebar（移动端抽屉和桌面侧栏是两个状态）。
export function GlobalHotkeys() {
  const navigate = useNavigate()
  const { show: openSettings } = useSettingsDialog()
  const { toggleSidebar } = useSidebar()
  const setSearchOpen = useSearchDialog((s) => s.setOpen)
  const searchable = useSearchable()
  const context = useContextPanel()
  const bindings = useHotkeyBindings()

  // 焦点在内嵌浏览器或 HTML 预览里时页面收不到键盘事件，宿主按这份清单拦截并转发回来；网页自己常用的键不在里面
  useEffect(() => {
    if (typeof host.setHotkeys !== 'function') return
    void host.setHotkeys(forwardedCombos(bindings)).catch(() => {})
  }, [bindings])

  useHotkey('newSession', useCallback(() => { void navigate('/', { flushSync: true }) }, [navigate]))
  // 搜索是个弹窗，侧栏收着也不用展开；没东西可搜时不占这个键
  useHotkey('searchSessions', useCallback(() => setSearchOpen(true), [setSearchOpen]), searchable)
  useHotkey('settings', useCallback(() => openSettings(), [openSettings]))
  useHotkey('toggleSidebar', toggleSidebar)
  useHotkey('toggleWorkspace', useCallback(() => context.toggle(), [context]), context.available)

  return null
}
