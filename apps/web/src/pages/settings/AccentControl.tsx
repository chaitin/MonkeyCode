/**
 * [INPUT]: 依赖外观偏好、主题色预设和原生取色器。
 * [OUTPUT]: 展示预设色块与自定义入口，提供即时取色、色号输入和无效草稿恢复。
 * [POS]: 外观设置中的紧凑主题色控件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RadioGroup, RadioGroupItem } from '@monkeyai/ui/components/radio-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { ACCENTS, usePrefs } from '@/shared/prefs/store'

function normalizeHex(value: string): string | null {
  const hex = value.trim().replace(/^#/, '')
  if (/^[0-9a-f]{6}$/i.test(hex)) return `#${hex.toUpperCase()}`
  if (/^[0-9a-f]{3}$/i.test(hex)) return `#${[...hex].map(char => char + char).join('').toUpperCase()}`
  return null
}

export function AccentControl() {
  const { t } = useTranslation()
  const labelId = useId()
  const customId = useId()
  const hintId = useId()
  const accent = usePrefs(s => s.accent)
  const customAccent = usePrefs(s => s.customAccent)
  const update = usePrefs(s => s.update)
  const [draft, setDraft] = useState(customAccent)
  useEffect(() => setDraft(customAccent), [customAccent])

  function apply(value: string) {
    const normalized = normalizeHex(value)
    if (normalized && normalized !== customAccent) update({ accent: 'custom', customAccent: normalized })
    return normalized
  }

  return (
    <section className="flex flex-col gap-3">
      <h3 id={labelId} className="text-sm font-medium">{t('settings.appearance.accent')}</h3>
      <RadioGroup aria-labelledby={labelId} value={accent} className="flex w-auto flex-wrap items-center gap-2.5"
        onValueChange={value => {
          if (value === 'custom' || ACCENTS.includes(value as (typeof ACCENTS)[number])) update({ accent: value as typeof accent })
        }}>
        {ACCENTS.map(id => {
          const name = t(`settings.appearance.accents.${id}`)
          return (
            <Tooltip key={id}>
              <TooltipTrigger render={<RadioGroupItem value={id} data-accent={id} aria-label={name}
                className="size-7 cursor-pointer border-foreground/10 bg-primary after:-inset-1 dark:bg-primary data-checked:border-foreground/10 data-checked:outline-2 data-checked:outline-offset-2 data-checked:outline-solid data-checked:outline-primary" />} />
              <TooltipContent side="bottom">{name}</TooltipContent>
            </Tooltip>
          )
        })}
        <div className="ml-1 flex items-center gap-2 border-l border-border pl-3">
          <RadioGroupItem id={customId} value="custom" aria-label={t('settings.appearance.customAccent')}
            className="size-7 cursor-pointer border-foreground/10 after:-inset-1 data-checked:outline-2 data-checked:outline-offset-2 data-checked:outline-solid data-checked:outline-primary [&_[data-slot=radio-group-indicator]]:hidden"
            style={{ background: accent === 'custom' ? customAccent : 'conic-gradient(from 45deg, #f9a8d4, #c4b5fd, #93c5fd, #99f6e4, #fde68a, #f9a8d4)' }} />
          <label htmlFor={customId} className="cursor-pointer text-xs text-muted-foreground">{t('settings.appearance.customAccent')}</label>
        </div>
      </RadioGroup>
      {accent === 'custom' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex h-10 items-center gap-2 rounded-xl border border-border bg-background px-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20">
            <span className="relative size-6 shrink-0 overflow-hidden rounded-md border border-foreground/10" style={{ background: customAccent }}>
              <input type="color" value={customAccent} aria-label={t('settings.appearance.pickAccent')}
                className="absolute inset-0 size-full cursor-pointer opacity-0" onChange={event => apply(event.target.value)} />
            </span>
            <input type="text" value={draft} aria-label={t('settings.appearance.accentHex')} aria-describedby={hintId}
              spellCheck={false} autoComplete="off" maxLength={7}
              className="w-22 bg-transparent font-mono text-xs uppercase text-foreground outline-none"
              onChange={event => {
                const value = event.target.value
                setDraft(value)
                if (/^#?[0-9a-f]{6}$/i.test(value)) apply(value)
              }}
              onBlur={() => setDraft(apply(draft) ?? customAccent)}
              onKeyDown={event => {
                if (event.key === 'Enter') event.currentTarget.blur()
                if (event.key === 'Escape') { event.stopPropagation(); setDraft(customAccent) }
              }} />
          </div>
          <p id={hintId} className="text-xs text-muted-foreground">{t('settings.appearance.customAccentHint')}</p>
        </div>
      )}
    </section>
  )
}
