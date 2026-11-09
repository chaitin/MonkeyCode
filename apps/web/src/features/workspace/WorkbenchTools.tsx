/**
 * [INPUT]: 依赖 WorkbenchPanels 的布局、DesignSurfaceNavigation 的导航、终端能力与调用方提供的工具内容。
 * [OUTPUT]: 提供普通与设计会话共用的工具面板；统一导航交换与关闭，仅显式打开尚未展示的终端时创建终端意图，支持画布向页头提供实时预览操作。
 * [POS]: workspace 的工具装配入口；只接收内容插槽，不依赖专家或画布业务；预览导航通过 portal 留在同一个页头。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { WorkspaceScope } from '@monkeyai/host-bridge'
import { notifyError } from '@/shared/notify-error'
import { clientTerminals } from '@/services/terminal/index.ts'
import type { DeliveryPreviewAction } from '@/shared/delivery-preview'
import type { WorkbenchTool } from '@/shared/session-ui-state'
import { DesignSurfaceNavigation } from './DesignSurfaceNavigation'
import { WorkbenchPanels } from './WorkbenchPanels'
import { type WorkspaceTab } from './store'

export function WorkbenchTools({ scope, panels, onReplace, onClose, renderCanvas, renderPanel, deck = false, browser = true }: {
  scope: WorkspaceScope
  panels: WorkbenchTool[]
  onReplace(from: WorkbenchTool, to: WorkbenchTool): void
  onClose(tool: WorkbenchTool): void
  renderCanvas(renderPreviewNavigation: (action: DeliveryPreviewAction) => ReactNode): ReactNode
  renderPanel(tool: WorkspaceTab, active: boolean): ReactNode
  deck?: boolean
  browser?: boolean
}) {
  const terminalAvailable = useSyncExternalStore(clientTerminals.subscribe, clientTerminals.snapshot)
  const [canvasNavigation, setCanvasNavigation] = useState<HTMLDivElement | null>(null)
  const replace = (from: WorkbenchTool, to: WorkbenchTool) => {
    onReplace(from, to)
    if (to === 'terminal' && from !== 'terminal' && !panels.includes('terminal')) {
      const entry = clientTerminals.workspace(scope)
      void entry.firstOpen().catch(error => notifyError(error))
    }
  }
  const navigation = (tool: WorkbenchTool, previewAction?: DeliveryPreviewAction) => <DesignSurfaceNavigation
    active={tool} deck={deck} browser={browser} terminalAvailable={Boolean(terminalAvailable)}
    previewAction={previewAction ?? (tool === 'canvas' && deck ? { disabled: true, label: '预览', onClick() {} } : undefined)}
    onCanvas={() => replace(tool, 'canvas')} onBrowser={() => replace(tool, 'browser')}
    onPreview={() => replace(tool, 'browser')} onWorkspace={tab => replace(tool, tab)} />
  return <WorkbenchPanels scope={scope} panels={panels} onClose={onClose}
    renderNavigation={tool => tool === 'canvas' && deck
      ? <div className="workbench-navigation-slot" ref={setCanvasNavigation}>{navigation(tool)}</div>
      : navigation(tool)}
    renderPanel={(tool, active) => tool === 'canvas'
      ? renderCanvas(action => canvasNavigation ? createPortal(navigation('canvas', action), canvasNavigation) : null)
      : renderPanel(tool, active)} />
}
