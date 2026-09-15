import { useEffect, useMemo } from 'react'
import type { SkillCommand } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { sessionSkillCommands } from './capability-choices'

/**
 * 会话的 `/` 命令在本地算：运行时推送的会话资源状态（专家、启用偏好）配上全局技能库，与能力菜单用同一份数据。
 * 第一次打开会话时拉一次资源状态，之后靠 sessionResourcesChanged 推送；切换会话不再有请求和空档。
 */
export function useSessionSkillCommands(sessionId: string, ready: boolean, expertId?: string): SkillCommand[] {
  const config = useSettings(s => s.config)
  const state = useSettings(s => s.sessionResources[sessionId])
  const load = useSettings(s => s.loadResources)
  useEffect(() => {
    // 失败不在这里提示：能力菜单打开时会重试并展示错误
    if (ready && !state) void load(sessionId).catch(() => {})
  }, [sessionId, ready, state, load])
  return useMemo(() => sessionSkillCommands(config, state, expertId), [config, state, expertId])
}
