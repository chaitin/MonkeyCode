/**
 * [INPUT]: 依赖 React Router、应用设置宿主、工作台目标和设置分区目录。
 * [OUTPUT]: 导出 useSettingsDialog；远程入口打开应用设置，本机页面使用原查询参数。
 * [POS]: 应用设置路由入口；关闭后恢复原工作台，工作台会话保持挂载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { host, windowTarget } from '@/services/host'
import { settingsSections, type SettingsSectionId } from './sections'
import { notifyError } from '@/shared/notify-error'

// 设置只改变当前页面的查询参数，工作台和会话组件始终保持挂载。
export function useSettingsDialog() {
  const sections = settingsSections(host.platform, host.features, windowTarget()?.transport === 'relay' && !host.applicationSettings)
  const location = useLocation()
  const navigate = useNavigate()
  const value = new URLSearchParams(location.search).get('settings')
  const isOpen = value !== null
  const section = sections.find((s) => s.id === value)?.id ?? 'account'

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

  const show = useCallback((nextSection: SettingsSectionId = 'account') => {
    if (windowTarget()?.transport === 'relay' && host.applicationSettings) {
      void host.applicationSettings.open(nextSection).catch(notifyError)
      return
    }
    select(nextSection)
  }, [select])
  const close = useCallback(() => {
    select(null)
    if (windowTarget()?.transport !== 'relay') void host.applicationSettings?.closed().catch(notifyError)
  }, [select])

  return { isOpen, section, sections, show, close }
}
