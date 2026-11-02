/**
 * [INPUT]: 主题标识、system 主题下系统明暗，以及宿主标题栏背景策略。
 * [OUTPUT]: 提供 titleBarOverlayColors，返回透明或主题实色底色与符号色，冰川蓝对齐无颗粒的中性字色。
 * [POS]: 桌面标题栏颜色边界；现代宿主透出页面，Win7 使用与页面同色调的原生实色。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { TitleBarOverlayBackground } from '../platform'

export interface TitleBarOverlayColors {
  color: string
  symbolColor: string
}

// Win7 的旧按钮图层使用实色，避免透明黑色被合成为黑块。
// 普通主题对齐 sidebar；冰川蓝对齐无颗粒底色，磨砂灰使用 Electron 22 渲染后颗粒面的平均色。
// 原生按钮继续承担点击与悬停；非关闭按钮的悬停色由底色亮度决定。
const TITLE_BAR_COLORS = {
  light: { color: '#fafafa', symbolColor: '#0a0a0a' },
  dark: { color: '#171717', symbolColor: '#fafafa' },
  'century-blue': { color: '#e8ecf0', symbolColor: '#383838' },
  'textured-gray': { color: '#3a3c40', symbolColor: '#e2e5e8' },
} as const

export const TITLE_BAR_COLOR_SOURCES = {
  light: { surface: 'oklch(0.985 0 0)', ink: 'oklch(0.145 0 0)' },
  dark: { surface: 'oklch(0.205 0 0)', ink: 'oklch(0.985 0 0)' },
  'century-blue': { surface: 'oklch(0.94 0.007 250)', ink: 'oklch(0.34 0 0)', grainOpacity: null },
  'textured-gray': { surface: 'oklch(0.3 0.008 264)', ink: 'oklch(0.92 0.006 264)', grainOpacity: '0.2' },
} as const

export function titleBarOverlayColors(theme: unknown, shouldUseDarkColors: boolean, background: TitleBarOverlayBackground = 'transparent'): TitleBarOverlayColors {
  const resolved = theme === 'light' || theme === 'dark' || theme === 'century-blue' || theme === 'textured-gray'
    ? theme
    : shouldUseDarkColors ? 'dark' : 'light'
  const colors = TITLE_BAR_COLORS[resolved]
  return { color: background === 'opaque' ? colors.color : '#00000000', symbolColor: colors.symbolColor }
}
