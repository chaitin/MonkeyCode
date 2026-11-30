/**
 * [INPUT]: 依赖当前账号、宿主远程访问接口、状态通知、页面刷新序号与共享 Switch、Label、Spinner。
 * [OUTPUT]: 设备页展示已确认的访问开关及上线后的连接步骤。等待撤销同步时同时说明本机状态和服务器返回的原因。
 * [POS]: 设备设置的本机入口；状态归 runtime，账号变化后丢弃旧响应。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getHost } from '@monkeyai/host-bridge'
import type { RemoteServiceStatus } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Label } from '@monkeyai/ui/components/label'
import { Switch } from '@monkeyai/ui/components/switch'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { useAuth } from '@/entities/account/store'
import { errorMessage } from '@/shared/errors'
import { openReauthentication } from '@/features/auth/account-recovery'

export function RemoteAccessSection({ refreshKey = 0, onRead }: { refreshKey?: number; onRead?: () => void }) {
  const { t } = useTranslation()
  const id = useId()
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
  const settled = status !== null || !!failure
  useEffect(() => { if (settled) onRead?.() }, [settled, onRead])

  useEffect(() => {
    alive.current = true
    setStatus(null); setFailure(''); setSaving(false)
    const stop = getHost().remoteAccess.onChanged(() => { void refresh() })
    void refresh()
    return () => { alive.current = false; sequence.current++; stop() }
  }, [refresh])
  useEffect(() => { if (refreshKey) void refresh(true) }, [refreshKey, refresh])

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

  const retryCredentials = async () => {
    setSaving(true)
    try { await refresh(true) }
    finally { if (alive.current && currentAccount.current === accountKey) setSaving(false) }
  }

  const reason = failure || status?.reason || ''
  // 认不出的原因码也要露出来，截图就能定位；不像代码的错误文本只给通用提示
  const code = /^[a-z_]{1,80}$/.test(reason) ? reason : ''
  const message = !reason ? '' : code ? t(`settings.remoteAccess.reasons.${code}`, { defaultValue: t('settings.remoteAccess.failedWithCode', { code }) }) : t('settings.remoteAccess.failed')
  const enabled = status?.device?.enabled
  const phase = !status || status.phase === 'idle' || (enabled === undefined && status.phase === 'disabled') ? 'checking' : status.phase
  const pending = saving || enabled === undefined || !['online', 'disabled'].includes(phase)
  const checking = !message && ['checking', 'connecting'].includes(phase)
  const canRestore = enabled && phase === 'error' && (status?.restoreRequired ?? (status?.supported && status.reason === 'device_revoked'))
  const disabled = saving || (!enabled && (!status?.supported || phase === 'paused'))
  return (
    <div className="min-w-0">
      <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-x-3 py-4">
        {enabled === undefined
          ? <span aria-hidden="true" className="flex h-6 items-center justify-center text-muted-foreground">{checking ? <Spinner /> : '—'}</span>
          : <Switch
              nativeButton render={<button type="button" />} id={id}
              aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`}
              checked={enabled} disabled={disabled} onCheckedChange={value => { void change(value) }}
              className="origin-top-left scale-125 cursor-pointer rtl:origin-top-right data-unchecked:bg-foreground/50 dark:data-unchecked:bg-foreground/50"
            />}
        <Label htmlFor={id} className={`w-fit min-w-0 flex-col items-start gap-1 ${disabled || enabled === undefined ? '' : 'cursor-pointer'}`}>
          <span id={`${id}-label`} className="leading-6">{t('settings.remoteAccess.allow')}</span>
          <span id={`${id}-hint`} className="text-[13px] leading-5 font-normal text-foreground/65">{t(enabled && phase === 'online' && !message ? 'settings.remoteAccess.connectHint' : 'settings.remoteAccess.purpose')}</span>
        </Label>
      </div>
      {(pending || message) && <div className="space-y-2 pb-4">
        {(!message || phase === 'revocation_pending') && <p role="status" aria-live="polite" className="text-xs text-muted-foreground">{saving ? t('settings.remoteAccess.saving') : t(`settings.remoteAccess.phases.${phase}`)}</p>}
        {message && <p role="alert" className="text-xs leading-relaxed text-destructive">{message}</p>}
        {/* 权限只在登录时申请；刷新 token 不会补上。 */}
        {account && (reason === 'permission_denied' || reason === 'device_identity_required') && <Button variant="outline" size="sm" disabled={saving} onClick={() => openReauthentication(account.id, () => { void refresh(true) })}>{t('settings.remoteAccess.relogin')}</Button>}
        {status?.reason === 'credentials_unavailable' && <Button variant="outline" size="sm" disabled={saving} onClick={() => { void retryCredentials() }}>{t('settings.remoteAccess.retryCredentials')}</Button>}
        {canRestore && <Button variant="outline" size="sm" disabled={saving} onClick={() => { void change(true) }}>{t('settings.remoteAccess.restore')}</Button>}
      </div>}
    </div>
  )
}
