/**
 * [INPUT]: 依赖 OEM 常量、服务端品牌与设备级外观偏好。
 * [OUTPUT]: 输出实际生效的强调色与背景，并标明来源。
 * [POS]: 外观三来源（服务端 > OEM > 用户）的合并接缝；渲染层只读这里。
 * [PROTOCOL]: 变更时更新此头部，然后检查 docs/research/CLIENT-BRANDING/ 与 guidelines.md
 */
import { useMemo } from 'react'
import { DEFAULT_BACKGROUND_OPTIONS, type CustomBackground } from '@monkeyai/host-bridge'
import { oemBackgroundUrl, oemBrand } from '@/entities/branding/oem'
import { useBranding } from '@/entities/branding/useBranding'
import { usePrefs } from '@/shared/prefs/store'

export type AccentSource = 'server' | 'brand' | 'user' | 'default'

export interface EffectiveAppearance {
  /** 预设标识，或 #rrggbb 的自由色 */
  accent: string
  /** preset 走 data-accent；hex 走 custom 通道写 CSS 变量 */
  accentKind: 'preset' | 'hex'
  accentSource: AccentSource
  /** 用户或品牌背景；品牌背景以 CustomBackground 形状给出，image 是构建期 URL */
  background: CustomBackground | null
  /** 背景来源，用于设置页说明是「团队配置」还是「你设置的」 */
  backgroundSource: 'user' | 'brand' | null
}

const HEX = /^#[0-9a-f]{6}$/i

function pickAccent(
  serverAccent: string | null,
  brandAccent: string | null,
  allowUser: boolean,
  preference: string,
  custom: string,
): { accent: string; accentKind: 'preset' | 'hex'; accentSource: AccentSource } {
  if (!brandAccent && allowUser && serverAccent) return { accent: serverAccent, accentKind: HEX.test(serverAccent) ? 'hex' : 'preset', accentSource: 'server' }
  if (brandAccent && (!allowUser || preference === 'brand')) return { accent: brandAccent, accentKind: 'hex', accentSource: 'brand' }
  // 锁定时不读用户值：这正是「锁」的全部含义。
  if (allowUser && preference && preference !== 'brand') {
    if (preference === 'custom') return { accent: custom, accentKind: 'hex', accentSource: 'user' }
    return { accent: preference, accentKind: 'preset', accentSource: 'user' }
  }
  return { accent: 'ink', accentKind: 'preset', accentSource: 'default' }
}

/**
 * 实际生效的外观。
 *
 * 品牌色锁定时强制使用，解锁时作为可重新选中的第一个预设。
 * 锁的含义是「不读用户值」，不是删除用户值——将来换成可编辑构建，用户的选择还在。
 */
export function useEffectiveAppearance(): EffectiveAppearance {
  const brand = oemBrand()
  const branding = useBranding()
  const accentPref = usePrefs(state => state.accent)
  const customAccent = usePrefs(state => state.customAccent)
  const userBackground = usePrefs(state => state.customBackground)
  const brandBackgroundUrl = oemBackgroundUrl()
  // 服务端 accent_color 是 05 §5.5 预留字段；旧服务端没有，取不到时按 null。
  const serverAccent = (branding as { accentColor?: string | null }).accentColor ?? null

  return useMemo(() => {
    const { accent, accentKind, accentSource } = pickAccent(serverAccent, brand.accent, brand.allowUserAccent, accentPref, customAccent)
    const options = brand.background
      ? { opacity: brand.background.opacity, blur: brand.background.blur }
      : DEFAULT_BACKGROUND_OPTIONS
    const brandBackground = brandBackgroundUrl
      ? { ...DEFAULT_BACKGROUND_OPTIONS, ...options, image: brandBackgroundUrl }
      : null
    const userAllowed = brand.allowUserBackground
    const background = userAllowed && userBackground ? userBackground : brandBackground
    const backgroundSource = userAllowed && userBackground ? 'user' : brandBackground ? 'brand' : null
    return { accent, accentKind, accentSource, background, backgroundSource } as EffectiveAppearance
  }, [serverAccent, brand, accentPref, customAccent, userBackground, brandBackgroundUrl])
}
