import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import type { Locale } from '@/shared/prefs/store'
import { applyMarkdownLocale } from '@/shared/markdown/i18n'
import zhCN from './locales/zh-CN'
import enUS from './locales/en-US'

export const LOCALES: { value: Locale; label: string }[] = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en-US', label: 'English' },
]

export async function initI18n(locale: Locale): Promise<void> {
  applyMarkdownLocale(locale)
  await i18next.use(initReactI18next).init({
    lng: locale,
    fallbackLng: 'zh-CN',
    defaultNS: 'shell',
    resources: {
      'zh-CN': { shell: zhCN },
      'en-US': { shell: enUS },
    },
    interpolation: { escapeValue: false },
  })
}

export function setLocale(locale: Locale): void {
  applyMarkdownLocale(locale)
  void i18next.changeLanguage(locale)
}
