/**
 * [INPUT]: 依赖协议的资源变更类型。
 * [OUTPUT]: 导出 EXPERT_BUILDER_COMMAND 与 expertBuilderChanges。
 * [POS]: 「AI 创建专家」的预填规则拼装；技能、规则与连接键由页面层从目录算出后传入，本模块不依赖设置或能力层。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ResourcePreferenceChange } from '@monkeyai/protocol'

export const EXPERT_BUILDER_COMMAND = '/expert-builder'

/**
 * 新会话的预填资源选择：技能全选，规则与连接器全部关闭。
 * skills 是可用技能 ID（调用方已跳过出错项），rules 是可关闭的规则 ID，connections 是连接键（本机服务名或 server/<id>）。
 * 必选规则由运行时强制生效，调用方不应把它传进来。
 */
export function expertBuilderChanges(parts: { skills: string[]; rules: string[]; connections: string[] }): ResourcePreferenceChange[] {
  const changes: ResourcePreferenceChange[] = [{ kind: 'skill_selection', ids: parts.skills }]
  for (const id of parts.rules) changes.push({ kind: 'resource', id, enabled: false })
  for (const key of parts.connections) changes.push({ kind: 'resource', id: 'mcp/' + key, enabled: false })
  return changes
}
