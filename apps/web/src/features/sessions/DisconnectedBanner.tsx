/**
 * [INPUT]: 依赖会话连接状态、固定窗口目标、重连排期与本地化文案。
 * [OUTPUT]: 展示断线原因、重试入口及远程执行状态待同步提示。
 * [POS]: 会话连接的界面反馈；连接中断不代表远程任务停止。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { friendlyError } from '@/shared/errors'
import { useSessions } from './store'
import { ErrorCode } from '@monkeyai/protocol'
import { windowTarget } from '@/services/host'

/** 距下次自动重连的整秒数；没有排期时为 null */
function useCountdown(at: number | null): number | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (at === null) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [at])
  if (at === null) return null
  return Math.max(0, Math.ceil((at - now) / 1000))
}

// 断线横幅：显示原因、下一次自动重试的倒计时，并保留手动"重试"（会重置退避）。
export function DisconnectedBanner() {
  const { t } = useTranslation()
  const ready = useSessions((s) => s.ready)
  const error = useSessions((s) => s.connectError)
  const reconnectAt = useSessions((s) => s.reconnectAt)
  const retry = useSessions((s) => s.retryConnect)
  const seconds = useCountdown(reconnectAt)
  if (ready) return null
  const text = error === ErrorCode.runtimeFailed ? t('session.runtimeFailed') : error ? `${t('session.connectError')}: ${friendlyError(error, t)}` : t('session.reconnecting')
  return (
    <Alert variant="destructive" className="mx-6 mt-3 rounded-md">
      <Spinner />
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span>{text}</span>
        {windowTarget()?.transport === 'relay' && <span>{t('session.remoteDisconnectedHint')}</span>}
        {seconds !== null && <span className="text-muted-foreground">{t('session.reconnectIn', { seconds })}</span>}
        <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void retry()}>
          {t('session.retry')}
        </Button>
      </AlertDescription>
    </Alert>
  )
}
