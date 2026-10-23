/**
 * [INPUT]: 主题标识、system 主题下系统是否使用深色，以及宿主平台。
 * [OUTPUT]: Windows / Linux 原生标题栏按钮区的底色和符号色；Linux 纹理主题透出页面背景。
 * [POS]: 桌面标题栏颜色边界；Windows 的纯色来自页面 CSS 实际绘制，Linux 不用纯色近似纹理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export interface TitleBarOverlayColors {
  color: string
  symbolColor: string
}

// 浅色/深色标题栏没有颗粒，直接对齐 --sidebar / --sidebar-foreground 的绘制结果。
// 冰川蓝和磨砂灰的标题栏在外壳底色上还叠了颗粒。Windows 按钮区使用纯色，
// 若仍用外壳底色，磨砂灰会比旁边的颗粒面更暗，冰川蓝会偏灰，右上角就是一块突兀的色块。
// Windows 使用颗粒后的平均色，Linux 的纹理主题改为透底；符号色对齐各自的墨色。
// 改 emboss.css 或 shadcn.css 的对应变量后要重测。
const TITLE_BAR_COLORS = {
  light: { color: '#fafafa', symbolColor: '#0a0a0a' },
  dark: { color: '#181818', symbolColor: '#fafafa' },
  'century-blue': { color: '#ebedf0', symbolColor: '#303339' },
  'textured-gray': { color: '#3c3f42', symbolColor: '#e2e5e8' },
} as const satisfies Record<string, TitleBarOverlayColors>

export const TITLE_BAR_COLOR_SOURCES = {
  light: { surface: 'oklch(0.985 0 0)', ink: 'oklch(0.145 0 0)' },
  dark: { surface: 'oklch(0.205 0 0)', ink: 'oklch(0.985 0 0)' },
  'century-blue': { surface: 'oklch(0.958 0.005 250)', ink: 'oklch(0.32 0.012 260)', grainOpacity: '0.16' },
  'textured-gray': { surface: 'oklch(0.3 0.008 264)', ink: 'oklch(0.92 0.006 264)', grainOpacity: '0.2' },
} as const

export function titleBarOverlayColors(theme: unknown, shouldUseDarkColors: boolean, platform: string): TitleBarOverlayColors {
  if (theme === 'century-blue' || theme === 'textured-gray') {
    const colors = TITLE_BAR_COLORS[theme]
    // Linux 的原生按钮叠在工作台页面之上，透底才能保留同一层颗粒，不再拿纯色近似页面。
    return platform === 'linux' ? { ...colors, color: '#00000000' } : colors
  }
  if (theme === 'light' || theme === 'dark') return TITLE_BAR_COLORS[theme]
  return TITLE_BAR_COLORS[shouldUseDarkColors ? 'dark' : 'light']
}
