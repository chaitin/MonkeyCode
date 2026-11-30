/**
 * [INPUT]: 读取当前会话的本地外观偏好。
 * [OUTPUT]: 提供持久化读写、稳定的预设颜色标识及画布背景变量。
 * [POS]: 画布样式数据由会话保存。设置面板按颜色标识显示译名。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export type CanvasPattern = 'dots' | 'grid' | 'solid'
export type CanvasTone = 'default' | 'warm' | 'cool' | 'custom'

export interface CanvasAppearance {
  pattern: CanvasPattern
  tone: CanvasTone
  color?: string
}

export const DEFAULT_CANVAS_APPEARANCE: CanvasAppearance = { pattern: 'dots', tone: 'default' }
export const CANVAS_WARM = '#F0E7DA'
export const CANVAS_COOL = '#E5EDF3'
export const CANVAS_EXTRA_COLORS = [
  { id: 'white', color: '#FFFFFF' },
  { id: 'mistGreen', color: '#DDEADF' },
  { id: 'mistBlue', color: '#DCEAF1' },
  { id: 'lavender', color: '#E5E1F0' },
  { id: 'palePink', color: '#F4E2E1' },
  { id: 'sand', color: '#EEE3D1' },
] as const

const PATTERNS = new Set<CanvasPattern>(['dots', 'grid', 'solid'])
const TONES = new Set<CanvasTone>(['default', 'warm', 'cool', 'custom'])
const HEX = /^#[0-9a-fA-F]{6}$/

const storageKey = (sessionId: string) => `monkeyai.canvas-appearance.${sessionId}`

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

export function readCanvasAppearance(sessionId: string): CanvasAppearance {
  try {
    const raw = storage()?.getItem(storageKey(sessionId))
    if (!raw) return DEFAULT_CANVAS_APPEARANCE
    const value = JSON.parse(raw) as Partial<CanvasAppearance>
    const pattern = PATTERNS.has(value.pattern as CanvasPattern) ? value.pattern as CanvasPattern : 'dots'
    const tone = TONES.has(value.tone as CanvasTone) ? value.tone as CanvasTone : 'default'
    const color = typeof value.color === 'string' && HEX.test(value.color) ? value.color : undefined
    if (tone === 'custom' && !color) return { pattern, tone: 'default' }
    return { pattern, tone, color }
  } catch {
    return DEFAULT_CANVAS_APPEARANCE
  }
}

export function writeCanvasAppearance(sessionId: string, appearance: CanvasAppearance): void {
  try {
    storage()?.setItem(storageKey(sessionId), JSON.stringify(appearance))
  } catch { /* Preference storage can be unavailable. */ }
}

export function resolvedCanvasColor(appearance: CanvasAppearance): string | undefined {
  if (appearance.tone === 'warm') return CANVAS_WARM
  if (appearance.tone === 'cool') return CANVAS_COOL
  if (appearance.tone === 'custom') return appearance.color
  return undefined
}

export function canvasMarkColor(color: string): string {
  const hex = color.replace('#', '')
  if (!HEX.test(`#${hex}`)) return 'rgb(28 28 28 / 0.16)'
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  return luminance > 0.62 ? 'rgb(28 28 28 / 0.16)' : 'rgb(255 255 255 / 0.22)'
}

export function canvasBackgroundVars(appearance: CanvasAppearance): Record<string, string> {
  const color = resolvedCanvasColor(appearance)
  if (!color) return {}
  return { '--canvas-bg': color, '--canvas-mark': canvasMarkColor(color) }
}
