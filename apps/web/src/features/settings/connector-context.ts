/**
 * [INPUT]: 依赖协议中的连接器凭证、授权状态和网关信息。
 * [OUTPUT]: 导出可用凭证筛选和凭证绑定解析函数。
 * [POS]: 设置与会话共用的凭证选择规则；记住的绑定或唯一可用凭证只决定使用哪份凭证，不启用连接器；显式绑定失效时不回退。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { AgentConnector } from '@monkeyai/protocol'

export const availableCredentials = (connector: AgentConnector) => (connector.credentials ?? []).filter(c => c.authorization_status === 'authorized' && c.mcp_gateway)
export function selectedCredential(connector: AgentConnector, bindings: Record<string, string>) {
  const id = bindings[connector.id]
  const choices = availableCredentials(connector)
  return id ? choices.find(c => c.id === id) : choices.length === 1 ? choices[0] : undefined
}
