/**
 * [INPUT]: 依赖共享配对面板、八格配对码输入、共享弹窗与宿主 approve 回调。
 * [OUTPUT]: 两步向导的配对弹窗：先展开下载说明与固定下载码，点「我已安装好 APP」后收起第一步、展开第二步的登录二维码与刷新倒计时；手机扫码后就地换成配对码输入，成功 10 秒后自动关闭。
 * [POS]: 手机配对的结果层；会话与轮询由 usePhonePairing 持有，二维码内容已归一成 monkeyai-mobile:// 形式，步骤结构来自 PhonePairingPanel。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { AlertCircleIcon, Cancel01Icon, CheckmarkCircle02Icon, Clock01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { errorMessage } from '@/shared/errors'
import { PairingCodeInput } from './PairingCodeInput'
import { PhonePairingPanel } from './PhonePairingPanel'
import { pairingWizard } from './pairing-flow'
import type { PairingPhase, PairingSession } from './types'

const USER_CODE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/
/** 成功终态停留时间；到点关闭弹窗，由调用方重新取一张码给下一台手机。 */
const DONE_MS = 10_000
/** 弹窗里二维码位的边长，和卡片相比大一点，方便手机对焦。 */
const QR_SIZE = 144

export function PhonePairingDialog({ phase, session, device, onApprove, onClose }: {
  phase: PairingPhase
  session: PairingSession | null
  device: string
  onApprove(code: string): Promise<void>
  onClose(): void
}) {
  const { t } = useTranslation()
  const codeId = useId()
  const [code, setCode] = useState('')
  const [approving, setApproving] = useState(false)
  const [failure, setFailure] = useState('')
  // 向导第二步只在用户确认已安装后展开；未展开时右侧仍是下载码。
  const [installed, setInstalled] = useState(false)

  // 成功提示不要求用户手动关闭；停留 10 秒后自动收起。
  useEffect(() => {
    if (phase !== 'done') return
    const timer = setTimeout(onClose, DONE_MS)
    return () => clearTimeout(timer)
  }, [phase, onClose])

  const submit = async (value = code) => {
    if (approving || phase !== 'joined' || !USER_CODE.test(value)) return
    setApproving(true)
    setFailure('')
    try {
      await onApprove(value)
    } catch (error) {
      setCode('')
      setFailure(errorMessage(error))
    } finally {
      setApproving(false)
    }
  }
  const failed = phase === 'expired' || phase === 'denied'
  // 取码、等待扫码与取码失败都走面板；之后的阶段由输码表单与终态接管。
  const panelPhase = phase === 'creating' || phase === 'waiting' || phase === 'error'

  return (
    <Dialog open onOpenChange={value => { if (!value) onClose() }}>
      <DialogContent className="gap-4 sm:max-w-2xl" showCloseButton={false}>
        {/* 关闭钮放在标题行右端，不靠绝对定位浮在滚动区域上。标题到内容的间距交给
            对话框自身的 gap，标题上方则是等值的 24px 内边距。 */}
        <div className="flex items-start gap-2">
          <DialogHeader className="flex-1">
            <DialogTitle>{t('settings.pairing.title')}</DialogTitle>
            <DialogDescription>{panelPhase ? t('settings.pairing.dialogHint') : t('settings.pairing.codeHint')}</DialogDescription>
          </DialogHeader>
          <DialogClose render={<Button variant="ghost" size="icon-sm" className="-mt-1 -mr-1" aria-label={t('settings.common.close')} title={t('settings.common.close')} />}>
            <HugeiconsIcon icon={Cancel01Icon} size={16} strokeWidth={2} />
          </DialogClose>
        </div>
        {panelPhase && (
          <PhonePairingPanel
            session={session}
            phase={phase}
            qrSize={QR_SIZE}
            countdown
            step={pairingWizard ? (installed ? 'signin' : 'download') : undefined}
            onInstalled={pairingWizard ? () => setInstalled(true) : undefined}
            lockedHeight
          />
        )}
        {phase === 'joined' && <form id={`${codeId}-form`} className="space-y-4" onSubmit={event => { event.preventDefault(); void submit() }}>
          <p className="text-sm leading-relaxed">{t(device ? 'settings.pairing.joined' : 'settings.pairing.joinedUnknown', { device })}</p>
          <div className="space-y-2">
            <p id={`${codeId}-label`} className="text-sm font-medium">{t('settings.pairing.codeLabel')}</p>
            <PairingCodeInput id={codeId} labelledBy={`${codeId}-label`} value={code} onChange={value => {
              setCode(value)
              if (USER_CODE.test(value)) void submit(value)
            }} disabled={approving} invalid={Boolean(failure)} describedBy={failure ? `${codeId}-error` : undefined} />
            {failure && <p id={`${codeId}-error`} role="alert" className="text-sm text-destructive">{failure}</p>}
          </div>
        </form>}
        {phase === 'approved' && <div role="status" className="flex min-h-40 flex-col items-center justify-center gap-3 text-center"><Spinner className="size-6 text-muted-foreground" /><p>{t('settings.pairing.waitingPhone')}</p></div>}
        {(phase === 'done' || failed) && <div role={phase === 'done' ? 'status' : 'alert'} className="flex min-h-40 flex-col items-center justify-center gap-3 text-center">
          <HugeiconsIcon icon={phase === 'done' ? CheckmarkCircle02Icon : phase === 'expired' ? Clock01Icon : AlertCircleIcon} size={36} className={phase === 'done' ? 'text-primary-text' : 'text-muted-foreground'} />
          <p className="font-medium">{t(`settings.pairing.${phase === 'done' ? 'doneTitle' : phase === 'expired' ? 'expiredTitle' : 'failedTitle'}`)}</p>
          {failed && <p className="text-sm leading-relaxed text-muted-foreground">{t(`settings.pairing.${phase === 'expired' ? 'expired' : 'denied'}`)}</p>}
        </div>}
        {phase === 'joined' && <DialogFooter>
          <Button type="submit" form={`${codeId}-form`} disabled={approving || !USER_CODE.test(code)}>{approving && <Spinner className="size-4" />}{t('settings.pairing.confirm')}</Button>
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}
