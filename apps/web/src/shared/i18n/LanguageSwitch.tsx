import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Globe02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@monkeyai/ui/components/dropdown-menu'
import { usePrefs, type Locale } from '@/shared/prefs/store'
import { LOCALES, setLocale } from '@/shared/i18n'

export function LanguageSwitch({ className }: { className?: string }) {
  const { t } = useTranslation()
  const locale = usePrefs((s) => s.locale)
  const update = usePrefs((s) => s.update)
  const current = LOCALES.find((l) => l.value === locale)?.label ?? locale

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className={className} aria-label={t('nav.language')} />}>
        <HugeiconsIcon icon={Globe02Icon} size={16} />
        {current}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={(value) => {
            update({ locale: value as Locale })
            setLocale(value as Locale)
          }}
        >
          {LOCALES.map((l) => (
            <DropdownMenuRadioItem key={l.value} value={l.value}>
              {l.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
