/**
 * [INPUT]: 依赖当前展示区、设计类型、预览操作、目标终端能力与切换回调。
 * [OUTPUT]: 提供共用左上角导航；画布固定第一位，当前页面常驻第二位，画布页默认 PPT 预览/普通浏览器，其他入口悬浮或键盘展开。标签包在 span 里，工具名提示向上弹出，避免被预览层挡住。
 * [POS]: 设计主展示区导航；不持有文件选择、不创建终端或原生视图。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ComputerTerminal01Icon, Folder01Icon, GitCompareIcon, Globe02Icon } from '@hugeicons/core-free-icons'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import type { WorkspaceTab } from './store'

import type { DeliveryPreviewAction } from '@/shared/delivery-preview'

export type { DeliveryPreviewAction } from '@/shared/delivery-preview'

function SurfaceTip({ tip, disabled, button }: { tip: string; disabled?: boolean; button: ReactElement }) {
  const trigger = disabled
    ? <TooltipTrigger render={<span className="design-surface-tip" />}>{button}</TooltipTrigger>
    : <TooltipTrigger render={button} />
  return <Tooltip>
    {trigger}
    <TooltipContent side="top" sideOffset={6} collisionAvoidance={{ side: 'shift', align: 'shift', fallbackAxisSide: 'none' }}>{tip}</TooltipContent>
  </Tooltip>
}

export function DesignSurfaceNavigation({ active, deck, previewActive = false, previewAction, terminalAvailable, onCanvas, onBrowser, onPreview, onWorkspace }: {
  active: 'canvas' | WorkspaceTab
  deck: boolean
  previewActive?: boolean
  previewAction?: DeliveryPreviewAction
  terminalAvailable: boolean
  onCanvas(): void
  onBrowser(): void
  onPreview?(): void
  onWorkspace?(tab: WorkspaceTab): void
}) {
  const { t } = useTranslation()
  // Tab 在组内转移时保持展开，避免焦点切换瞬间隐藏后续入口。
  const [keyboardExpanded, setKeyboardExpanded] = useState(false)
  const current = previewActive ? 'preview' : active
  const primary = current === 'canvas' ? (deck ? 'preview' : 'browser') : current
  const entries = [
    ...(deck ? [{ id: 'preview', button: <SurfaceTip key="preview" tip={previewAction?.label ?? '预览'} disabled={previewAction?.disabled} button={<button type="button" className="design-surface-button" aria-label="预览" aria-pressed={previewActive} disabled={previewAction?.disabled} onClick={previewActive ? undefined : previewAction?.onClick ?? onPreview}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
      <span>{previewAction?.label ?? '预览'}</span>
    </button>} /> }] : []),
    { id: 'browser', button: <SurfaceTip key="browser" tip={t('workspace.tabs.browser')} button={<button type="button" className="design-surface-button" aria-label={t('workspace.tabs.browser')} aria-pressed={current === 'browser'} onClick={onBrowser}>
      <HugeiconsIcon icon={Globe02Icon} size={15} /><span>{t('workspace.tabs.browser')}</span>
    </button>} /> },
    ...(onWorkspace ? ([{ id: 'changes', icon: GitCompareIcon }, { id: 'files', icon: Folder01Icon }, { id: 'terminal', icon: ComputerTerminal01Icon }] as const).map(tab => {
      const unavailable = tab.id === 'terminal' && !terminalAvailable
      const tip = unavailable ? t('errors.codes.terminal_unavailable') : t(`workspace.tabs.${tab.id}`)
      return {
        id: tab.id,
        button: <SurfaceTip key={tab.id} tip={tip} disabled={unavailable} button={<button type="button" className="design-surface-button" aria-label={t(`workspace.tabs.${tab.id}`)} aria-pressed={current === tab.id} disabled={unavailable} onClick={() => onWorkspace(tab.id)}>
          <HugeiconsIcon icon={tab.icon} size={15} /><span>{t(`workspace.tabs.${tab.id}`)}</span>
        </button>} />,
      }
    }) : []),
  ]
  const secondary = entries.filter(entry => entry.id !== primary)
  return <nav className={`design-surface-navigation${deck ? ' is-deck' : ''}${keyboardExpanded ? ' is-keyboard-expanded' : ''}`} aria-label={t('workspace.surfaces')}
    onPointerDownCapture={() => setKeyboardExpanded(false)}
    onFocusCapture={event => { if (event.target.matches(':focus-visible')) setKeyboardExpanded(true) }}
    onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardExpanded(false) }}>
    <SurfaceTip tip={t('workspace.canvas')} button={<button type="button" className="design-surface-button" aria-label={t('workspace.canvas')} aria-pressed={current === 'canvas'} onClick={onCanvas}>
      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true"><rect x="2.75" y="2.75" width="10.5" height="10.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
      <span>{t('workspace.canvas')}</span>
    </button>} />
    {entries.find(entry => entry.id === primary)?.button}
    {secondary.length > 0 && <div className="design-surface-secondary">{secondary.map(entry => entry.button)}</div>}
  </nav>
}
