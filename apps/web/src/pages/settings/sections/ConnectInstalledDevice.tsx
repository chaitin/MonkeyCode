/**
 * [INPUT]: 依赖安装终端返回的设备 ID、当前账号和宿主设备目录。
 * [OUTPUT]: 提供独立的设备 ID 表单，区分等待设备上线与宿主正在打开工作台；返回、关闭或换账号取消等待。换语言保留输入的标识和当前错误。
 * [POS]: 添加设备中的独立运行设备入口；不与安装下载混排，访问授权仍由宿主申请。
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

export function ConnectInstalledDevice({ onConnected, onBack }: { onConnected(): void; onBack?(): void }) {
  const { t } = useTranslation()
  const account = useAuth(state => state.account)
  const scope = JSON.stringify([account?.id, account?.server.url, account?.user.id])
  const inputId = useId()
  const [machineId, setMachineId] = useState('')
  const [phase, setPhase] = useState<'idle' | 'waiting' | 'opening'>('idle')
  const connecting = phase !== 'idle'
  const [failureKey, setFailureKey] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    setMachineId(''); setFailureKey(''); setPhase('idle')
    return () => { pending.current?.abort(); pending.current = null }
  }, [scope])
  const cancel = () => {
    pending.current?.abort(); pending.current = null
    setPhase('idle')
  }
  const connect = async () => {
    const id = machineId.trim().toLowerCase()
    if (!validMachineId.test(id)) { setFailureKey('settings.devices.install.invalidMachineId'); return }
    if (!account || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const current = () => {
      const active = useAuth.getState().account
      return pending.current === controller && !controller.signal.aborted && active?.id === account.id && active.server.url === account.server.url && active.user.id === account.user.id
    }
    setPhase('waiting'); setFailureKey('')
    const deadline = Date.now() + waitLimitMs
    try {
      while (current() && Date.now() < deadline) {
        const directory = await host.devices.list()
        if (!current()) return
        if (!directory.supported || !directory.serverId) { setFailureKey('settings.devices.install.reasons.server_unsupported'); return }
        const device = directory.devices.find(item => item.target.machineId === id && item.target.serverId === directory.serverId && item.target.userId === account.user.id)
        if (device) {
          if (device.target.transport !== 'relay' || device.deploymentMode !== 'standalone') { setFailureKey('settings.devices.install.notStandalone'); return }
          if (device.accessState === 'revoked' || device.status === 'revoked' || device.status === 'auth_required') { setFailureKey('settings.devices.install.authorizationRequired'); return }
          if (device.status === 'online') {
            if (!device.executionSupported || !device.compatible || device.accessState !== 'enabled') { setFailureKey('settings.devices.install.deviceUnavailable'); return }
            setPhase('opening')
            await host.devices.open(id, { newWindow: true })
            if (current()) onConnected()
            return
          }
        }
        await waitForRetry(controller.signal)
      }
      if (current()) setFailureKey('settings.devices.install.deviceNotOnline')
    } catch {
      if (current()) setFailureKey('settings.devices.install.connectFailed')
    } finally {
      if (pending.current === controller) { pending.current = null; setPhase('idle') }
    }
  }
  return <form className="space-y-5 text-sm" onSubmit={event => { event.preventDefault(); void connect() }}>
    <label className="sr-only" htmlFor={inputId}>{t('settings.devices.install.machineId')}</label>
    <Input id={inputId} dir={machineId ? 'ltr' : undefined} value={machineId} maxLength={36} disabled={connecting} autoFocus autoComplete="off" spellCheck={false} placeholder={t('settings.devices.install.machineIdPlaceholder')} onChange={event => { setMachineId(event.target.value); setFailureKey('') }} />
    {failureKey && <p role="alert" className="text-destructive">{t(failureKey)}</p>}
    {connecting && <p role="status" className="text-muted-foreground">{t(phase === 'opening' ? 'settings.devices.install.openingWorkspace' : 'settings.devices.install.waitingDevice')}</p>}
    <div className="flex items-center justify-between gap-2">
      {onBack && <Button type="button" variant="ghost" onClick={onBack}>{t('settings.devices.install.back')}</Button>}
      <div className="ms-auto flex gap-2">
        {phase === 'waiting' && <Button type="button" variant="ghost" onClick={cancel}>{t('settings.devices.install.cancelWait')}</Button>}
        <Button type="submit" disabled={connecting || !machineId.trim()}>{t('settings.devices.open')}</Button>
      </div>
    </div>
  </form>
}
