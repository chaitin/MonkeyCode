/**
 * [INPUT]: 依赖当前配对会话与阶段、二维码渲染、官网下载地址、宿主外链与配对形态开关。
 * [OUTPUT]: 下载 APP、扫码快速登录两步加右侧单个二维码位的共享面板；向导形态下第一步完成时编号变勾并填充主题色，内容以抽屉方式收起、第二步展开，二维码淡入切换，下载说明与链接分别排版，倒计时按窗口语言显示；App Link 形态下两步全展开、无按钮无抽屉。
 * [POS]: 手机配对内容的面板层；由侧栏配对弹窗展示，形态取自 pairing-flow。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Tick02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { MOBILE_APP_DOWNLOAD_URL } from '@/shared/links'
import { host } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { pairingQrSvg } from './pairing-qr'
import type { PairingPhase, PairingSession } from './types'

/** 向导展开到哪一步；不传表示两步全展开（App Link 形态）。 */
export type PairingStep = 'download' | 'signin'

/**
 * 抽屉容器：用 grid 行高从 0fr 到 1fr 做展开收起。
 * 高度不靠测量，内容自己撑开；子元素必须 min-h-0 才会被真正压掉，
 * 否则内容会撑破 0 高度的行。减少动态效果时由 theme.css 的全局规则关掉过渡。
 */
function Drawer({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <div
      aria-hidden={open ? undefined : true}
      className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
      // 收起后不占位也不再被指针碰到。
      style={open ? undefined : { pointerEvents: 'none' }}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  )
}

