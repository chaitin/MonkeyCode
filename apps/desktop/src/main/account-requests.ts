/**
 * [INPUT]: 依赖共享账号业务白名单、可信 IPC 和本机 runtime 认证代理。
 * [OUTPUT]: 注册 account:request，保留业务错误信封并拒绝执行与宿主管理方法。
 * [POS]: 应用级账号业务的路由入口；目标设备离线不改变控制端的服务端请求归属。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { isAccountRequestMethod, type AccountResponse } from '@monkeyai/host-bridge'
import { ErrorCode } from '@monkeyai/protocol'
import { handle, text } from './ipc'
import { accountRuntimeRequest } from './runtime'

export function setupAccountRequests(): void {
  handle('account:request', args => {
    const method = text(args[0], ErrorCode.invalidRequest, 128)
    if (!isAccountRequestMethod(method)) throw new Error(ErrorCode.invalidRequest)
    return [method, args[1]] as const
  }, async (event, method, params): Promise<AccountResponse<unknown>> => {
    try { return { result: await accountRuntimeRequest(event.sender, method, params) } }
    catch (cause) {
      const error = cause as { code?: unknown; message?: unknown; data?: unknown } | null
      return { error: {
        code: typeof error?.code === 'number' ? error.code : -32603,
        message: typeof error?.message === 'string' ? error.message : ErrorCode.runtimeUnavailable,
        ...(error?.data !== undefined ? { data: error.data } : {}),
      } }
    }
  })
}
