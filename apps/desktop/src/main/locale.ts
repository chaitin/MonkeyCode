/**
 * [INPUT]: 读取设备偏好、系统语言和宿主桥的桌面语言契约。
 * [OUTPUT]: 按 Electron 的就绪状态取得系统语言，提供设备语言匹配和默认产品名。
 * [POS]: 原生窗口与渲染进程共用匹配及品牌规则，启动恢复可独立取词。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { App } from 'electron'
import { defaultBranding, resolveDesktopLocale, type DesktopLocale } from '@monkeyai/host-bridge'

export type Locale = DesktopLocale

export interface OemBrand {
  id: string
  names: Record<'zh-CN' | 'en-US', string>
  tagline: Record<'zh' | 'en', string>
  comment: Record<'zh' | 'en', string>
  team: Record<'zh' | 'en', string>
  accent: string | null
  allowUserAccent: boolean
  allowUserBackground: boolean
  winkLogo: boolean
  serverUrl: string | null
  updateUrl: string | null
  support: { zh: string; en: string } | null
  background: { opacity: number; blur: number; hasImage: boolean } | null
}

declare const __MONKEYAI_OEM__: OemBrand

/** 现网默认值；构建期未注入时（测试、浏览器）用它，保证默认行为不变。 */
export const DEFAULT_OEM: Readonly<OemBrand> = {
  id: 'default',
  names: { 'zh-CN': '百智办公', 'en-US': 'MonkeyAI' },
  tagline: { zh: '企业级 AI 办公工作台', en: 'Enterprise AI Workspace' },
  // 现网 .desktop 的 Comment 与 tagline 文案不同（Workbench vs Workspace），按原样保留。
  comment: { zh: '企业 AI 办公工作台', en: 'Enterprise AI Workbench' },
  team: { zh: '', en: '' },
  accent: null,
  allowUserAccent: true,
  allowUserBackground: true,
  winkLogo: true,
  serverUrl: null,
  updateUrl: null,
  support: null,
  background: null,
}

/** 构建期注入的 OEM 常量；没有注入时回落到现网默认值。 */
export function oemBrand(): Readonly<OemBrand> {
  return typeof __MONKEYAI_OEM__ === 'undefined' ? DEFAULT_OEM : __MONKEYAI_OEM__
}

// 产品名跟文案语言走。由构建期注入的 OEM 常量提供：
// 默认 profile 是「百智办公 / MonkeyAI」，OEM profile 则是客户品牌。
// 包名、数据目录、协议头这些标识符不随品牌变，这里只管用户看见的名字。
// 经 oemBrand() 取值：Node 测试把本文件转译后在自定义 require 里执行，
// 那里没有 electron-vite 的 define，直接引用会抛 ReferenceError。


export function productName(locale: Locale): string {
  const brand = oemBrand()
  return brand.id === 'default' ? defaultBranding(locale).productName : brand.names[locale.startsWith('zh') ? 'zh-CN' : 'en-US']
}

export function resolveLocale(preferred: unknown, system: string, preview = true): Locale {
  return resolveDesktopLocale(preferred, [system], preview)
}

/** 启动恢复和工作台读取同一系统偏好顺序。Electron 就绪前不查询 Chromium 的 locale。 */
export function resolveDeviceLocale(preferred: unknown, host: Pick<App, 'getPreferredSystemLanguages' | 'getLocale' | 'isReady' | 'isPackaged'>): Locale {
  let system: string[] = []
  try { system = host.getPreferredSystemLanguages?.() ?? [] } catch { /* 部分宿主尚未初始化系统语言接口 */ }
  if (!system.length && host.isReady()) {
    try { system = [host.getLocale()].filter(Boolean) } catch { /* 宿主未提供该接口时使用 Intl */ }
  }
  if (!system.length) system = [Intl.DateTimeFormat().resolvedOptions().locale]
  return resolveDesktopLocale(preferred, system, !host.isPackaged)
}
