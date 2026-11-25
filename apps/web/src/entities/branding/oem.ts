/**
 * [INPUT]: 由 Vite 的 define 注入 __MONKEYAI_OEM__ 与 __MONKEYAI_OEM_BACKGROUND__。
 * [OUTPUT]: 提供渲染层可见的 OEM 常量类型与运行期回落。
 * [POS]: 前端类型边界；测试与浏览器版没有注入时靠 DECLARED 兜底。
 * [PROTOCOL]: 变更时更新此头部，然后检查 docs/research/CLIENT-BRANDING/ 与 guidelines.md
 */
export interface OemBrand {
  id: string
  names: Record<'zh-CN' | 'en-US', string>
  comment: Record<'zh' | 'en', string>
  team: Record<'zh' | 'en', string>
  accent: string | null
  allowUserAccent: boolean
  forceColorTheme?: 'light' | 'dark'
  allowUserBackground: boolean
  acceptBrandOverride: boolean
  allowCustomUrl: boolean
  serverUrl: string | null
  updateUrl: string | null
  background: { opacity: number; blur: number; hasImage: boolean } | null
}

declare const __MONKEYAI_OEM__: OemBrand
declare const __MONKEYAI_OEM_BACKGROUND__: string | null
declare const __MONKEYAI_OEM_BRAND_LOGO__: string | null

export function oemBrandLogoUrl(): string | null {
  return typeof __MONKEYAI_OEM_BRAND_LOGO__ === 'undefined' ? null : __MONKEYAI_OEM_BRAND_LOGO__
}

const DECLARED: OemBrand = {
  id: 'default',
  names: { 'zh-CN': '百智办公', 'en-US': 'MonkeyAI' },
  comment: { zh: '企业 AI 办公工作台', en: 'Enterprise AI Workbench' },
  team: { zh: '', en: '' },
  accent: null,
  allowUserAccent: true,
  allowUserBackground: true,
  acceptBrandOverride: false,
  allowCustomUrl: false,
  serverUrl: null,
  updateUrl: null,
  background: null,
}

export function oemBrand(): OemBrand {
  return typeof __MONKEYAI_OEM__ === 'undefined' ? DECLARED : __MONKEYAI_OEM__
}

/** 构建期注入的背景图地址；没有品牌背景时为 null。 */
export function oemBackgroundUrl(): string | null {
  return typeof __MONKEYAI_OEM_BACKGROUND__ === 'undefined' ? null : __MONKEYAI_OEM_BACKGROUND__
}

/** 按界面语言取 OEM 文案；中文任何变体都算 zh。 */
export function oemText(locale: string): { name: string; team: string } {
  const brand = oemBrand()
  const zh = locale.toLowerCase().startsWith('zh')
  const key = zh ? 'zh-CN' : 'en-US'
  const short = zh ? 'zh' : 'en'
  return {
    name: brand.names[key],
    team: brand.team[short],
  }
}
