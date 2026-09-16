import type { AgentConnector, ConnectorDependency, ResourceIssue, ResourceOwnership } from './resources'
/** Client resource choices and presentation-safe engine snapshots. */
export interface ToolFilter {
  whitelist?: string[]
  blacklist?: string[]
}

export interface ConnectorProviderRef {
  identifier: string
  required: boolean
  tool_filter: ToolFilter
}

/** Authoring data owned by the client; the runtime compiles expert.json and its files. */
export interface LocalExpertDefinition {
  id: string
  name: string
  description: string
  category?: string
  tags?: string[]
  prompt: string
  default_model: string
  builtin_tools: ToolFilter
  skill_ids: string[]
  rule_ids: string[]
  connectors: ConnectorDependency[]
}

export interface ResourcePreferences {
  enabled: Record<string, boolean>
  tool_states: Record<string, Record<string, boolean>>
  builtin_tools: ToolFilter
  connector_bindings: Record<string, string>
}

export type ResourcePreferenceChange =
  | { kind: 'resource'; id: string; enabled: boolean }
  | { kind: 'mcp_tool'; server: string; name: string; enabled: boolean }
  | { kind: 'builtin_tool'; name: string; enabled: boolean }
  | { kind: 'connector_credential'; connectorId: string; credentialId: string }

export interface RuntimeResourceItem {
  id: string
  kind: 'rule' | 'skill' | 'expert' | 'tool' | 'mcp_server'
  name: string
  source?: string
  parent_id?: string
  version?: string
  digest?: string
  enabled: boolean
  available: boolean
  status: string
  reason?: string
}

export interface ResourceSnapshot {
  revision: number
  state_version: number
  items: RuntimeResourceItem[]
}

export interface ExpertSummary extends ResourceOwnership {
  id: string
  name: string
  description: string
  skills: { id: string; name: string; description: string; invokable?: boolean }[]
  ruleIds?: string[]
  connectors?: ConnectorDependency[]
}

/** Public, currently callable skill name; no prompt bodies or package paths. */
export interface SkillCommand {
  name: string
  description: string
  /** 客户端内置命令（如 /compact），不对应技能包，也不发给引擎 */
  builtin?: true
}

export interface ConversationRule extends ResourceOwnership {
  id: string
  referenceId: string
  name: string
  content: string
  source: 'team' | 'personal'
}

export interface SessionResourceState {
  sessionId: string
  instance: number
  snapshot: ResourceSnapshot | null
  updating: boolean
  error: string | null
  preferences: ResourcePreferences
  preferencesRevision: number
  expert?: ExpertSummary
  connectors?: AgentConnector[]
  connectorIssues?: ResourceIssue[]
}
