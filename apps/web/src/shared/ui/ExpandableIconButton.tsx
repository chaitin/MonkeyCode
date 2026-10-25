/**
 * [INPUT]: 依赖按钮属性；仅在原因与按钮名不同时复用悬浮提示。
 * [OUTPUT]: 提供 ExpandableIconButton，图标按钮在悬浮或键盘焦点时向右展开自己的文字。
 * [POS]: 画布左上角与右上角工具条共用；点击仍执行原动作，不改成点一下才展开。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import './expandable-icon-button.css'

export function ExpandableIconButton({ label, reason, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string
  reason?: string
  children: ReactNode
}) {
  const button = <button type="button" {...props} className={['expandable-icon-button', className].filter(Boolean).join(' ')}>
    {children}
    <span className="expandable-icon-label"><span>{label}</span></span>
  </button>
  if (!reason) return button
  return <Tooltip>
    <TooltipTrigger render={<span className="expandable-icon-tip" />}>{button}</TooltipTrigger>
    <TooltipContent side="top" sideOffset={6} collisionAvoidance={{ side: 'shift', align: 'shift', fallbackAxisSide: 'none' }}>{reason}</TooltipContent>
  </Tooltip>
}
