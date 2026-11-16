/**
 * [INPUT]: 依赖宿主配对接口、二维码渲染、八格配对码输入与共享弹窗。
 * [OUTPUT]: 在弹窗内完成扫码、八位配对码填满自动验证与成功/超时反馈；仅右上角关闭，获取二维码失败提示升级服务端。
 * [POS]: 设备页手机 APP 登录流程；consumed 后锁定成功终态并停止换新，扫码后保留会话并按服务端期限判定超时。
 * [PROTOCOL]: 二维码内容经 toAppLinkPayload 归一成 https 前缀（服务端下发两种 scheme）；只改前缀不动 query。变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { AlertCircleIcon, CheckmarkCircle02Icon, Clock01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { host } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { pairingQrSvg, toAppLinkPayload } from './pairing-qr'
import { PairingCodeInput } from './PairingCodeInput'

type Phase = 'creating' | 'waiting' | 'joined' | 'approved' | 'done' | 'expired' | 'denied' | 'error'
interface Session { pairingId: string; qrPayload: string; expiresAt: number; refreshAt: number; joined: boolean }
const POLL_MS = 1500
const USER_CODE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/

export function PhonePairingDialog({ onClose }: { onClose(): void }) {
  const { t } = useTranslation()
  const codeId = useId()
  const pairing = host.pairing
  const [phase, setPhase] = useState<Phase>('creating')
  const [session, setSession] = useState<Session | null>(null)
  const [device, setDevice] = useState('')
  const [code, setCode] = useState('')
  const [failure, setFailure] = useState('')
  const [approving, setApproving] = useState(false)
  const generation = useRef(0)
  const sessionRef = useRef<Session | null>(null)
  const submitting = useRef(false)
  const completed = useRef(false)
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null)
  const tick = useRef<ReturnType<typeof setInterval> | null>(null)

  const stop = useCallback(() => {
    if (poll.current !== null) clearTimeout(poll.current)
    if (tick.current !== null) clearInterval(tick.current)
    poll.current = null
    tick.current = null
  }, [])
  const release = useCallback(() => {
    const current = sessionRef.current
    sessionRef.current = null
    if (current) void pairing?.cancel(current.pairingId).catch(() => {})
  }, [pairing])
  const finish = useCallback((next: Phase) => {
    if (completed.current) return
    if (next === 'done') completed.current = true
    generation.current++
    stop()
    submitting.current = false
    setApproving(false)
    setPhase(next)
  }, [stop])

  const create: () => Promise<void> = useCallback(async () => {
    // 成功终态不因刷新任务或 effect 重建重新开始；关闭后再打开才是新的配对。
    if (completed.current) return
    const request = ++generation.current
    stop()
    release()
    submitting.current = false
    setApproving(false)
    setSession(null)
    setPhase('creating')
    setDevice('')
    setCode('')
    setFailure('')
    if (!pairing) { finish('error'); return }
    try {
      const next = await pairing.create()
      if (generation.current !== request) {
        void pairing.cancel(next.pairingId).catch(() => {})
        return
      }
      const current: Session = { pairingId: next.pairingId, qrPayload: next.qrPayload, expiresAt: Date.now() + next.expiresIn * 1000, refreshAt: Date.now() + next.expiresIn * 500, joined: false }
      sessionRef.current = current
      setSession(current)
      setPhase('waiting')
      const countdown = () => {
        if (generation.current !== request) return
        if (Date.now() >= current.expiresAt) finish('expired')
        // 换新前查一次状态：已被手机扫描的二维码不能重建，否则会打断输入配对码。
        else if (!current.joined && Date.now() >= current.refreshAt) void read()
      }
      tick.current = setInterval(countdown, 1000)
      // 串行轮询，避免旧请求把批准后的界面改回输码状态。
      let reading = false
      const read = async () => {
        if (generation.current !== request || reading) return
        if (poll.current !== null) clearTimeout(poll.current)
        poll.current = null
        reading = true
        try {
          const status = await pairing.status(current.pairingId)
          if (generation.current !== request) return
          if (status.status === 'consumed') { finish('done'); return }
          if (status.status === 'expired' || status.status === 'denied') { finish(status.status); return }
          if (status.status === 'joined' || status.status === 'approved') current.joined = true
          const expiresAt = Date.parse(status.expiresAt)
          if (Number.isFinite(expiresAt)) {
            current.expiresAt = expiresAt
            current.refreshAt = Math.min(current.refreshAt, expiresAt - next.expiresIn * 500)
          }
          if (!current.joined && Date.now() >= current.refreshAt && Date.now() < current.expiresAt) {
            void create()
            return
          }
          countdown()
          if (generation.current !== request) return
          if (status.status === 'joined') {
            setDevice([status.device?.displayName, status.device?.platform].filter(Boolean).join(' · '))
            setPhase(value => value === 'approved' ? value : 'joined')
          } else if (status.status === 'approved') setPhase('approved')
        } catch {
          // 单次网络抖动保留当前界面；服务端期限仍会结束本次配对。
        } finally {
          reading = false
          if (generation.current === request) poll.current = setTimeout(() => { void read() }, POLL_MS)
        }
      }
      poll.current = setTimeout(() => { void read() }, POLL_MS)
    } catch {
      if (generation.current !== request) return
      finish('error')
    }
  }, [finish, pairing, release, stop])

  useEffect(() => {
    void create()
    return () => { generation.current++; stop(); release() }
  }, [create, release, stop])

  const approve = async (userCode = code) => {
    const current = sessionRef.current
    if (!current || !pairing || submitting.current || phase !== 'joined' || !USER_CODE.test(userCode)) return
    const request = generation.current
    submitting.current = true
    setApproving(true)
    setFailure('')
    try {
      await pairing.approve(current.pairingId, userCode)
      if (generation.current === request) setPhase('approved')
    } catch (error) {
      if (generation.current === request) { setCode(''); setFailure(errorMessage(error)) }
    } finally {
      if (generation.current === request) { submitting.current = false; setApproving(false) }
    }
  }
  // 服务端可能下发 monkeyai-mobile:// 形式：统一成 https 后，系统相机扫也能唤起 App。
  const qr = useMemo(() => (session ? pairingQrSvg(toAppLinkPayload(session.qrPayload)) : ''), [session])
  const failed = phase === 'expired' || phase === 'denied' || phase === 'error'

  return (
    <Dialog open onOpenChange={value => { if (!value) onClose() }}>
      <DialogContent className="sm:max-w-md" closeLabel={t('settings.common.close')}>
        <DialogHeader className={phase === 'error' ? 'sr-only' : undefined}>
          <DialogTitle>{t('settings.pairing.start')}</DialogTitle>
          <DialogDescription>{t('settings.pairing.hint')}</DialogDescription>
        </DialogHeader>
        {(phase === 'creating' || phase === 'waiting') && <div className="mb-4 flex h-[232px] shrink-0 items-center justify-center">
          {phase === 'creating'
            ? <div role="status" className="flex items-center gap-2 text-muted-foreground"><Spinner className="size-4" />{t('settings.pairing.creating')}</div>
            : session && <div className="size-[232px] shrink-0 rounded-lg bg-white p-[12px]" role="img" aria-label={t('settings.pairing.qrLabel')} dangerouslySetInnerHTML={{ __html: qr }} />}
        </div>}
        {phase === 'joined' && <form id={`${codeId}-form`} className="space-y-4" onSubmit={event => { event.preventDefault(); void approve() }}>
          <p className="text-sm leading-relaxed">{t(device ? 'settings.pairing.joined' : 'settings.pairing.joinedUnknown', { device })}</p>
          <div className="space-y-2">
            <p id={`${codeId}-label`} className="text-sm font-medium">{t('settings.pairing.codeLabel')}</p>
            <PairingCodeInput id={codeId} labelledBy={`${codeId}-label`} value={code} onChange={value => {
              setCode(value)
              if (USER_CODE.test(value)) void approve(value)
            }} disabled={approving} invalid={Boolean(failure)} describedBy={failure ? `${codeId}-error` : undefined} />
            {failure && <p id={`${codeId}-error`} role="alert" className="text-sm text-destructive">{failure}</p>}
          </div>
        </form>}
        {phase === 'approved' && <div role="status" className="flex min-h-40 flex-col items-center justify-center gap-3 text-center"><Spinner className="size-6 text-muted-foreground" /><p>{t('settings.pairing.waitingPhone')}</p></div>}
        {(phase === 'done' || failed) && <div role={phase === 'done' ? 'status' : 'alert'} className="flex min-h-40 flex-col items-center justify-center gap-3 text-center">
          <HugeiconsIcon icon={phase === 'done' ? CheckmarkCircle02Icon : phase === 'expired' ? Clock01Icon : AlertCircleIcon} size={36} className={phase === 'done' ? 'text-primary-text' : 'text-muted-foreground'} />
          <p className="font-medium">{t(`settings.pairing.${phase === 'done' ? 'doneTitle' : phase === 'expired' ? 'expiredTitle' : phase === 'error' ? 'unsupportedTitle' : 'failedTitle'}`)}</p>
          {failed && <p className="text-sm leading-relaxed text-muted-foreground">{t(`settings.pairing.${phase === 'expired' ? 'expired' : phase === 'error' ? 'updateServer' : 'denied'}`)}</p>}
        </div>}
        {phase === 'joined' && <DialogFooter>
          <Button type="submit" form={`${codeId}-form`} disabled={approving || !USER_CODE.test(code)}>{approving && <Spinner className="size-4" />}{t('settings.pairing.confirm')}</Button>
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  )
}
