/**
 * [INPUT]: 依赖设置目录、会话资源状态与内置技能命令。
 * [OUTPUT]: 导出 useSessionSkillCommands，推导当前会话可用的斜杠命令。
 * [POS]: 会话输入框的命令适配器；和能力菜单共用选择规则，首次就绪时读取资源状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { SkillCommand } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig, useLocalizedExpert } from '@/features/settings/useLocalized'
import { COMPACT_COMMAND, withBuiltinCommands } from '@/features/sessions/skill-commands'
import { sessionSkillCommands } from './capability-choices'

/**
 * 会话的 `/` 命令在本地算：运行时推送的会话资源状态（专家、启用偏好）配上全局技能库，与能力菜单用同一份数据。
 * 第一次打开会话时拉一次资源状态，之后靠 sessionResourcesChanged 推送；切换会话不再有请求和空档。
 * 内置命令（/compact）只在已有会话里提供：新对话还没有可压缩的上下文。
 */
export function useSessionSkillCommands(sessionId: string, ready: boolean, expertId?: string): SkillCommand[] {
  const { t } = useTranslation()
  const config = useLocalizedConfig()
  const state = useSettings(s => s.sessionResources[sessionId])
  // 命令名不翻译，描述按界面语言显示
  const expert = useLocalizedExpert(state?.expert)
  const load = useSettings(s => s.loadResources)
  useEffect(() => {
    // 失败不在这里提示：能力菜单打开时会重试并展示错误
    if (ready && !state) void load(sessionId).catch(() => {})
  }, [sessionId, ready, state, load])
  return useMemo(() => withBuiltinCommands(sessionSkillCommands(config, state && { ...state, expert }, expertId), [{ name: COMPACT_COMMAND, description: t('session.compactCommand') }]), [config, state, expert, expertId, t])
}
