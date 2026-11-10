/**
 * [INPUT]: 依赖当前展示区、工作区工具能力判断、目标终端能力、切换回调与 Hugeicons 图标。
 * [OUTPUT]: 提供共用左上角导航；宿主关闭设计能力时隐藏画布，固定顺序为文件、画布、浏览器、终端，所有工具入口常驻且不随选中项重排。宽面板常显文字；窄面板保留选中项文字，其余按钮悬浮或键盘聚焦时展开，不在上方另弹工具名。
 * [POS]: WorkbenchTools 共用的工具导航；不判断专家，不持有文件选择、不创建终端或原生视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiDrawingIcon, ComputerTerminal01Icon, Folder01Icon, Globe02Icon } from '@hugeicons/core-free-icons'
import { ExpandableIconButton } from '@/shared/ui/ExpandableIconButton'
import { supportsWorkbenchTool, type WorkspaceTab } from './store'

function SurfaceButton({ label, reason, disabled, pressed, onClick, children }: {
  label: string
  reason?: string
  disabled?: boolean
  pressed?: boolean
  onClick?: () => void
  children: ReactNode
}) {
  return <ExpandableIconButton className="design-surface-button" label={label} reason={reason} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>{children}</ExpandableIconButton>
}

export function DesignSurfaceNavigation({ active, terminalAvailable, browser = true, onCanvas, onBrowser, onWorkspace }: {
  active: 'canvas' | WorkspaceTab
  terminalAvailable: boolean
  /** 鸿蒙没有应用内浏览器，只保留设计预览 */
  browser?: boolean
  onCanvas(): void
  onBrowser(): void
  onWorkspace?(tab: WorkspaceTab): void
}) {
  const { t } = useTranslation()
  const current = active === 'changes' ? 'files' : active
  const entries = [
    ...(onWorkspace ? [{ id: 'files', button: <SurfaceButton key="files" label={t('workspace.tabs.files')} pressed={current === 'files'} onClick={() => onWorkspace('files')}>
      <HugeiconsIcon icon={Folder01Icon} size={15} />
    </SurfaceButton> }] : []),
    ...(supportsWorkbenchTool('canvas') ? [{ id: 'canvas', button: <SurfaceButton key="canvas" label={t('workspace.canvas')} pressed={current === 'canvas'} onClick={onCanvas}>
      <HugeiconsIcon icon={AiDrawingIcon} size={15} aria-hidden="true" />
    </SurfaceButton> }] : []),
    ...(browser ? [{ id: 'browser', button: <SurfaceButton key="browser" label={t('workspace.tabs.browser')} pressed={current === 'browser'} onClick={onBrowser}>
      <HugeiconsIcon icon={Globe02Icon} size={15} />
    </SurfaceButton> }] : []),
    ...(onWorkspace ? [{ id: 'terminal', button: <SurfaceButton key="terminal" label={t('workspace.tabs.terminal')} reason={!terminalAvailable ? t('errors.codes.terminal_unavailable') : undefined} pressed={current === 'terminal'} disabled={!terminalAvailable} onClick={() => onWorkspace('terminal')}>
      <HugeiconsIcon icon={ComputerTerminal01Icon} size={15} />
    </SurfaceButton> }] : []),
  ]
  const [first, ...rest] = entries
  return <nav className="design-surface-navigation" aria-label={t('workspace.surfaces')}>
    {first.button}
    {rest.length > 0 && <div className="design-surface-secondary">{rest.map(entry => entry.button)}</div>}
  </nav>
}
