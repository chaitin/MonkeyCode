/**
 * [INPUT]: 依赖固定工作台目标和当前连接的能力写入协商。
 * [OUTPUT]: 提供当前写入准入与设计布局订阅；断线保留已协商布局及草稿。
 * [POS]: 菜单与页面共享的轻量准入边界，不启动 ACP 连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useSyncExternalStore } from 'react'
import { windowTarget } from '@/services/host'
import { clientCapabilityWrites } from '@/services/acp/capability-writes'
export function remoteDesignAvailable(): boolean { return clientCapabilityWrites.available() }
export function useDesignAvailable(): boolean {
  const available = useSyncExternalStore(clientCapabilityWrites.subscribe, clientCapabilityWrites.supported)
  return windowTarget()?.transport !== 'relay' || available
}
