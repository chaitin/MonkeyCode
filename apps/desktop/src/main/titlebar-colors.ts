/**
 * [INPUT]: 主题标识，以及 system 主题下系统是否使用深色。
 * [OUTPUT]: Windows / Linux 原生标题栏按钮区的透明底色和主题符号色。
 * [POS]: 桌面标题栏颜色边界；背景交给页面绘制，颗粒、壁纸和主题揭开不再被纯色块盖住。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

export interface TitleBarOverlayColors {
  color: string
  symbolColor: string
}

// 原生按钮保留系统交互，只绘制符号和悬停反馈；背景透出页面的同一层纹理或壁纸。
const TITLE_BAR_SYMBOL_COLORS = {
  light: '#0a0a0a',
  dark: '#fafafa',
  'century-blue': '#303339',
  'textured-gray': '#e2e5e8',
} as const

export const TITLE_BAR_COLOR_SOURCES = {
  light: { ink: 'oklch(0.145 0 0)' },
  dark: { ink: 'oklch(0.985 0 0)' },
  'century-blue': { ink: 'oklch(0.32 0.012 260)' },
  'textured-gray': { ink: 'oklch(0.92 0.006 264)' },
} as const

export function titleBarOverlayColors(theme: unknown, shouldUseDarkColors: boolean): TitleBarOverlayColors {
  const resolved = theme === 'light' || theme === 'dark' || theme === 'century-blue' || theme === 'textured-gray'
    ? theme
    : shouldUseDarkColors ? 'dark' : 'light'
  return { color: '#00000000', symbolColor: TITLE_BAR_SYMBOL_COLORS[resolved] }
}
