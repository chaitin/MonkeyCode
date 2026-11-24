/**
 * [INPUT]: 依赖 React Router、应用设置宿主、工作台目标和设置分区目录。
 * [OUTPUT]: 导出 useSettingsDialog；设备配置在当前路由打开，应用专属入口交给本机工作台。
 * [POS]: 齿轮、设置菜单和快捷键共用的路由入口，打开设置期间保留会话与草稿，从工作台打开时关闭会弹出该历史记录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { host, windowTarget } from '@/services/host'
import { DEVICE_SETTINGS_SECTIONS, settingsSections, type SettingsSectionId } from './sections'
import { notifyError } from '@/shared/notify-error'

// 设置只改变当前页面的查询参数，工作台和会话组件始终保持挂载。
export function useSettingsDialog() {
  const remote = windowTarget()?.transport === 'relay'
  const sections = settingsSections(host.platform, host.features, remote)
  const location = useLocation()
  const navigate = useNavigate()
  const value = new URLSearchParams(location.search).get('settings')
  const isOpen = value !== null
  const defaultSection = remote ? 'models' : 'account'
  const section = sections.find((s) => s.id === value)?.id ?? defaultSection
  // 兼容旧深链。只有当前宿主支持的应用分区才交回主窗口。
  const applicationSection = remote && host.applicationSettings && value && value !== section
    ? settingsSections(host.platform, host.features).find(item => item.id === value)?.id
    : undefined

  const select = useCallback((nextSection: SettingsSectionId | null) => {
    if (nextSection === null && location.state?.settingsOverlay) {
      void navigate(-1)
      return
    }
    const params = new URLSearchParams(location.search)
    if (nextSection === null) params.delete('settings')
    else params.set('settings', nextSection)

    // 打开时允许浏览器后退关闭；切换选项和关闭时不累积历史记录。
    void navigate(
      { pathname: location.pathname, search: params.toString(), hash: location.hash },
      { replace: isOpen, state: !isOpen && nextSection ? { ...location.state, settingsOverlay: true } : location.state, preventScrollReset: true },
    )
  }, [location, navigate, isOpen])

  const show = useCallback((nextSection: SettingsSectionId = defaultSection) => {
    if (remote && !DEVICE_SETTINGS_SECTIONS.has(nextSection) && host.applicationSettings) {
      void host.applicationSettings.open(nextSection).catch(notifyError)
      return
    }
    select(nextSection)
  }, [select, defaultSection, remote])
  const close = useCallback(() => select(null), [select])

  return { isOpen, section, sections, applicationSection, show, close }
}
