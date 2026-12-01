/**
 * [INPUT]: 依赖控制端账号代理、共享方法白名单及 ACP 错误类型。
 * [OUTPUT]: 提供当前账号的代理请求、成员策略和审核查询。旧协议缺少接口时回退。
 * [POS]: 账号请求接缝；Desktop 不依赖目标设备连接，浏览器沿用原认证接入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { parseMemberResourcePolicy } from '@monkeyai/protocol/member-resource-policy'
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

export async function readMemberResourcePolicy(scope: { serverUrl: string; userId: string }) {
  try {
    const result = await requestAccount<unknown>('_monkeyai/resources/member-policy', scope)
    if (result && typeof result === 'object' && 'unsupported' in result && result.unsupported === true) return null
    return parseMemberResourcePolicy(result)
  } catch (error) {
    if (error instanceof RequestError && error.code === -32601) return null
    throw error
  }
}

/** 旧运行时未注册审核查询。其他失败由页面显示并允许重读。 */
export async function readResourceReview(method: '_monkeyai/resources/mine' | '_monkeyai/resources/share-history', params: unknown) {
  try {
    const value = await requestAccount<unknown>(method, params)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_resource_review_response')
    return 'unsupported' in value && value.unsupported === true ? null : value
  } catch (error) {
    if (error instanceof RequestError && error.code === -32601) return null
    throw error
  }
}
