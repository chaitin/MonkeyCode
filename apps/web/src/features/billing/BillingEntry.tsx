import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Coins01Icon } from '@hugeicons/core-free-icons'
import { SidebarMenuButton, SidebarMenuItem } from '@monkeyai/ui/components/sidebar'
import { useBilling } from './store'
import { creditStatus, formatCredits, formatCreditsShort } from './format'

export function BillingEntry({ onOpen, active }: { onOpen(): void; active: boolean }) {
  const { t, i18n } = useTranslation()
  const overview = useBilling(s => s.overview)
  const error = useBilling(s => s.overviewIssue)
  if (error === 'unsupported') return null
  const status = overview && !error ? creditStatus(overview) : 'normal'
  const value = status === 'disabled' ? t('billing.disabled') : overview ? formatCreditsShort(overview.account.available, i18n.language) : '—'
  // 行里只给两位小数，完整精度放进 title 和读屏标签
  const exact = status === 'disabled' || !overview ? value : formatCredits(overview.account.available, i18n.language)
  const warning = ['low', 'reserved', 'insufficient'].includes(status)
  const label = [t('billing.available'), exact, error ? t('billing.stale') : warning ? t(`billing.status.${status}`) : ''].filter(Boolean).join(' · ')
  return (
    <SidebarMenuItem>
      <SidebarMenuButton isActive={active} aria-haspopup="dialog" aria-expanded={active} aria-label={label} title={label} onClick={onOpen}>
        <HugeiconsIcon icon={Coins01Icon} size={16} />
        <span>{t('billing.credits')}</span>
        <span className="ml-auto min-w-0 truncate text-xs tabular-nums">{value}</span>
        {(error || warning) && <span aria-hidden="true" className={error ? 'text-muted-foreground' : 'text-amber-700 dark:text-amber-400'}>!</span>}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}
