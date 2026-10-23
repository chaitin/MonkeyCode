/**
 * [INPUT]: 依赖设置目录里的技能、规则与连接器，以及协议的资源变更类型。
 * [OUTPUT]: 导出 EXPERT_BUILDER_COMMAND 与 expertBuilderChanges。
 * [POS]: 首页「AI 创建专家」的预填规则：不关联规则与连接器，选中所有可用技能。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { connectorServerKey, type ResourcePreferenceChange } from '@monkeyai/protocol'
import type { ConfigView } from '@/features/settings/store'
import { catalogSkills } from '@/widgets/capabilities/capability-choices'

export const EXPERT_BUILDER_COMMAND = '/expert-builder'

/**
 * 新会话的预填资源选择：技能全选，规则与连接器全部关闭。
 * 必选规则由运行时强制生效，这里只关能关的；本机 MCP 与服务端连接器都用 mcp/<服务键>。
 */
export function expertBuilderChanges(config: ConfigView): ResourcePreferenceChange[] {
  const ids = catalogSkills(config).filter(skill => !skill.error).map(skill => skill.id)
  const changes: ResourcePreferenceChange[] = [{ kind: 'skill_selection', ids }]
  for (const rule of config.resourceRules ?? []) if (!rule.required) changes.push({ kind: 'resource', id: rule.id, enabled: false })
  for (const server of config.mcp) changes.push({ kind: 'resource', id: 'mcp/' + server.name, enabled: false })
  for (const connector of config.server.connectors) changes.push({ kind: 'resource', id: 'mcp/' + connectorServerKey(connector.id), enabled: false })
  return changes
}
