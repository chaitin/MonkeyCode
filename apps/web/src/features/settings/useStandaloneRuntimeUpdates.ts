/**
 * [INPUT]: 依赖已排除云电脑的设备目录、刷新次数及宿主核验的分架构发行版本。
 * [OUTPUT]: 提供桌面下载源中高于设备上报版本的独立 Linux runtime 版本；在线和离线均使用目录上报的版本，正在更新时隐藏提示。
 * [POS]: 设备设置的版本比较层。同架构共用一次读取，刷新与卸载使迟到结果失效。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import type { RuntimeInstallArch } from '@monkeyai/host-bridge'
import type { RemoteDevice } from '@monkeyai/protocol'
import { host } from '@/services/host'

const releaseVersion = /^\d+\.\d+\.\d+$/
const versionOrder = new Intl.Collator('en', { numeric: true })

function releaseArch(device: RemoteDevice): RuntimeInstallArch | null {
  if (device.deploymentMode !== 'standalone' || device.status === 'updating' || device.platform.toLowerCase() !== 'linux'
    || !device.runtimeVersion || !releaseVersion.test(device.runtimeVersion)) return null
  switch (device.arch.toLowerCase()) {
    case 'amd64': case 'x86_64': case 'x64': return 'x64'
    case 'aarch64': case 'arm64': return 'arm64'
    default: return null
  }
}

function useLatestRelease(arch: RuntimeInstallArch, needed: boolean, refreshKey: number) {
  const [version, setVersion] = useState<string | null>(null)
  useEffect(() => {
    setVersion(null)
    if (!needed || !host.devices.runtimeRelease) return
    let active = true
    void host.devices.runtimeRelease(arch).then(latest => {
      if (active && latest && releaseVersion.test(latest)) setVersion(latest)
    }).catch(() => {})
    return () => { active = false }
  }, [arch, needed, refreshKey])
  return version
}

export function useStandaloneRuntimeUpdates(devices: RemoteDevice[], refreshKey: number) {
  const architectures = new Set(devices.map(releaseArch))
  const x64 = useLatestRelease('x64', architectures.has('x64'), refreshKey)
  const arm64 = useLatestRelease('arm64', architectures.has('arm64'), refreshKey)
  const latest = { x64, arm64 }
  return (device: RemoteDevice) => {
    const arch = releaseArch(device)
    const version = arch && latest[arch]
    return version && device.runtimeVersion && versionOrder.compare(version, device.runtimeVersion) > 0 ? version : null
  }
}
