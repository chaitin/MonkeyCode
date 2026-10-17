/**
 * [INPUT]: 依赖控制端账号代理、共享方法白名单及 ACP 错误类型。
 * [OUTPUT]: 提供 requestAccount，访问当前控制端的账号业务。
 * [POS]: 账号请求接缝；Desktop 不依赖目标设备连接，浏览器沿用原认证接入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { RequestError } from '@agentclientprotocol/sdk'
import { isAccountRequestMethod } from '@monkeyai/host-bridge'
import { host } from '@/services/host'
import { connect } from '@/services/acp'

export async function requestAccount<T>(method: string, params: unknown): Promise<T> {
  if (!isAccountRequestMethod(method)) throw new RequestError(-32600, 'invalid_request')
  if (host.kind !== 'electron' || !host.accountRequest) return (await connect()).request<T>(method, params)
  const response = await host.accountRequest<T>(method, params)
  if (response.error) throw new RequestError(response.error.code, response.error.message, response.error.data)
  return response.result
}
