/**
 * [INPUT]: 依赖共享弹窗、按钮、i18n、宿主外链、consultUrl 与随包二维码；调用方传入 placement。
 * [OUTPUT]: 提供 SupportContacts，展示微信群、二维码放大与咨询购买入口。
 * [POS]: 关于与反馈共用的联系卡片；placement 标记咨询来源，compact 仅控制布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUpRight01Icon, CustomerService01Icon, WechatIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { cn } from '@monkeyai/ui/lib/utils'
import { host } from '@/services/host'
import { consultUrl } from '@/shared/links'
import { notifyError } from '@/shared/notify-error'
import wechatGroupQr from './wechat-group.png'

export function SupportContacts({ placement, compact = false }: { placement: 'about' | 'feedback'; compact?: boolean }) {
  const { t } = useTranslation()
  const [previewOpen, setPreviewOpen] = useState(false)

  return (
    <>
      <div className={cn('grid min-w-0', compact ? 'grid-cols-1 gap-5' : 'grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-4')}>
        <section aria-label={t('support.communityTitle')} className={cn('flex min-w-0 gap-4', compact ? 'flex-col' : 'flex-wrap items-center rounded-xl border border-border bg-muted/20 p-5')}>
          <div className={cn('flex min-w-32 items-center gap-3', !compact && 'flex-1')}>
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-text/10 text-primary-text" aria-hidden="true">
              <HugeiconsIcon icon={WechatIcon} size={20} />
            </span>
            <h3 className="text-sm font-medium">{t('support.communityTitle')}</h3>
          </div>
          <button
            type="button"
            aria-label={t('support.enlargeQr')}
            aria-haspopup="dialog"
            className="mx-auto flex cursor-zoom-in items-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:ring-offset-background"
            onClick={() => setPreviewOpen(true)}
          >
            {/* ---- 二维码保留原图与白色静区，深色主题也不反相。 ---- */}
            <span className="rounded-lg bg-white p-2">
              <img src={wechatGroupQr} alt={t('support.qrAlt')} width={396} height={396} className="size-36" draggable={false} />
            </span>
          </button>
        </section>
        <section aria-label={t('support.consultTitle')} className={cn('flex min-w-0 flex-col gap-4', compact ? 'border-t border-border pt-5' : 'rounded-xl border border-border bg-muted/20 p-5')}>
          <div className="flex items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-text/10 text-primary-text" aria-hidden="true">
              <HugeiconsIcon icon={CustomerService01Icon} size={20} />
            </span>
            <h3 className="text-sm font-medium">{t('support.consultTitle')}</h3>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('support.consultHint')}</p>
          <Button type="button" variant="outline" className="mt-auto w-full justify-between" onClick={() => void host.openExternal(consultUrl(placement)).catch(error => notifyError(error))}>
            {t('support.consultAction')}
            <HugeiconsIcon icon={ArrowUpRight01Icon} size={16} aria-hidden="true" />
          </Button>
        </section>
      </div>
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="sm:max-w-sm" closeLabel={t('support.closeQr')}>
          <DialogHeader>
            <DialogTitle>{t('support.communityTitle')}</DialogTitle>
            <DialogDescription>{t('support.scanHint')}</DialogDescription>
          </DialogHeader>
          <div className="mx-auto w-full max-w-80 rounded-xl bg-white p-4">
            <img src={wechatGroupQr} alt={t('support.qrAlt')} width={396} height={396} className="h-auto w-full" draggable={false} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
