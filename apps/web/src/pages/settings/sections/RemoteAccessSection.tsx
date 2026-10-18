/**
 * [INPUT]: 依赖当前账号、宿主远程访问接口与状态通知。
 * [OUTPUT]: 提供本机远程访问开关、连接状态和故障提示。
 * [POS]: 设备设置的本机入口；状态归 runtime，账号变化后丢弃旧响应。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getHost } from '@monkeyai/host-bridge'
import type { RemoteServiceStatus } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { useAuth } from '@/entities/account/store'
import { errorMessage } from '@/shared/errors'

export function RemoteAccessSection() {
  const { t } = useTranslation()
  const account = useAuth(s => s.account)
  const accountKey = JSON.stringify([account?.id, account?.server.url])
  const [status, setStatus] = useState<RemoteServiceStatus | null>(null)
  const [failure, setFailure] = useState('')
  const [saving, setSaving] = useState(false)
  const sequence = useRef(0)
  const alive = useRef(false)
  const currentAccount = useRef(accountKey)
  currentAccount.current = accountKey

  const refresh = useCallback(async (retry = false) => {
    if (!alive.current || currentAccount.current !== accountKey) return
    const request = ++sequence.current
    try {
      const next = await getHost().remoteAccess.status(retry)
      if (alive.current && currentAccount.current === accountKey && sequence.current === request) { setStatus(next); setFailure('') }
    } catch (error) {
      if (alive.current && currentAccount.current === accountKey && sequence.current === request) setFailure(errorMessage(error))
    }
  }, [accountKey])

  useEffect(() => {
    alive.current = true
    setStatus(null); setFailure(''); setSaving(false)
    const stop = getHost().remoteAccess.onChanged(() => { void refresh() })
    void refresh()
    return () => { alive.current = false; sequence.current++; stop() }
  }, [refresh])

  const change = async (enabled: boolean) => {
    setSaving(true); setFailure('')
    try {
      await getHost().remoteAccess.setEnabled(enabled)
      if (alive.current && currentAccount.current === accountKey) await refresh()
    } catch (error) {
      if (alive.current && currentAccount.current === accountKey) {
        await refresh()
        if (alive.current && currentAccount.current === accountKey) setFailure(errorMessage(error))
      }
    } finally {
      if (alive.current && currentAccount.current === accountKey) setSaving(false)
    }
  }

  const reason = failure || status?.reason
  const message = reason ? t(`settings.remoteAccess.reasons.${reason}`, { defaultValue: t('settings.remoteAccess.failed') }) : ''
  const enabled = status?.device?.enabled ?? false
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <section className="space-y-3">
        <h3 className="text-sm font-medium">{t('settings.remoteAccess.thisComputer')}</h3>
        <label className="flex w-fit items-center gap-2.5 text-sm">
          <Checkbox checked={enabled} disabled={saving || !status || (!status.supported && !enabled)} onCheckedChange={value => { void change(value === true) }} />
          {t('settings.remoteAccess.allow')}
        </label>
        <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">{t('settings.remoteAccess.hint')}</p>
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{saving ? t('settings.remoteAccess.saving') : t(`settings.remoteAccess.phases.${status?.phase ?? 'checking'}`)}</p>
        {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
        <Button variant="outline" size="sm" disabled={saving} onClick={() => { void refresh(true) }}>{t('settings.remoteAccess.refresh')}</Button>
      </section>
    </div>
  )
}
