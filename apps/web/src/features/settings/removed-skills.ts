/**
 * [INPUT]: 依赖会话移除通知、国际化与 toast。
 * [OUTPUT]: 导出技能移除通知的去重、标题与展示函数。
 * [POS]: 会话资源移除的用户提示；过期通知不重复展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import i18next from 'i18next'
import { toast } from 'sonner'
import type { RemovedSkill, SessionResourceState } from '@monkeyai/protocol'

const shown = new Set<string>()
/** 移除发生在发送或恢复对话时；之后重新加载页面拿到的旧通知不再弹出 */
const FRESH_MS = 2 * 60_000

/** 名称都取得到时逐个列出，否则只说数量，不把技能 ID 展示给用户 */
export function removedSkillsTitle(skills: RemovedSkill[], t: (key: string, options?: Record<string, unknown>) => string, language?: string): string {
  const names = skills.flatMap(skill => skill.name ? [skill.name] : [])
  if (names.length === skills.length) return t('capabilities.skills.removedNamed', { names: new Intl.ListFormat(language, { type: 'conjunction' }).format(names) })
  return t('capabilities.skills.removedCount', { count: skills.length })
}

/** 每次移除只提示一次，且只提示刚发生的移除 */
export function takeRemovedSkillsNotice(state: SessionResourceState, now = Date.now()): NonNullable<SessionResourceState['removedSkills']> | undefined {
  const removed = state.removedSkills
  if (!removed?.skills.length || shown.has(removed.notice) || now - removed.at > FRESH_MS) return
  shown.add(removed.notice)
  return removed
}

/** 运行时自动移除已确认删除的技能后提示用户 */
export function announceRemovedSkills(state: SessionResourceState): void {
  const removed = takeRemovedSkillsNotice(state)
  if (!removed) return
  const t = (key: string, options?: Record<string, unknown>) => String(i18next.t(key, options))
  toast.info(removedSkillsTitle(removed.skills, t, i18next.language), { id: 'removed-skills:' + removed.notice, description: t('capabilities.skills.removedHint'), closeButton: true, duration: 8000 })
}
