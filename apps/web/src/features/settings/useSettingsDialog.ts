import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { SETTINGS_SECTIONS, type SettingsSectionId } from './sections'

// 设置只改变当前页面的查询参数，工作台和会话组件始终保持挂载。
export function useSettingsDialog() {
  const location = useLocation()
  const navigate = useNavigate()
  const value = new URLSearchParams(location.search).get('settings')
  const isOpen = value !== null
  const section = SETTINGS_SECTIONS.find((s) => s.id === value)?.id ?? 'account'

  const select = useCallback((nextSection: SettingsSectionId | null) => {
    const params = new URLSearchParams(location.search)
    if (nextSection === null) params.delete('settings')
    else params.set('settings', nextSection)

    // 打开时允许浏览器后退关闭；切换选项和关闭时不累积历史记录。
    void navigate(
      { pathname: location.pathname, search: params.toString(), hash: location.hash },
      { replace: isOpen, state: location.state, preventScrollReset: true },
    )
  }, [location, navigate, isOpen])

  const show = useCallback((nextSection: SettingsSectionId = 'account') => select(nextSection), [select])
  const close = useCallback(() => select(null), [select])

  return { isOpen, section, show, close }
}
