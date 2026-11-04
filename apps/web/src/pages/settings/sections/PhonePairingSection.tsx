/**
 * [INPUT]: 依赖共享按钮、扫码图标、官网下载地址、宿主外链、二维码渲染与手机配对弹窗。
 * [OUTPUT]: 左侧以编号和连接线紧凑排列下载、登录两步，下载二维码独立放在右侧，不撑高第一步。
 * [POS]: 设备页本机与其他设备之间的手机 APP 分区；两步可独立操作，不将打开下载页视为已安装。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { QrCodeIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { MOBILE_APP_DOWNLOAD_URL } from '@/shared/links'
import { host } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { PhonePairingDialog } from './PhonePairingDialog'
import { pairingQrSvg } from './pairing-qr'

export function PhonePairingSection() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const downloadQr = useMemo(() => pairingQrSvg(MOBILE_APP_DOWNLOAD_URL, 96), [])

  return (
    <section aria-label={t('settings.pairing.title')} className="space-y-3">
      <h3 className="text-xs font-medium text-muted-foreground">{t('settings.pairing.title')}</h3>
      <div className="grid items-start gap-5 rounded-lg bg-muted/35 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:px-5">
        <ol className="min-w-0">
          <li className="relative grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-3 pb-6">
            <span aria-hidden="true" className="absolute bottom-0 left-3 top-6 w-px -translate-x-1/2 bg-border" />
            <span aria-hidden="true" className="relative flex size-6 items-center justify-center rounded-full border border-border bg-background text-xs font-medium text-muted-foreground">1</span>
            <div className="min-w-0 space-y-1">
              <span className="text-sm">{t('settings.pairing.downloadTitle')}</span>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('settings.pairing.downloadBrowserPrefix')}{' '}
                <a href={MOBILE_APP_DOWNLOAD_URL} className="break-all underline underline-offset-2 hover:text-foreground" onClick={event => {
                  event.preventDefault()
                  void host.openExternal(MOBILE_APP_DOWNLOAD_URL).catch(notifyError)
                }}>{MOBILE_APP_DOWNLOAD_URL}</a>
                {' '}{t('settings.pairing.downloadBrowserOr')}{' '}{t('settings.pairing.downloadHint')}
              </p>
            </div>
          </li>
          <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-3">
            <span aria-hidden="true" className="relative flex size-6 items-center justify-center rounded-full border border-border bg-background text-xs font-medium text-muted-foreground">2</span>
            <div className="min-w-0 space-y-1">
              <span className="text-sm">{t('settings.pairing.quickSignIn')}</span>
              <p className="text-xs leading-relaxed text-muted-foreground">{t('settings.pairing.introduction')}</p>
            </div>
            <Button variant="outline" className="col-start-2 mt-2 justify-self-start" aria-haspopup="dialog" onClick={() => setOpen(true)}>
              <HugeiconsIcon icon={QrCodeIcon} size={16} />
              {t('settings.pairing.start')}
            </Button>
          </li>
        </ol>
        <div className="ml-9 size-[112px] shrink-0 rounded-lg bg-white p-[8px] sm:ml-0" role="img" aria-label={t('settings.pairing.downloadQrLabel')} dangerouslySetInnerHTML={{ __html: downloadQr }} />
      </div>
      {open && <PhonePairingDialog onClose={() => setOpen(false)} />}
    </section>
  )
}
