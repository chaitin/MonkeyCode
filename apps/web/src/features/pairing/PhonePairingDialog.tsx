/**
 * [INPUT]: 依赖共享配对面板、八格配对码输入、共享弹窗与宿主 approve 回调。
 * [OUTPUT]: 两步向导的配对弹窗：先展开下载说明与固定下载码，点「我已安装好 APP」后收起第一步、展开第二步的登录二维码与刷新倒计时；手机扫码后就地换成配对码输入，仅在输码阶段显示输入指引。批准错误按当前语言展示，登录与本机远程访问的结果分开确认。
 * [POS]: 手机配对的结果层；会话与轮询由 usePhonePairing 持有，二维码内容已归一成 monkeyai-mobile:// 形式，步骤结构来自 PhonePairingPanel。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState } from 'react'
import { Switch } from '@monkeyai/ui/components/switch'
import { host, windowTarget } from '@/services/host'
import { notifyError } from '@/shared/notify-error'
import { useAuth } from '@/entities/account/store'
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

// 服务端确认状态由轮询推进。这里只解释本次批准的结果，不提前宣布手机已登录。
const approvalMessages = new Map([
  ['invalid_user_code', 'codeMismatch'],
  ['pairing_expired', 'expired'],
  ['pairing_not_found', 'expired'],
  ['too_many_attempts', 'attemptsExceeded'],
  ['pairing_resolved', 'alreadyHandled'],
  ['pairing_already_joined', 'alreadyScanned'],
  ['permission_denied', 'approvalDenied'],
])

async function remoteMode(): Promise<'none' | 'choice' | 'automatic'> {
  if (!useAuth.getState().account || host.kind !== 'electron' || windowTarget?.()?.transport === 'relay') return 'none'
  const [directory, local] = await Promise.all([host.devices.list(), host.remoteAccess.status()])
  if (!directory.supported || !local.supported || local.device?.enabled !== false || local.phase !== 'disabled') return 'none'
  return directory.devices.some(d => d.target.transport === 'relay' && d.executionSupported && d.compatible && d.status === 'online' && d.accessState === 'enabled') ? 'choice' : 'automatic'
}

export function PhonePairingDialog({ phase, session, device, deviceName, onApprove, onClose }: {
  phase: PairingPhase
  session: PairingSession | null
  device: string
  deviceName?: string
  onApprove(code: string): Promise<void>
  onClose(): void
}) {
  const { t } = useTranslation()
  const codeId = useId()
  const [code, setCode] = useState('')
  const [approving, setApproving] = useState(false)
  const [failure, setFailure] = useState('')
  const enteringCode = phase === 'joined' && (!failure || failure === 'codeMismatch' || failure === 'verifyUnavailable')
  // 向导第二步只在用户确认已安装后展开；未展开时右侧仍是下载码。
  const [installed, setInstalled] = useState(false)
  const [offer, setOffer] = useState<'none'|'choice'|'automatic'>('none')
  const [optIn, setOptIn] = useState(true)
  const authorizedPair = useRef('')
  const [remoteResult, setRemoteResult] = useState<'idle'|'opening'|'opened'>('idle')
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    let cancelled = false
    let revision = 0
    const refresh = () => {
      const run = ++revision
      void remoteMode().then(value => { if (!cancelled && run === revision) setOffer(value) })
        .catch(() => { if (!cancelled && run === revision) setOffer('none') })
    }
    refresh()
    const stop = host.kind === 'electron' ? host.remoteAccess.onChanged(refresh) : undefined
    return () => { cancelled = true; alive.current = false; stop?.() }
  }, [installed])
  useEffect(() => {
    if (phase !== 'done' || !session || authorizedPair.current !== session.pairingId) return
    authorizedPair.current = ''
    setRemoteResult('opening')
    const owner = useAuth.getState().account
    void remoteMode().then(async mode => {
      const current = useAuth.getState().account
      if (mode !== 'none' && alive.current && owner && current?.id === owner.id && current?.server.url === owner.server.url) {
        const result = await host.remoteAccess.setEnabled(true)
        if (result.device?.enabled === true) {
          if (alive.current) setRemoteResult('opened')
          return
        }
      }
      if (alive.current) setRemoteResult('idle')
    }).catch(error => { if (alive.current) { setRemoteResult('idle'); notifyError(error) } })
  }, [phase,session])

  // 成功提示不要求用户手动关闭；停留 10 秒后自动收起。
  useEffect(() => {
    if (phase !== 'done' || remoteResult === 'opening') return
    const timer = setTimeout(onClose, DONE_MS)
    return () => clearTimeout(timer)
  }, [phase, onClose, remoteResult])

  const submit = async (value = code) => {
    if (approving || !enteringCode || !USER_CODE.test(value)) return
    setApproving(true)
    setFailure('')
    authorizedPair.current = (offer === 'automatic' || (offer === 'choice' && optIn)) && session ? session.pairingId : ''
    try {
      await onApprove(value)
    } catch (error) {
      authorizedPair.current = ''
      setCode('')
      setFailure(approvalMessages.get(errorMessage(error)) ?? 'verifyUnavailable')
    } finally {
      setApproving(false)
    }
  }
  const failed = phase === 'expired' || phase === 'denied'
  // 取码、等待扫码与取码失败都走面板；之后的阶段由输码表单与终态接管。
  const panelPhase = phase === 'creating' || phase === 'waiting' || phase === 'error'

  const showChoice = offer === 'choice' && (installed || !pairingWizard || phase === 'joined')
  const signInOption = offer === 'automatic' ? (
    <p className="mt-2 text-xs text-muted-foreground">{t('settings.pairing.autoRemoteAfter')}</p>
  ) : showChoice ? (
    <label className="mt-3 flex items-center gap-2 text-xs">
      <Switch nativeButton render={<button type="button" />} checked={optIn} disabled={approving}
        onCheckedChange={setOptIn} aria-label={t('settings.pairing.enableRemoteAfter')} />
      {t('settings.pairing.enableRemoteAfter')}
    </label>
  ) : null

  return (
    <Dialog open onOpenChange={value => { if (!value) onClose() }}>
      <DialogContent className="gap-4 sm:max-w-2xl" showCloseButton={false}>
        {/* 关闭钮放在标题行右端，不靠绝对定位浮在滚动区域上。标题到内容的间距交给
            对话框自身的 gap，标题上方则是等值的 24px 内边距。 */}
        <div className="flex items-start gap-2">
          <DialogHeader className="flex-1">
            <DialogTitle>{t('settings.pairing.title')}</DialogTitle>
            {(panelPhase || enteringCode) && <DialogDescription id={`${codeId}-hint`}>{t(panelPhase ? 'settings.pairing.dialogHint' : 'settings.pairing.codeHint')}</DialogDescription>}
          </DialogHeader>
          <DialogClose render={<Button variant="ghost" size="icon-sm" className="-mt-1 -me-1" aria-label={t('settings.common.close')} title={t('settings.common.close')} />}>
            <HugeiconsIcon aria-hidden="true" icon={Cancel01Icon} size={16} strokeWidth={2} />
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
            signInOption={signInOption}
          />
        )}
        {enteringCode && <form id={`${codeId}-form`} className="space-y-4" onSubmit={event => { event.preventDefault(); void submit() }}>
          {/* 读屏依次读出输入动作、扫码设备及失败原因。设备自定名称保留原文。 */}
          <PairingCodeInput id={codeId} labelledBy={`${codeId}-hint`} value={code} onChange={value => {
            setCode(value)
            if (USER_CODE.test(value)) void submit(value)
          }} disabled={approving} invalid={Boolean(failure)} describedBy={failure ? `${codeId}-device ${codeId}-error` : `${codeId}-device`} />
          <p id={`${codeId}-device`} className="break-words text-center text-sm">{device ? <bdi>{device}</bdi> : t('settings.pairing.scannedUnknown')}</p>
          {signInOption}
          {failure && <p id={`${codeId}-error`} role="alert" className="text-center text-sm text-destructive">{t(`settings.pairing.${failure}`)}</p>}
        </form>}
        {phase === 'joined' && !enteringCode && <p role="alert" className="py-4 text-sm">{t(`settings.pairing.${failure}`)}</p>}
        {phase === 'approved' && <div role="status" className="flex min-h-40 flex-col items-center justify-center gap-3 text-center"><Spinner aria-hidden="true" className="size-6 text-muted-foreground" /><p>{t('settings.pairing.waitingPhone')}</p></div>}
        {(phase === 'done' || failed) && <div role={phase === 'done' ? 'status' : 'alert'} className="flex min-h-40 flex-col items-center justify-center gap-3 text-center">
          <HugeiconsIcon aria-hidden="true" icon={phase === 'done' ? CheckmarkCircle02Icon : phase === 'expired' ? Clock01Icon : AlertCircleIcon} size={36} className={phase === 'done' ? 'text-primary-text' : 'text-muted-foreground'} />
          <p className="max-w-full break-words font-medium">{phase === 'done'
            ? t(deviceName
              ? (remoteResult === 'opened' ? 'settings.pairing.doneRemoteOpenedNamed' : 'settings.pairing.doneTitleNamed')
              : (remoteResult === 'opened' ? 'settings.pairing.doneRemoteOpened' : 'settings.pairing.doneTitle'), { deviceName })
            : t(phase === 'expired' ? 'settings.pairing.expiredTitle' : 'settings.pairing.failedTitle')}</p>
          {failed && <p className="text-sm leading-relaxed text-muted-foreground">{t(`settings.pairing.${phase === 'expired' ? 'expired' : 'denied'}`)}</p>}
        </div>}
        {enteringCode && <DialogFooter>
          <Button type="submit" form={`${codeId}-form`} disabled={approving || !USER_CODE.test(code)}>{approving && <Spinner aria-hidden="true" className="size-4" />}{t('settings.pairing.confirm')}</Button>
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}
