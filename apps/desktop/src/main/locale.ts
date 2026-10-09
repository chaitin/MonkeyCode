/**
 * [INPUT]: 接收用户保存的语言偏好与 Electron 系统语言。
 * [OUTPUT]: 导出原生界面的 Locale 类型和语言解析函数。
 * [POS]: 主进程中英文文案的共同语言边界；不依赖 renderer 的 i18n 实例。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 主进程没有 i18n 库：托盘菜单、下载通知这类原生文案只有中英两套，按 prefs.json 的 locale 选。

export type Locale = 'zh-CN' | 'en-US'

/** 偏好里的 locale 优先；没有或不认识时按系统语言，中文以外一律英文 */
export function resolveLocale(preferred: unknown, system: string): Locale {
  const value = typeof preferred === 'string' && preferred ? preferred : system
  return value.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}
