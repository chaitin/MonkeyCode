/**
 * [INPUT]: 依赖 Zustand，以及调用方提供的连接器标识和凭证启用动作。
 * [OUTPUT]: 导出 useConnectorSetup，保存一次凭证配置请求。
 * [POS]: composer 与页面弹窗的协调入口；菜单卸载后仍保留请求，不保存资源偏好。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'

export interface ConnectorSetupRequest {
  connectorId: string
  credentialId?: string
  onEnable(credentialId: string): Promise<void>
}

interface ConnectorSetupState {
  request: ConnectorSetupRequest | null
  show(request: ConnectorSetupRequest): void
  close(request?: ConnectorSetupRequest): void
}

export const useConnectorSetup = create<ConnectorSetupState>(set => ({
  request: null,
  show: request => set({ request }),
  close: request => set(state => !request || state.request === request ? { request: null } : {}),
}))
