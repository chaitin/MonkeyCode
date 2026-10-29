/**
 * [INPUT]: 依赖当前账号、宿主远程访问接口、状态通知与页面刷新序号。
 * [OUTPUT]: 提供本机远程访问切换开关、接电待命说明和平台合盖指引；状态统一由设备工具栏刷新。
 * [POS]: 设备设置的本机入口；状态归 runtime，账号变化后丢弃旧响应。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getHost } from '@monkeyai/host-bridge'
import type { RemoteServiceStatus } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Switch } from '@monkeyai/ui/components/switch'
import { useAuth } from '@/entities/account/store'
import { errorMessage } from '@/shared/errors'
import { notifyError } from '@/shared/notify-error'

export function RemoteAccessSection({ refreshKey = 0 }: { refreshKey?: number }) {
  const { t } = useTranslation()
  const id = useId()
  const platform = getHost().platform
  const powerSupported = platform === 'darwin' || platform === 'win32'
  const account = useAuth(s => s.account)
  const logout = useAuth(s => s.logout)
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

  const reason = failure || status?.reason || ''
  // 认不出的原因码也要露出来，截图就能定位；不像代码的错误文本只给通用提示
  const code = /^[a-z_]{1,80}$/.test(reason) ? reason : ''
  const message = !reason ? '' : code ? t(`settings.remoteAccess.reasons.${code}`, { defaultValue: t('settings.remoteAccess.failedWithCode', { code }) }) : t('settings.remoteAccess.failed')
  const enabled = status?.device?.enabled ?? false
  const pending = saving || !status || !['online', 'disabled', 'idle'].includes(status.phase)
  return (
    <div className="min-w-0">
      <div className="flex min-h-14 items-center justify-between gap-4 py-3">
        <div className="min-w-0 space-y-1">
          <label htmlFor={id} className="text-sm">{t('settings.remoteAccess.allow')}</label>
          <p id={`${id}-hint`} className="text-xs leading-relaxed text-muted-foreground">{t(powerSupported ? 'settings.remoteAccess.keepAwakeHint' : 'settings.remoteAccess.keepAwakeUnavailableHint')}</p>
        </div>
        <Switch id={id} aria-describedby={`${id}-hint`} checked={enabled} disabled={saving || !status || (!status.supported && !enabled)} onCheckedChange={value => { void change(value) }} />
      </div>
      {enabled && powerSupported && <p className="pb-3 text-xs leading-relaxed text-muted-foreground">{t(platform === 'win32' ? 'settings.remoteAccess.lidWindowsHint' : 'settings.remoteAccess.lidMacHint')}</p>}
      {(pending || message) && <div className="space-y-2 pb-4">
        {message ? <p role="alert" className="text-xs leading-relaxed text-destructive">{message}</p>
          : <p role="status" aria-live="polite" className="text-xs text-muted-foreground">{saving ? t('settings.remoteAccess.saving') : t(`settings.remoteAccess.phases.${status?.phase ?? 'checking'}`)}</p>}
        {/* 权限只在登录时申请；刷新 token 不会补上。 */}
        {reason === 'permission_denied' && <Button variant="outline" size="sm" disabled={saving} onClick={() => { logout().catch(notifyError) }}>{t('settings.remoteAccess.relogin')}</Button>}
      </div>}
    </div>
  )
}
