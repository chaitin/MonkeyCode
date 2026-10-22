/**
 * [INPUT]: 依赖安装终端返回的设备 ID、当前账号和宿主设备目录。
 * [OUTPUT]: 在当前账号下定位独立设备，等待上线后在独立窗口打开工作台；关闭或切换账号取消等待。
 * [POS]: 安装后的接入步骤；设备 ID 只定位目标，访问授权仍由宿主申请。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DEVICE_UUID_PATTERN } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { useAuth } from '@/entities/account/store'
import { host } from '@/services/host'

const validMachineId = new RegExp(DEVICE_UUID_PATTERN)
const waitLimitMs = 60_000
const retryMs = 3_000

function waitForRetry(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const finish = () => { window.clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
    const timer = window.setTimeout(finish, retryMs)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}

export function ConnectInstalledDevice({ onConnected }: { onConnected(): void }) {
  const { t } = useTranslation()
  const account = useAuth(state => state.account)
  const scope = JSON.stringify([account?.id, account?.server.url, account?.user.id])
  const inputId = useId()
  const [machineId, setMachineId] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [failure, setFailure] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    setMachineId(''); setFailure(''); setConnecting(false)
    return () => { pending.current?.abort(); pending.current = null }
  }, [scope])
  const cancel = () => {
    pending.current?.abort(); pending.current = null
    setConnecting(false)
  }
  const connect = async () => {
    const id = machineId.trim().toLowerCase()
    if (!validMachineId.test(id)) { setFailure(t('settings.devices.install.invalidMachineId')); return }
    if (!account || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const current = () => {
      const active = useAuth.getState().account
      return pending.current === controller && !controller.signal.aborted && active?.id === account.id && active.server.url === account.server.url && active.user.id === account.user.id
    }
    setConnecting(true); setFailure('')
    const deadline = Date.now() + waitLimitMs
    try {
      while (current() && Date.now() < deadline) {
        const directory = await host.devices.list()
        if (!current()) return
        if (!directory.supported || !directory.serverId) { setFailure(t('settings.devices.install.reasons.server_unsupported')); return }
        const device = directory.devices.find(item => item.target.machineId === id && item.target.serverId === directory.serverId && item.target.userId === account.user.id)
        if (device) {
          if (device.target.transport !== 'relay' || device.deploymentMode !== 'standalone') { setFailure(t('settings.devices.install.notStandalone')); return }
          if (device.accessState === 'revoked' || device.status === 'revoked' || device.status === 'auth_required') { setFailure(t('settings.devices.install.authorizationRequired')); return }
          if (device.status === 'online') {
            if (!device.executionSupported || !device.compatible || device.accessState !== 'enabled') { setFailure(t('settings.devices.install.deviceUnavailable')); return }
            await host.devices.open(id, { newWindow: true })
            if (current()) onConnected()
            return
          }
        }
        await waitForRetry(controller.signal)
      }
      if (current()) setFailure(t('settings.devices.install.deviceNotOnline'))
    } catch {
      if (current()) setFailure(t('settings.devices.install.connectFailed'))
    } finally {
      if (pending.current === controller) { pending.current = null; setConnecting(false) }
    }
  }
  return <details className="border-t pt-3 text-sm">
    <summary className="cursor-pointer">{t('settings.devices.install.connectInstalled')}</summary>
    <form className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); void connect() }}>
      <label className="block" htmlFor={inputId}>{t('settings.devices.install.machineId')}</label>
      <Input id={inputId} value={machineId} maxLength={36} disabled={connecting} autoComplete="off" spellCheck={false} placeholder={t('settings.devices.install.machineIdPlaceholder')} onChange={event => { setMachineId(event.target.value); setFailure('') }} />
      <p className="text-xs text-muted-foreground">{t('settings.devices.install.machineIdHint')}</p>
      {failure && <p role="alert" className="text-destructive">{failure}</p>}
      {connecting && <p role="status" className="text-muted-foreground">{t('settings.devices.install.waitingDevice')}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={connecting}>{t('settings.devices.open')}</Button>
        {connecting && <Button type="button" size="sm" variant="ghost" onClick={cancel}>{t('settings.devices.install.cancelWait')}</Button>}
      </div>
    </form>
  </details>
}
