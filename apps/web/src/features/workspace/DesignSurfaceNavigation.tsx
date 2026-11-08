/**
 * [INPUT]: 依赖当前展示区、设计类型、预览操作、工作区工具能力判断、目标终端能力、切换回调与 Hugeicons 图标。
 * [OUTPUT]: 提供共用左上角导航与变更数量角标；宿主关闭设计能力时隐藏画布，固定顺序为画布、预览、浏览器、文件、变更、终端，当前项提到最前，其余保持相对顺序，悬浮或键盘展开。鼠标或键盘停在哪个按钮，哪个按钮向右展开自己的文字，不再在上方另弹工具名。
 * [POS]: 设计主展示区导航；不持有文件选择、不创建终端或原生视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiDrawingIcon, ComputerTerminal01Icon, Folder01Icon, GitCompareIcon, Globe02Icon } from '@hugeicons/core-free-icons'
import { ExpandableIconButton } from '@/shared/ui/ExpandableIconButton'
import { supportsWorkbenchTool, type WorkspaceTab } from './store'

import type { DeliveryPreviewAction } from '@/shared/delivery-preview'

export type { DeliveryPreviewAction } from '@/shared/delivery-preview'

function SurfaceButton({ label, reason, disabled, pressed, count, onClick, children }: {
  label: string
  reason?: string
  disabled?: boolean
  pressed?: boolean
  count?: number | null
  onClick?: () => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  return <ExpandableIconButton className="design-surface-button" label={label} reason={reason} aria-label={label + (count ? ', ' + t('files.changed', { count }) : '')} aria-pressed={pressed} disabled={disabled} onClick={onClick}>{children}{count != null && count > 0 && <span className="workspace-change-badge" aria-label={t('files.changed', { count })}>{count > 999 ? '999+' : count}</span>}</ExpandableIconButton>
}

export function DesignSurfaceNavigation({ active, deck, changeCount, previewActive = false, previewAction, terminalAvailable, browser = true, onCanvas, onBrowser, onPreview, onWorkspace }: {
  active: 'canvas' | WorkspaceTab
  deck: boolean
  changeCount?: number | null
  previewActive?: boolean
  previewAction?: DeliveryPreviewAction
  terminalAvailable: boolean
  /** 鸿蒙没有应用内浏览器，只保留设计预览 */
  browser?: boolean
  onCanvas(): void
  onBrowser(): void
  onPreview?(): void
  onWorkspace?(tab: WorkspaceTab): void
}) {
  const { t } = useTranslation()
  // Tab 在组内转移时保持展开，避免焦点切换瞬间隐藏后续入口。
  const [keyboardExpanded, setKeyboardExpanded] = useState(false)
  const current = previewActive ? 'preview' : active
  const icons = { files: Folder01Icon, changes: GitCompareIcon, terminal: ComputerTerminal01Icon }
  const entries = [
    ...(supportsWorkbenchTool('canvas') ? [{ id: 'canvas', button: <SurfaceButton key="canvas" label={t('workspace.canvas')} pressed={current === 'canvas'} onClick={onCanvas}>
      <HugeiconsIcon icon={AiDrawingIcon} size={15} aria-hidden="true" />
    </SurfaceButton> }] : []),
    ...(deck ? [{ id: 'preview', button: <ExpandableIconButton key="preview" className="design-surface-button" label={previewAction?.label ?? '预览'} aria-label="预览" aria-pressed={current === 'preview'} disabled={previewAction?.disabled} onClick={current === 'preview' ? undefined : previewAction?.onClick ?? onPreview}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
    </ExpandableIconButton> }] : []),
    ...(browser ? [{ id: 'browser', button: <SurfaceButton key="browser" label={t('workspace.tabs.browser')} pressed={current === 'browser'} onClick={onBrowser}>
      <HugeiconsIcon icon={Globe02Icon} size={15} />
    </SurfaceButton> }] : []),
    ...(onWorkspace ? (['files', 'changes', 'terminal'] as const).map(id => {
      const unavailable = id === 'terminal' && !terminalAvailable
      const name = t(`workspace.tabs.${id}`)
      return {
        id,
        button: <SurfaceButton key={id} label={name} count={id === 'changes' ? changeCount : undefined} reason={unavailable ? t('errors.codes.terminal_unavailable') : undefined} pressed={current === id} disabled={unavailable} onClick={() => onWorkspace(id)}>
          <HugeiconsIcon icon={icons[id]} size={15} />
        </SurfaceButton>,
      }
    }) : []),
  ]
  const ordered = entries.some(entry => entry.id === current)
    ? [entries.find(entry => entry.id === current)!, ...entries.filter(entry => entry.id !== current)]
    : entries
  const [first, ...rest] = ordered
  return <nav className={`design-surface-navigation${deck ? ' is-deck' : ''}${keyboardExpanded ? ' is-keyboard-expanded' : ''}`} aria-label={t('workspace.surfaces')}
    onPointerDownCapture={() => setKeyboardExpanded(false)}
    onFocusCapture={event => { if (event.target.matches(':focus-visible')) setKeyboardExpanded(true) }}
    onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardExpanded(false) }}>
    {first.button}
    {rest.length > 0 && <div className="design-surface-secondary">{rest.map(entry => entry.button)}</div>}
  </nav>
}
