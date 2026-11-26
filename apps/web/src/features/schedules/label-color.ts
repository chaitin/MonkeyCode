import type { CSSProperties } from 'react'

export const presetLabelColors = ['blue', 'mint', 'apricot', 'purple', 'pink', 'sage'] as const

export function isCustomLabelColor(value?: string): value is string {
  return !!value && /^#[0-9a-f]{6}$/i.test(value)
}

export function labelColorStyle(value?: string): CSSProperties | undefined {
  return isCustomLabelColor(value) ? { '--plan-tint': value } as CSSProperties : undefined
}
