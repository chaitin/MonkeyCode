/**
 * [INPUT]: 依赖中英文界面资源、品牌文案与 Markdown 语言适配。
 * [OUTPUT]: 提供语言列表、i18n 初始化与语言切换。
 * [POS]: Web 界面的语言装配入口；服务器名称由页面插值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import type { Locale } from '@/shared/prefs/store'
import { applyMarkdownLocale } from '@/shared/markdown/i18n'
import zhCN from './locales/zh-CN'
import enUS from './locales/en-US'
import { brandingEn, brandingZh } from './locales/branding'
import { scheduleEn, scheduleZh } from './locales/schedules'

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
      'zh-CN': { shell: { ...zhCN, branding: brandingZh, schedule: scheduleZh } },
      'en-US': { shell: { ...enUS, branding: brandingEn, schedule: scheduleEn } },
    },
    interpolation: { escapeValue: false },
  })
}

export function setLocale(locale: Locale): void {
  applyMarkdownLocale(locale)
  void i18next.changeLanguage(locale)
}
