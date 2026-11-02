/**
 * [INPUT]: 依赖宿主配对接口、二维码渲染与设置页公共样式。
 * [OUTPUT]: 提供创建配对、显示二维码、确认设备与输入配对码的完整界面。
 * [POS]: 设置页的手机配对分区；状态机由服务端状态驱动，本地只做显示。
 * [PROTOCOL]: 二维码 60 秒过期后自动换新；批准后继续轮询到 consumed 才算完成。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { host } from '@/services/host'
import { errorMessage } from '@/shared/errors'
import { pairingQrSvg } from './pairing-qr'

type Phase = 'idle' | 'waiting' | 'joined' | 'approved' | 'done' | 'error'

interface Session {
  pairingId: string
  qrPayload: string
  expiresAt: number
}

const POLL_MS = 1500
const USER_CODE = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/

export function PairingSection() {
  const { t } = useTranslation()
  const [phase, setPhase] = useState<Phase>('idle')
  const [session, setSession] = useState<Session | null>(null)
  const [device, setDevice] = useState('')
  const [code, setCode] = useState('')
  const [message, setMessage] = useState('')
  const [left, setLeft] = useState(0)
  const poll = useRef<ReturnType<typeof setInterval> | null>(null)
  const tick = useRef<ReturnType<typeof setInterval> | null>(null)
  const sessionRef = useRef<Session | null>(null)

  // 取成常量，闭包里才能保住非空收窄（属性访问的收窄不跨回调）。
  const pairing = host.pairing
  const available = Boolean(pairing)

  const stop = useCallback(() => {
    if (poll.current) clearInterval(poll.current)
    if (tick.current) clearInterval(tick.current)
    poll.current = null
    tick.current = null
  }, [])

  const reset = useCallback(() => {
    stop()
    sessionRef.current = null
    setSession(null)
    setDevice('')
    setCode('')
    setMessage('')
    setLeft(0)
  }, [stop])

  const countdown = useCallback((expiresAt: number) => {
    if (tick.current) clearInterval(tick.current)
    const update = () => setLeft(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)))
    update()
    tick.current = setInterval(update, 1000)
  }, [])

  const create = useCallback(async () => {
    reset()
    if (!pairing) return
    try {
      const next = await pairing.create()
      // 服务端只给相对有效期，本地换算成绝对时刻，避免时钟漂移把倒计时算错。
      const value: Session = {
        pairingId: next.pairingId,
        qrPayload: next.qrPayload,
        expiresAt: Date.now() + next.expiresIn * 1000,
      }
      sessionRef.current = value
      setSession(value)
      setPhase('waiting')
      countdown(value.expiresAt)

      // setInterval 不等待 Promise：显式 void 掉，避免被判成未处理的 rejection。
      poll.current = setInterval(() => {
        const current = sessionRef.current
        if (!current) return
        void (async () => {
          try {
            const status = await pairing.status(current.pairingId)
            if (status.status === 'joined') {
              setDevice([status.device?.displayName, status.device?.platform].filter(Boolean).join(' · '))
              setPhase('joined')
            } else if (status.status === 'approved') {
              setPhase('approved')
            } else if (status.status === 'consumed') {
              stop()
              setPhase('done')
            } else if (status.status === 'denied') {
              stop()
              setPhase('error')
              setMessage(t('settings.pairing.denied'))
            } else if (status.status === 'expired') {
              stop()
              setPhase('error')
              setMessage(t('settings.pairing.expired'))
            }
          } catch {
            // 单次轮询失败不改变界面：网络抖动很常见，交给下一次。
          }
        })()
      }, POLL_MS)
    } catch (error) {
      setPhase('error')
      setMessage(errorMessage(error))
    }
  }, [countdown, reset, stop, t])

  // 二维码倒计时归零：停在等待态也没意义，直接提示并允许换新。
  useEffect(() => {
    if (phase !== 'waiting' || left > 0) return
    stop()
    setPhase('error')
    setMessage(t('settings.pairing.expired'))
  }, [left, phase, stop, t])

  const approve = useCallback(async () => {
    const current = sessionRef.current
    if (!current || !pairing || !USER_CODE.test(code)) return
    try {
      await pairing.approve(current.pairingId, code)
      setPhase('approved')
      setMessage('')
    } catch (error) {
      setCode('')
      setMessage(errorMessage(error))
    }
  }, [code])

  const copy = useCallback(async () => {
    const current = sessionRef.current
    if (!current) return
    try {
      await navigator.clipboard.writeText(current.qrPayload)
      setMessage(t('settings.pairing.copied'))
    } catch {
      // 剪贴板被策略禁用时把链接摊开，用户仍能手工复制。
      setMessage(current.qrPayload)
    }
  }, [t])

  useEffect(() => () => {
    stop()
    const current = sessionRef.current
    if (current) pairing?.cancel(current.pairingId).catch(() => undefined)
  }, [stop])

  const qr = useMemo(() => (session ? pairingQrSvg(session.qrPayload) : ''), [session])

  if (!available) {
    return <p className="text-sm text-muted-foreground">{t('settings.pairing.unavailable')}</p>
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <p className="text-sm leading-relaxed text-muted-foreground">{t('settings.pairing.hint')}</p>

      {(phase === 'idle' || phase === 'error') && (
        <div className="flex flex-col items-start gap-3">
          {message && <p className="break-all text-sm text-destructive">{message}</p>}
          <Button onClick={create}>{t('settings.pairing.start')}</Button>
        </div>
      )}

      {phase === 'waiting' && session && (
        <div className="flex flex-col items-start gap-3">
          <div className="rounded-md bg-white p-3" dangerouslySetInnerHTML={{ __html: qr }} />
          <p className="text-sm text-muted-foreground">{t('settings.pairing.scan')}</p>
          <p className="text-xs tabular-nums text-muted-foreground">
            {t('settings.pairing.remaining', { seconds: left })}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={copy}>{t('settings.pairing.copyLink')}</Button>
            <Button variant="ghost" size="sm" onClick={create}>{t('settings.pairing.refresh')}</Button>
          </div>
          {message && <p className="break-all text-xs text-muted-foreground">{message}</p>}
        </div>
      )}

      {phase === 'joined' && session && (
        <form
          className="flex max-w-sm flex-col gap-3"
          onSubmit={event => { event.preventDefault(); void approve() }}
        >
          <p className="text-sm">{t('settings.pairing.joined', { device })}</p>
          <Input
            value={code}
            onChange={event => {
              const raw = event.target.value.toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 8)
              setCode(raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw)
            }}
            placeholder="ABCD-EFGH"
            maxLength={9}
            autoFocus
            aria-label={t('settings.pairing.codeLabel')}
          />
          {message && <p className="text-sm text-destructive">{message}</p>}
          <div className="flex gap-2">
            <Button type="submit" disabled={!USER_CODE.test(code)}>{t('settings.pairing.confirm')}</Button>
            <Button type="button" variant="ghost" onClick={create}>{t('settings.pairing.refresh')}</Button>
          </div>
        </form>
      )}

      {phase === 'approved' && <p className="text-sm">{t('settings.pairing.waitingPhone')}</p>}

      {phase === 'done' && (
        <div className="flex flex-col gap-3">
          <p className="text-sm">{t('settings.pairing.done')}</p>
          <Button variant="outline" size="sm" className="self-start" onClick={create}>
            {t('settings.pairing.another')}
          </Button>
        </div>
      )}
    </div>
  )
}
