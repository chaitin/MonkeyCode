/**
 * [INPUT]: 依赖设置仓库的会话启用、技能包准备与配置刷新，以及技能库投影。
 * [OUTPUT]: 导出 usePrepareSkillCommand，处理 `/` 选中的未启用或未下载技能。
 * [POS]: composer 斜杠命令与资源偏好之间的适配；新对话写草稿，已有会话写会话偏好。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import type { ResourcePreferenceChange, SkillCommand } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { validSkillCommand } from '@/features/sessions/skill-commands'
import { notifyError } from '@/shared/notify-error'
import { catalogSkills } from './capability-choices'

const SERVER_SKILL = 'skill/server/'

/**
 * `/` 选中技能后的准备：没启用的为当前对话启用；还没下载的先下载这一个包，返回包里的命令名交给输入框补全。
 * runtime 只认已启用技能的 /命令，所以启用必须先于发送完成。
 */
export function usePrepareSkillCommand(target: { sessionId: string } | { onDraftChange(change: ResourcePreferenceChange): void }) {
  const { t } = useTranslation()
  const enableInSession = useSettings(s => s.setSessionResourceEnabled)
  const prepareSkill = useSettings(s => s.prepareSkill)
  const loadConfig = useSettings(s => s.load)
  return async (command: SkillCommand): Promise<string | void> => {
    const id = command.resolveId ?? command.enableId
    if (!id) return
    if (command.enableId) {
      if ('sessionId' in target) await enableInSession(target.sessionId, command.enableId, true)
      else target.onDraftChange({ kind: 'resource', id: command.enableId, enabled: true })
    }
    const serverId = id.startsWith(SERVER_SKILL) ? id.slice(SERVER_SKILL.length) : undefined
    if (!command.resolveId) {
      // 和能力菜单一样提前准备新对话里的团队技能包，失败只提示，创建对话时还会再准备；已有会话由 runtime 在启用后准备
      if (serverId && !('sessionId' in target)) void prepareSkill(serverId).catch(() => notifyError(t('capabilities.issues.skillUnavailable')))
      return
    }
    if (!serverId) return
    try { await prepareSkill(serverId) }
    catch { throw new Error(t('capabilities.issues.skillUnavailable')) }
    // 下载后 runtime 才从包里读出命令名，刷新配置再取
    await loadConfig()
    const config = useSettings.getState().config
    const skill = config ? catalogSkills(config).find(s => s.id === id) : undefined
    if (!skill?.commandName || skill.invokable === false || !validSkillCommand(skill.commandName)) throw new Error(t('capabilities.skills.notInvokable', { name: command.name }))
    return skill.commandName
  }
}
