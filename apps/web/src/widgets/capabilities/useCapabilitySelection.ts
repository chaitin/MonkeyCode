/**
 * [INPUT]: 依赖设置目录、会话资源快照与 capability-choices 的选择规则。
 * [OUTPUT]: 提供 useCapabilitySelection，返回当前专家 ID、菜单条目、分类数量与已选总数。
 * [POS]: 页面常驻计数和可卸载菜单共用的只读投影；草稿叠加默认偏好，会话按配置版本选择专家，不发起请求。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useMemo } from 'react'
import type { ExpertSummary, ResourcePreferenceChange } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig, useLocalizedExpert } from '@/features/settings/useLocalized'
import { draftPreferences, ruleChoices, skillChoices, toolChoices } from './capability-choices'

export function useCapabilitySelection({ sessionId, expertId, configurationRevision, changes, draftExpert }: {
  draftExpert?: ExpertSummary
  sessionId?: string
  expertId?: string
  configurationRevision?: number
  changes?: ResourcePreferenceChange[]
}) {
  const config = useLocalizedConfig()
  const state = useSettings(s => sessionId ? s.sessionResources[sessionId] : undefined)
  const sessionExpert = useLocalizedExpert(state?.expert)
  return useMemo(() => {
    const useSnapshot = state && (state.configurationRevision ?? 0) >= (configurationRevision ?? 0)
    const snapshotExpert = useSnapshot ? sessionExpert : undefined
    const activeExpertId = snapshotExpert?.id ?? expertId ?? ''
    const expert = snapshotExpert ?? draftExpert ?? config?.expertSummaries.find(item => item.id === activeExpertId)
    const preferences = changes && config ? draftPreferences(config, changes, expert) : state?.preferences
    const rules = config && preferences ? ruleChoices(config, preferences, expert, state) : []
    const skills = config && preferences ? skillChoices(config, preferences, expert, state) : []
    const tools = config && preferences ? toolChoices(config, preferences, state, expert) : { builtin: [], connections: [] }
    // 数量与分类菜单一致：技能投影已排除专家自带项，连接不按工具数累加。
    const counts = {
      rules: rules.filter(item => item.selected).length,
      skills: skills.filter(item => item.selected).length,
      knowledgeBases: new Set([...(preferences?.knowledge_base_ids ?? []), ...(changes ? expert?.knowledgeBaseIds ?? [] : [])]).size,
      connections: tools.connections.filter(item => item.selected).length,
    }
    return { config, state, expert, activeExpertId, preferences, rules, skills, tools, counts, total: Object.values(counts).reduce((sum, count) => sum + count, 0) }
  }, [config, state, sessionExpert, expertId, configurationRevision, changes, draftExpert])
}
