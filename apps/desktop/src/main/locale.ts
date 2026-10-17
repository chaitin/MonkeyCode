/**
 * [INPUT]: 接收用户保存的语言偏好与 Electron 系统语言。
 * [OUTPUT]: 导出原生界面的 Locale 类型、语言解析函数和按语言的产品名。
 * [POS]: 主进程中英文文案的共同语言边界；不依赖 renderer 的 i18n 实例，也不引工作区包，测试直接加载。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 主进程没有 i18n 库：托盘菜单、下载通知这类原生文案只有中英两套，按 prefs.json 的 locale 选。

export type Locale = 'zh-CN' | 'en-US'

// 产品名跟文案语言走：中文叫「百智办公」，英文叫 MonkeyAI。包名、数据目录、协议头这些标识符仍是 MonkeyAI，
// 这里只管用户看见的名字；web 的兜底品牌（host-bridge 的 defaultBranding）、.desktop、InfoPlist.strings 和 NSIS 各自写同一个中文名。
const PRODUCT_NAME: Record<Locale, string> = { 'zh-CN': '百智办公', 'en-US': 'MonkeyAI' }

export function productName(locale: Locale): string {
  return PRODUCT_NAME[locale]
}

/** 偏好里的 locale 优先；没有或不认识时按系统语言，中文以外一律英文 */
export function resolveLocale(preferred: unknown, system: string): Locale {
  const value = typeof preferred === 'string' && preferred ? preferred : system
  return value.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}
