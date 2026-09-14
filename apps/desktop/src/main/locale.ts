// 主进程没有 i18n 库：托盘菜单、下载通知这类原生文案只有中英两套，按 prefs.json 的 locale 选。

export type Locale = 'zh-CN' | 'en-US'

/** 偏好里的 locale 优先；没有或不认识时按系统语言，中文以外一律英文 */
export function resolveLocale(preferred: unknown, system: string): Locale {
  const value = typeof preferred === 'string' && preferred ? preferred : system
  return value.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}
