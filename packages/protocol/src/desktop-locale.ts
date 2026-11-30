/**
 * [INPUT]: 接收设备保存的界面语言和系统首选语言标签，按文种和地区识别中文。
 * [OUTPUT]: 提供桌面十种可选语言、Locale 类型、系统标签匹配与书写方向。
 * [POS]: 桌面宿主、渲染窗口和浏览器扩展共用的语言契约。各功能自己持有译文。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const DESKTOP_LOCALES = [
  { value: 'zh-CN', label: '简体中文', released: true },
  { value: 'en-US', label: 'English', released: true },
  { value: 'zh-TW', label: '繁體中文', released: true },
  { value: 'ja-JP', label: '日本語', released: true },
  { value: 'ko-KR', label: '한국어', released: true },
  { value: 'es-419', label: 'Español (Latinoamérica)', released: true },
  { value: 'fr-FR', label: 'Français', released: true },
  { value: 'de-DE', label: 'Deutsch', released: true },
  { value: 'ru-RU', label: 'Русский', released: true },
  { value: 'ar', label: 'العربية', released: true },
] as const

export type DesktopLocale = typeof DESKTOP_LOCALES[number]['value']

export function isDesktopLocale(value: unknown): value is DesktopLocale {
  return DESKTOP_LOCALES.some(option => option.value === value)
}

/** 系统常返回带地区或文种的标签。显式的 Hans/Hant 比地区更精确。 */
function matchSystemLocale(tag: string): DesktopLocale | undefined {
  const [language, ...subtags] = tag.trim().replaceAll('_', '-').toLowerCase().split('-')
  if (language === 'zh') {
    for (const part of subtags) {
      // 单字符子标签开始扩展或私用段，其中的地区代码不决定界面文种。
      if (part.length === 1) break
      if (part === 'hans') return 'zh-CN'
      if (['hant', 'tw', 'hk', 'mo'].includes(part)) return 'zh-TW'
    }
    return 'zh-CN'
  }
  return DESKTOP_LOCALES.find(option => option.value.split('-')[0] === language)?.value
}

/** 普通构建按语言清单匹配，本机的显式选择优先于系统首选语言。 */
export function resolveDesktopLocale(preferred: unknown, system: readonly string[], preview: boolean): DesktopLocale {
  const available = (locale: DesktopLocale) => preview || DESKTOP_LOCALES.some(item => item.value === locale && item.released)
  if (isDesktopLocale(preferred) && available(preferred)) return preferred
  for (const tag of system) {
    const locale = matchSystemLocale(tag)
    if (locale && available(locale)) return locale
  }
  return 'zh-CN'
}

export function desktopLanguageDirection(locale: DesktopLocale): 'ltr' | 'rtl' {
  return locale === 'ar' ? 'rtl' : 'ltr'
}