export function PhonePairingPanel({ session, phase, qrSize = 96, countdown = false, step, onInstalled, lockedHeight = false, signInOption }: {
  signInOption?: React.ReactNode
  session: PairingSession | null
  phase: PairingPhase
  /** 二维码位边长；可视区按它减去 4px 内边距计算。 */
  qrSize?: number
  /** 在二维码下方显示距自动换新的秒数；设置页卡片不显示，弹窗显示。 */
  countdown?: boolean
  /** 向导当前步骤；不传表示两步全展开（App Link 形态）。 */
  step?: PairingStep
  /** 传入时在向导第一步下方渲染「我已安装好 APP」。 */
  onInstalled?(): void
  /**
   * 锁住左列高度，两步切换时外框尺寸不变。弹窗里开启；
   * 设置页卡片宽度更窄、文案换行更多，交给内容自然撑开。
   */
  lockedHeight?: boolean
}) {
  const { t, i18n } = useTranslation()
  // 每秒重算，换新二维码时随 refreshAt 重新计时。
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  // 传了 step 才是向导；不传就两步全展开，和 App Link 形态一致。
  const wizard = step !== undefined
  const done = step === 'signin'
  const downloadOpen = !wizard || step === 'download'
  const signInOpen = !wizard || step === 'signin'
  // 向导里第一步固定是下载码，确认已安装后才换登录码；全展开形态直接跟着会话走。
  const showSignInQr = wizard ? done && session !== null : session !== null
  const qrText = showSignInQr && session ? session.qrPayload : MOBILE_APP_DOWNLOAD_URL
  const qr = useMemo(() => pairingQrSvg(qrText, qrSize - 8), [qrText, qrSize])
  // 未扫码的码到 refreshAt 就换新，所以倒计时跟换新点走，并减一秒避免显示已经过去的整秒。
  const left = session ? Math.max(0, Math.ceil((session.refreshAt - now) / 1000) - 1) : 0
  const failed = phase === 'error'
  // 取到登录码之前右侧仍是官网下载码，第二步说明先提示正在获取。
  const signInHint = failed
    ? t('settings.pairing.qrFailed')
    : session
    ? t('settings.pairing.introduction')
    : t('settings.pairing.creating')

  return (
    <div className="grid items-start gap-5 sm:grid-cols-[minmax(0,1fr)_auto]">
      <div className="min-w-0">
        {/* 弹窗里锁住左列高度：两步内容行数不同，切换时会增减一行，
            不锁的话整个对话框跟着变高变矮。设置页卡片交给内容自然撑开。 */}
        <ol className={wizard && lockedHeight ? 'min-h-[9.5rem]' : undefined}>
          <li className="relative grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-3 pb-5">
            <span aria-hidden="true" className="absolute bottom-0 start-3 top-6 w-px -ms-px bg-border" />
            <span
              aria-hidden="true"
              className={done
                ? 'relative flex size-6 items-center justify-center rounded-full border border-primary bg-primary text-primary-foreground transition-colors duration-300'
                : 'relative flex size-6 items-center justify-center rounded-full border border-border bg-background text-xs font-medium text-muted-foreground transition-colors duration-300'}
            >
              {done ? <HugeiconsIcon aria-hidden="true" icon={Tick02Icon} size={14} strokeWidth={2.4} /> : (1).toLocaleString(i18n.language)}
            </span>
            <div className="min-w-0">
              {/* 标题行与圆圈同为 24px 并居中，文字基线与圈内数字齐平。 */}
              <span className="flex min-h-6 items-center text-sm">{t('settings.pairing.downloadTitle')}</span>
              <Drawer open={downloadOpen}>
                <p className="pt-1 text-xs leading-relaxed text-muted-foreground">
                  {t(showSignInQr ? 'settings.pairing.downloadFromLink' : 'settings.pairing.downloadInstruction')}{' '}
                  <a dir="ltr" tabIndex={downloadOpen ? undefined : -1} href={MOBILE_APP_DOWNLOAD_URL} className="break-all underline underline-offset-2 hover:text-foreground" onClick={event => {
                    event.preventDefault()
                    void host.openExternal(MOBILE_APP_DOWNLOAD_URL).catch(notifyError)
                  }}>{MOBILE_APP_DOWNLOAD_URL}</a>
                </p>
              </Drawer>
            </div>
          </li>
          <li className="grid grid-cols-[1.5rem_minmax(0,1fr)] items-start gap-x-3">
            <span aria-hidden="true" className="relative flex size-6 items-center justify-center rounded-full border border-border bg-background text-xs font-medium text-muted-foreground">{(2).toLocaleString(i18n.language)}</span>
            <div className="min-w-0">
              <span className="flex min-h-6 items-center text-sm">{t('settings.pairing.quickSignIn')}</span>
              <Drawer open={signInOpen}>
                <p role={failed ? 'alert' : undefined} className={failed ? 'pt-1 text-xs leading-relaxed text-destructive' : session ? 'pt-1 text-xs leading-relaxed text-muted-foreground' : 'flex items-center gap-1.5 pt-1 text-xs leading-relaxed text-muted-foreground'}>
                  {session || failed ? null : <Spinner aria-hidden="true" className="size-3" />}
                  {signInHint}
                </p>
                {signInOpen && signInOption}
              </Drawer>
            </div>
          </li>
        </ol>
      </div>
      <div className="ms-9 flex min-w-0 flex-col items-center gap-2 self-start sm:ms-0 sm:max-w-48">
        {/* key 随内容变化重挂，切换下载码与登录码时淡入，不做整块闪烁。
            倒计时位置始终预留，出现与消失都不改变对话框高度。 */}
        <div
          key={qrText}
          className="animate-in fade-in rounded bg-white p-[4px] duration-300 [&>svg]:block [&>svg]:size-full"
          style={{ width: qrSize, height: qrSize }}
          role="img"
          aria-label={showSignInQr ? t('settings.pairing.qrLabel') : t('settings.pairing.downloadQrLabel')}
          dangerouslySetInnerHTML={{ __html: qr }}
        />
        {countdown && <p className="min-h-4 text-center text-xs leading-4 text-muted-foreground" data-testid="pairing-countdown">{showSignInQr && session && !session.joined ? t('settings.pairing.qrCountdown', { seconds: left }) : null}</p>}
        {/* 推进向导的主操作放在二维码下方。完成第一步后只隐藏、不卸载，
            切换时二维码列高度不变。 */}
        {wizard && onInstalled && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={`h-auto min-h-8 max-w-full whitespace-normal text-center ${done ? 'invisible' : ''}`}
            aria-hidden={done || undefined}
            tabIndex={done ? -1 : undefined}
            onClick={onInstalled}
          >
            {t('settings.pairing.installed')}
          </Button>
        )}
      </div>
    </div>
  )
}
