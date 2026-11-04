/**
 * [INPUT]: 依赖共享按钮、二维码图标与手机配对弹窗。
 * [OUTPUT]: 以手机 APP 名称为分区标题，提供扫码快速登录介绍和右侧入口；点击后才创建配对。
 * [POS]: 设备页本机与其他设备之间的分区，复用本机分区的淡底色与标题样式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { QrCodeIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { PhonePairingDialog } from './PhonePairingDialog'

export function PhonePairingSection() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)

  return (
    <section aria-label={t('settings.pairing.title')} className="space-y-3">
      <h3 className="text-xs font-medium text-muted-foreground">{t('settings.pairing.title')}</h3>
      <div className="flex items-center justify-between gap-4 rounded-lg bg-muted/35 px-4 py-4 max-sm:flex-col max-sm:items-start">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">{t('settings.pairing.quickSignIn')}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.pairing.introduction')}</p>
        </div>
        <Button size="sm" variant="outline" className="shrink-0" onClick={() => setOpen(true)}>
          <HugeiconsIcon icon={QrCodeIcon} size={16} />
          {t('settings.pairing.start')}
        </Button>
      </div>
      {open && <PhonePairingDialog onClose={() => setOpen(false)} />}
    </section>
  )
}
