import type { AgentConnector } from '@monkeyai/protocol'

export const availableCredentials = (connector: AgentConnector) => (connector.credentials ?? []).filter(c => c.authorization_status === 'authorized' && c.mcp_gateway)
export function connectionDefaultEnabled(connector: AgentConnector): boolean {
  return connector.authorization_mode === 'independent' ? availableCredentials(connector).length === 1 : Boolean(connector.mcp_gateway && ['authorized', 'not_required'].includes(connector.authorization_status ?? ''))
}
export function selectedCredential(connector: AgentConnector, bindings: Record<string, string>) {
  const id = bindings[connector.id]
  const choices = availableCredentials(connector)
  return id ? choices.find(c => c.id === id) : choices.length === 1 ? choices[0] : undefined
}
