/**
 * [INPUT]: 工具导航、关闭动作、面板内容和浏览器标签的同位插槽。
 * [OUTPUT]: 提供固定高度页头与独立面板上下文，工具导航和浏览器标签互换而不增加行数，关闭动作始终保留。
 * [POS]: WorkbenchPanels 的页头；插槽切换不卸载面板或原生网页。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useMemo, useState, type ReactNode } from 'react'
import './workbench.css'

export const WorkbenchHeaderContext = createContext<{
  target: HTMLDivElement | null
  setTabsVisible(value: boolean): void
} | null>(null)

export function WorkbenchHeader({ navigation, actions, children }: {
  navigation?: ReactNode
  actions: ReactNode
  children?: ReactNode
}) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null)
  const [tabsVisible, setTabsVisible] = useState(false)
  const slot = useMemo(() => ({ target, setTabsVisible }), [target])
  return <WorkbenchHeaderContext.Provider value={navigation ? slot : null}>
    <div className={'workbench-pane-header' + (navigation ? ' has-navigation' : '')}>
      {navigation && <div className="workbench-pane-navigation" hidden={tabsVisible}>{navigation}</div>}
      <div ref={setTarget} className="workbench-header-slot" hidden={!tabsVisible} />
      <div className="workbench-pane-actions">{actions}</div>
    </div>
    {children}
  </WorkbenchHeaderContext.Provider>
}
