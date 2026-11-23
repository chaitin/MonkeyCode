/**
 * [INPUT]: 依赖 Babel 在打包时内联的 APP_OEM_JSON。
 * [OUTPUT]: 提供 OEM 品牌常量、按语言取文案与默认背景资源。
 * [POS]: 全应用唯一的 OEM 入口；app-name、config、store/ui 都从这里取值。
 * [PROTOCOL]: 变更时更新此头部，然后检查 docs/research/CLIENT-BRANDING/ 与 guidelines.md
 */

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

/** 现网默认值；未注入（开发态直接跑 Metro）时用它，行为与现网一致。 */
const DEFAULT: OemBrand = {
  id: 'default',
  names: { 'zh-CN': '百智办公', 'en-US': 'MonkeyAI' },
  tagline: { zh: '企业级 AI 办公工作台', en: 'Enterprise AI Workspace' },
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

function parse(injected: string | undefined): OemBrand {
  if (!injected || !injected.trim()) return DEFAULT
  try {
    const value = JSON.parse(injected) as Partial<OemBrand>
    return { ...DEFAULT, ...value, names: { ...DEFAULT.names, ...value.names }, tagline: { ...DEFAULT.tagline, ...value.tagline }, comment: { ...DEFAULT.comment, ...value.comment }, team: { ...DEFAULT.team, ...value.team } }
  } catch {
    // 内联值坏掉不该让应用起不来：回落到现网品牌，症状是「名字没换」而不是白屏。
    return DEFAULT
  }
}

export const OEM: OemBrand = parse(process.env.APP_OEM_JSON)

/** 中文任何变体都算 zh，与 app-name.ts 的判断口径一致。 */
function isChinese(locale: string | null | undefined): boolean {
  if (!locale) return false
  return locale.toLowerCase().replace(/_/g, '-').split('-')[0] === 'zh'
}

export function oemName(locale: string | null | undefined): string {
  return isChinese(locale) ? OEM.names['zh-CN'] : OEM.names['en-US']
}

export function oemTagline(locale: string | null | undefined): string {
  return isChinese(locale) ? OEM.tagline.zh : OEM.tagline.en
}

export function oemTeam(locale: string | null | undefined): string {
  return isChinese(locale) ? OEM.team.zh : OEM.team.en
}

export function oemSupport(locale: string | null | undefined): string | null {
  if (!OEM.support) return null
  const text = isChinese(locale) ? OEM.support.zh : OEM.support.en
  return text && text.trim() ? text : null
}
