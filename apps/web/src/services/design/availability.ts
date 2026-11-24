/**
 * [INPUT]: 依赖固定工作台目标和当前连接的设计工具与读写权限。
 * [OUTPUT]: 提供逐工具调用与上传前检查、当前写入准入与设计布局订阅；断线保留已协商布局及草稿。
 * [POS]: 菜单与页面共享的轻量准入边界，不启动 ACP 连接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DESIGN_REMOTE_POLICY, ErrorCode } from '@monkeyai/protocol'
import { useSyncExternalStore } from 'react'
import { windowTarget } from '@/services/host'
import { clientCapabilityWrites } from '@/services/acp/capability-writes'
export function remoteDesignAvailable(): boolean { return clientCapabilityWrites.available() }
export function requireDesignTool(tool: string): void {
  if (windowTarget()?.transport !== 'relay') return
  const readable = DESIGN_REMOTE_POLICY.tools[tool]?.mode === 'read'
  if (!(readable ? clientCapabilityWrites.catalogAvailable() : remoteDesignAvailable())) throw new Error(ErrorCode.remoteHostUnsupported)
  if (!clientCapabilityWrites.supportsTool(tool)) throw new Error('design_tool_unavailable')
}
export function useDesignCatalogAvailable(): boolean {
  const readable = useSyncExternalStore(clientCapabilityWrites.subscribe, clientCapabilityWrites.catalogAvailable)
  return windowTarget()?.transport !== 'relay' || readable
}
export function useDesignImagesOnly(): boolean {
  return useSyncExternalStore(clientCapabilityWrites.subscribe, clientCapabilityWrites.imageOnly)
}
export function useDesignUnavailableKey(): string {
  const reason = useSyncExternalStore(clientCapabilityWrites.subscribe, clientCapabilityWrites.reason)
  return reason === 'remoteUnavailable' ? 'design.remoteUnavailable' : `design.resourceFailure.${reason}`
}
export function useDesignAvailable(): boolean {
  const available = useSyncExternalStore(clientCapabilityWrites.subscribe, clientCapabilityWrites.supported)
  return windowTarget()?.transport !== 'relay' || available
}
