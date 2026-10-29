/**
 * [INPUT]: 依赖积分金额、两种精度的格式化、共享 Popover/Button、剪贴板和双语反馈。
 * [OUTPUT]: 提供 CreditBalance，展示两位小数余额并支持查看、复制完整精度。
 * [POS]: BillingPanel 的余额读数；整数与小数分层显示，展示舍入不改变账户原始精度。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Copy01Icon } from '@hugeicons/core-free-icons'
import { toast } from 'sonner'
import type { CreditAmount } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@monkeyai/ui/components/popover'
import { formatCreditBalance, formatCredits } from './format'

export function CreditBalance({ value }: { value: CreditAmount }) {
  const { t, i18n } = useTranslation()
  const { comparison, integer, fraction } = formatCreditBalance(value, i18n.language)
  const exact = formatCredits(value, i18n.language)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(t('billing.balanceCopied'))
    } catch {
      toast.error(t('billing.copyFailed'))
    }
  }
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        aria-label={t('billing.viewExactBalance', { value: comparison + integer + fraction })}
        className="min-w-0 max-w-full cursor-pointer rounded-sm text-left text-3xl font-medium tracking-tight tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <span className="break-all">{comparison}{integer}</span><span className="text-lg font-normal text-muted-foreground">{fraction}</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-56 max-w-[calc(100vw-2rem)] space-y-2">
        <div className="flex items-center justify-between gap-4">
          <PopoverTitle className="font-normal text-muted-foreground">{t('billing.exactBalance')}</PopoverTitle>
          <Button variant="ghost" size="icon-sm" aria-label={t('billing.copyBalance')} onClick={() => void copy()}>
            <HugeiconsIcon icon={Copy01Icon} size={16} />
          </Button>
        </div>
        <p className="break-all font-medium tabular-nums select-text">{exact} <span className="font-normal text-muted-foreground">{t('billing.credits')}</span></p>
      </PopoverContent>
    </Popover>
  )
}
