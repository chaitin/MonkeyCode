import type { Locale } from './locale'

// 托盘菜单文案：主进程没有 i18n 库，中英两套按当前语言取，语言变化时重建菜单。

const TRAY_LABELS: Record<Locale, { show: string; quit: string }> = {
  'zh-CN': { show: '显示 MonkeyAI', quit: '退出' },
  'en-US': { show: 'Show MonkeyAI', quit: 'Quit' },
}

export interface TrayActions {
  show(): void
  quit(): void
}

export interface TrayItem {
  label?: string
  type?: 'separator'
  click?: () => void
}

/** Menu.buildFromTemplate 的模板；纯数据，便于测试 */
export function trayMenuTemplate(locale: Locale, actions: TrayActions): TrayItem[] {
  const labels = TRAY_LABELS[locale]
  return [
    { label: labels.show, click: actions.show },
    { type: 'separator' },
    { label: labels.quit, click: actions.quit },
  ]
}
