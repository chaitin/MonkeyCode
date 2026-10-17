/**
 * [INPUT]: 依赖 React Router 的当前位置和导航、宿主平台，以及设置分区目录。
 * [OUTPUT]: 导出 useSettingsDialog，通过查询参数打开、切换和关闭设置，并给出当前平台可用的分区。
 * [POS]: 设置弹窗的路由入口；保持工作台和会话组件挂载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { host } from '@/services/host'
import { settingsSections, type SettingsSectionId } from './sections'

// 宿主平台与能力在运行期间不变；当前平台没有的分区（例如 macOS 上的存储）按不认识的分区处理
const SECTIONS = settingsSections(host.platform, host.features)

// 设置只改变当前页面的查询参数，工作台和会话组件始终保持挂载。
export function useSettingsDialog() {
  const location = useLocation()
  const navigate = useNavigate()
  const value = new URLSearchParams(location.search).get('settings')
  const isOpen = value !== null
  const section = SECTIONS.find((s) => s.id === value)?.id ?? 'account'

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

  return { isOpen, section, sections: SECTIONS, show, close }
}
