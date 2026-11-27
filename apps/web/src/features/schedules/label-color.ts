/**
 * [INPUT]: 计划标签色与 React 样式类型。
 * [OUTPUT]: 提供预设颜色、色值校验和卡片色调变量。
 * [POS]: 供编辑器和任务卡共用颜色约定。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { CSSProperties } from 'react'

export const presetLabelColors = ['blue', 'mint', 'apricot', 'purple', 'pink', 'sage'] as const

export function isCustomLabelColor(value?: string): value is string {
  return !!value && /^#[0-9a-f]{6}$/i.test(value)
}

export function labelColorStyle(value?: string): CSSProperties | undefined {
  return isCustomLabelColor(value) ? { '--plan-tint': value } as CSSProperties : undefined
}
