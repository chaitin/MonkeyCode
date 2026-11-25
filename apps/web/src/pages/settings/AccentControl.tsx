/**
 * [INPUT]: 依赖外观偏好、主题色预设、共享调色盘和 beUI 色块选择器。
 * [OUTPUT]: 用原组件展示浅环色点；选中环按原组件的小弧度弹簧跳到下一色。自定义色由共享调色盘取色。
 * [POS]: 外观设置中的主题色控件。色值仍由色块自己的 data-accent 提供，不在这里重写。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId } from 'react'
import { ColorField } from '@/shared/ui/ColorField'
import { useTranslation } from 'react-i18next'
import { ColorSelector, ColorSelectorItem, ColorSelectorLabel, ColorSelectorList } from '@monkeyai/ui/components/color-selector'
import { ACCENTS, usePrefs } from '@/shared/prefs/store'
import { useEffectiveAppearance } from '@/shared/theme/useEffectiveAppearance'
import { oemBrand } from '@/entities/branding/oem'

function normalizeHex(value: string): string | null {
  const hex = value.trim().replace(/^#/, '')
  if (/^[0-9a-f]{6}$/i.test(hex)) return `#${hex.toUpperCase()}`
  if (/^[0-9a-f]{3}$/i.test(hex)) return `#${[...hex].map(char => char + char).join('').toUpperCase()}`
  return null
}

export function AccentControl() {
  const { t } = useTranslation()
  const customId = useId()
  const hintId = useId()
  const accent = usePrefs(s => s.accent)
  const customAccent = usePrefs(s => s.customAccent)
  const update = usePrefs(s => s.update)
  // 色块显示「实际生效的强调色」而不是偏好原值：默认偏好是 brand（跟随 profile），
  // 直接交给选择器会让所有色块都不选中。
  const effective = useEffectiveAppearance()
  const brandColor = oemBrand().accent
  const shown = effective.accentSource === 'brand' ? 'brand' : effective.accentKind === 'hex' ? 'custom' : effective.accent
  const shownCustom = effective.accentKind === 'hex' ? effective.accent : customAccent

  function apply(value: string) {
    const normalized = normalizeHex(value)
    if (normalized && normalized !== customAccent) update({ accent: 'custom', customAccent: normalized })
    return normalized
  }

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <ColorSelector className="flex min-w-0 flex-wrap items-center gap-5" value={shown} onValueChange={value => {
        if ((brandColor && value === 'brand') || value === 'custom' || ACCENTS.includes(value as (typeof ACCENTS)[number])) update({ accent: value as typeof accent })
      }}>
        <ColorSelectorLabel className="mb-0">{t('settings.appearance.accent')}</ColorSelectorLabel>
        <ColorSelectorList>
          {brandColor && <ColorSelectorItem value="brand" color={brandColor} label={t('settings.appearance.brandAccent')} />}
          {ACCENTS.map(id => {
            const name = t(`settings.appearance.accents.${id}`)
            return (
              <span key={id} data-accent={id} className="inline-flex">
                <ColorSelectorItem value={id} color="var(--primary)" label={name} data-accent={id} />
              </span>
            )
          })}
          <div className="ml-1 flex items-center gap-2 border-l border-border pl-3">
            <ColorSelectorItem id={customId} value="custom" color={customAccent} label={t('settings.appearance.customAccent')} />
            <label htmlFor={customId} className="cursor-pointer text-xs text-muted-foreground">{t('settings.appearance.customAccent')}</label>
          </div>
        </ColorSelectorList>
      </ColorSelector>
      {shown === 'custom' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <ColorField label={t('settings.appearance.pickAccent')} value={shownCustom} onChange={apply} />
          <p id={hintId} className="max-w-md text-xs text-muted-foreground">{t('settings.appearance.customAccentHint')}</p>
        </div>
      )}
    </section>
  )
}
