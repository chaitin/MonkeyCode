/**
 * [INPUT]: 依赖协议中的连接器凭证、授权状态和网关信息。
 * [OUTPUT]: 导出可用凭证筛选、默认启用判断和凭证绑定解析函数。
 * [POS]: 设置与会话共用的连接器选择规则；默认启用看能不能定下凭证（记住的绑定或唯一可用），显式绑定失效时不回退到其他凭证。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { AgentConnector } from '@monkeyai/protocol'

export const availableCredentials = (connector: AgentConnector) => (connector.credentials ?? []).filter(c => c.authorization_status === 'authorized' && c.mcp_gateway)
/** 独立授权的连接器能定下用哪份凭证才默认开：上次用过的凭证还可用，或者只有一份可用。 */
export function connectionDefaultEnabled(connector: AgentConnector, bindings: Record<string, string> = {}): boolean {
  return connector.authorization_mode === 'independent' ? Boolean(selectedCredential(connector, bindings)) : Boolean(connector.mcp_gateway && ['authorized', 'not_required'].includes(connector.authorization_status ?? ''))
}
export function selectedCredential(connector: AgentConnector, bindings: Record<string, string>) {
  const id = bindings[connector.id]
  const choices = availableCredentials(connector)
  return id ? choices.find(c => c.id === id) : choices.length === 1 ? choices[0] : undefined
}
