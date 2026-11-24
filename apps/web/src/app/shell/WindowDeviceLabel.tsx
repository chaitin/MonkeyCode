/**
 * [INPUT]: 窗口绑定的设备、宿主平台与远程设备目录。
 * [OUTPUT]: 标题栏右侧的设备胶囊；状态点跟随当前窗口连接，点击打开设备菜单。
 * [POS]: 工作台外框；与侧栏共用远程平台信息和设备选择器。
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/entities/account/store'
import { useSessions } from '@/features/sessions/store'
import { host, windowTarget } from '@/services/host'
import { DevicePlatformIcon } from '@/shared/DevicePlatformIcon'
import { DeviceSwitcher } from './DeviceSwitcher'

export function useWindowDevice() {
  const { t } = useTranslation()
  const target = windowTarget()
  const accountId = useAuth(s => s.account?.id)
  const [remotePlatform, setRemotePlatform] = useState('')
  useEffect(() => {
    if (host.kind !== 'electron' || target?.transport !== 'relay') return
    let active = true
    setRemotePlatform('')
    void host.devices.list().then(({ devices }) => {
      if (active) setRemotePlatform(devices.find(d => d.target.machineId === target.machineId)?.platform ?? '')
    }).catch(() => {})
    return () => { active = false }
  }, [target, accountId])
  return target?.transport === 'relay'
    ? { name: target.name, platform: remotePlatform }
    : { name: t('nav.thisMachine'), platform: host.platform }
}

export function WindowDeviceLabel({ name, platform }: { name: string; platform: string }) {
  const { t } = useTranslation()
  const online = useSessions(s => s.ready)
  const accountId = useAuth(s => s.account?.id)
  if (!name || host.kind !== 'electron') return null
  const status = t(online ? 'settings.devices.states.online' : 'settings.devices.states.offline')
  return <DeviceSwitcher key={accountId} placement="titlebar" trigger={<button type="button" className="window-device-label" data-host-platform={host.platform} title={name}
    aria-label={t('settings.devices.switchDevice', { name }) + ' · ' + status}>
    <DevicePlatformIcon platform={platform} size={14} />
    <bdi dir="auto">{name}</bdi>
    <span className="window-device-status" data-online={online} aria-hidden="true" />
  </button>} />
}
