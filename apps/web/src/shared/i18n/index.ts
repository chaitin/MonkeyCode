/**
 * [INPUT]: 读取宿主语言契约、随包词表与 Markdown 语言适配。
 * [OUTPUT]: 提供可选语言、i18n 初始化、单窗口切换和显式语言偏好保存。
 * [POS]: 每个窗口独立应用文案与文字方向，连续切换以最后一次选择为准。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { toast } from 'sonner'
import { usePrefs } from '@/shared/prefs/store'
import { DESKTOP_LOCALES, desktopLanguageDirection, isDesktopLocale, type DesktopLocale as Locale } from '@monkeyai/host-bridge'
import { applyMarkdownLocale } from '@/shared/markdown/i18n'
import zhCN from './locales/zh-CN'
import enUS from './locales/en-US'
import { brandingEn, brandingZh } from './locales/branding'
import { scheduleEn, scheduleZh } from './locales/schedules'

export const LOCALES = DESKTOP_LOCALES.filter(option => option.released || import.meta.env.DEV)

const loaders = {
  'zh-TW': () => import('./locales/zh-TW'),
  'ja-JP': () => import('./locales/ja-JP'),
  'ko-KR': () => import('./locales/ko-KR'),
  'es-419': () => import('./locales/es-419'),
  'fr-FR': () => import('./locales/fr-FR'),
  'de-DE': () => import('./locales/de-DE'),
  'ru-RU': () => import('./locales/ru-RU'),
  ar: () => import('./locales/ar'),
} satisfies Record<Exclude<Locale, 'zh-CN' | 'en-US'>, () => Promise<{ default: object }>>

function applyDocumentLanguage(locale: Locale): void {
  document.documentElement.lang = locale
  document.documentElement.dir = desktopLanguageDirection(locale)
  applyMarkdownLocale(locale)
}

export async function initI18n(locale: Locale): Promise<Locale> {
  await i18next.use(initReactI18next).init({
    lng: 'zh-CN',
    load: 'currentOnly',
    fallbackLng: 'zh-CN',
    defaultNS: 'shell',
    resources: {
      'zh-CN': { shell: { ...zhCN, branding: brandingZh, schedule: scheduleZh } },
      'en-US': { shell: { ...enUS, branding: brandingEn, schedule: scheduleEn } },
    },
    interpolation: { escapeValue: false },
  })
  // 首次加载资源失败也要保留可用的设置入口，让用户重选或重新加载。
  try {
    await setLocale(locale)
    return locale
  } catch (error) {
    if (locale === 'zh-CN') throw error
    await setLocale('zh-CN')
    return 'zh-CN'
  }
}

let selection = 0
export async function setLocale(locale: Locale): Promise<boolean> {
  const request = ++selection
  if (locale !== 'zh-CN' && locale !== 'en-US' && !i18next.hasResourceBundle(locale, 'shell')) {
    try {
      const pack = await loaders[locale]()
      if (request !== selection) return false
      i18next.addResourceBundle(locale, 'shell', pack.default)
    } catch (error) {
      if (request !== selection) return false
      throw error
    }
  }
  if (i18next.language !== locale) await i18next.changeLanguage(locale)
  if (request !== selection) return false
  applyDocumentLanguage(locale)
  return true
}

/** 显式选择成功后才通知其他窗口。收到广播的窗口不写回设备偏好。 */
export async function selectLocale(locale: Locale): Promise<void> {
  const previous = i18next.language
  let appliedRequest: number | undefined
  try {
    if (!await setLocale(locale)) return
    appliedRequest = selection
    await usePrefs.getState().saveLocale(locale)
  } catch {
    if (appliedRequest !== undefined && appliedRequest !== selection) return
    if (appliedRequest !== undefined && isDesktopLocale(previous)) await setLocale(previous)
    toast.error(i18next.t(appliedRequest === undefined ? 'common.languageLoadFailed' : 'common.languageSaveFailed'))
  }
}
