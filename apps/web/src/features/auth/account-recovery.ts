/**
 * [INPUT]: 依赖协议定义的模型状态、账号恢复快照与当前账号的重新登录请求。
 * [OUTPUT]: 识别账号恢复动作和通知可承接的请求错误，提供账号级重新登录入口。
 * [POS]: 工作台、设置、积分共用的恢复约定；旧运行时仅识别已知的账号错误。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ConfigStatus } from '@monkeyai/protocol'

export type RecoveryAction = 'retry' | 'sign_in'

export interface RecoveryConfig {
  accountRecovery?: '' | RecoveryAction
  models: { status: ConfigStatus | null }
}

// 仅供旧配置快照及按字符串返回的同步错误使用，连接器和模型供应商的 401 有各自的凭证。
function legacyAction(message: string | null | undefined): RecoveryAction | undefined {
  if (!message) return
  const parts = message.split('; ').map(part => part.replace(/^调用密钥：/, ''))
  if (parts.every(part => part === '需要重新登录' || /^GET https?:\/\/\S+\/api\/v1\/models: HTTP 401$/.test(part))) return 'sign_in'
  if (parts.every(part => part === '暂时无法刷新登录状态，请检查网络或稍后重试')) return 'retry'
}

export function modelConnectionError(config: RecoveryConfig | null) {
  const status = config?.models.status
  return Boolean(status?.error && (config?.accountRecovery !== undefined ? status.connectionError : legacyAction(status.error)))
}

export function recoveryAction(config: RecoveryConfig | null): RecoveryAction | undefined {
  if (config?.accountRecovery === undefined) return legacyAction(config?.models.status?.error)
  // 目录仍是上次失败的快照，或服务暂时不可用时，重读即可。
  return config.accountRecovery || (modelConnectionError(config) ? 'retry' : undefined)
}

export function accountErrorAction(config: RecoveryConfig | null, message: string | null | undefined) {
  if (message && modelConnectionError(config) && message === config?.models.status?.error) return recoveryAction(config)
  return legacyAction(message)
}

type LoginHandler = (accountId: string, onRecovered?: () => void) => Promise<void>
let startLogin: LoginHandler | undefined

export function handleReauthentication(handler: LoginHandler) {
  startLogin = handler
  return () => { if (startLogin === handler) startLogin = undefined }
}

export function openReauthentication(accountId: string, onRecovered?: () => void) {
  void startLogin?.(accountId, onRecovered)
}
