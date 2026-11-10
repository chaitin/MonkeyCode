/**
 * [INPUT]: 依赖 WorkbenchPanels 的布局、DesignSurfaceNavigation 的导航、终端能力与调用方提供的工具内容。
 * [OUTPUT]: 提供普通与设计会话共用的四工具面板；统一导航交换与关闭，仅显式打开尚未展示的终端时创建终端意图。
 * [POS]: workspace 的工具装配入口；只接收内容插槽，不依赖专家或画布业务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSyncExternalStore, type ReactNode } from 'react'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { notifyError } from '@/shared/notify-error'
import { clientTerminals } from '@/services/terminal/index.ts'
import type { WorkbenchTool } from '@/shared/session-ui-state'
import { DesignSurfaceNavigation } from './DesignSurfaceNavigation'
import { WorkbenchPanels } from './WorkbenchPanels'
import { type WorkspaceTab } from './store'

export function WorkbenchTools({ scope, panels, onReplace, onClose, renderCanvas, renderPanel, browser = true }: {
  scope: WorkspaceScope
  panels: WorkbenchTool[]
  onReplace(from: WorkbenchTool, to: WorkbenchTool): void
  onClose(tool: WorkbenchTool): void
  renderCanvas(): ReactNode
  renderPanel(tool: WorkspaceTab, active: boolean): ReactNode
  browser?: boolean
}) {
  const terminalAvailable = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const replace = (from: WorkbenchTool, to: WorkbenchTool) => {
    onReplace(from, to)
    if (to === 'terminal' && from !== 'terminal' && !panels.includes('terminal')) {
      const entry = clientTerminals.workspace(scope)
      void entry.firstOpen().catch(error => notifyError(error))
    }
  }
  const navigation = (tool: WorkbenchTool) => <DesignSurfaceNavigation
    active={tool} browser={browser} terminalAvailable={Boolean(terminalAvailable)}
    onCanvas={() => replace(tool, 'canvas')} onBrowser={() => replace(tool, 'browser')}
    onWorkspace={tab => replace(tool, tab)} />
  return <WorkbenchPanels scope={scope} panels={panels} onClose={onClose}
    renderNavigation={navigation}
    renderPanel={(tool, active) => tool === 'canvas'
      ? renderCanvas()
      : renderPanel(tool, active)} />
}
