/**
 * [INPUT]: 依赖会话移除记录、当前窗口的翻译上下文和 Sonner 通知。
 * [OUTPUT]: 导出技能移除通知的去重、标题与展示函数。
 * [POS]: 会话资源移除的用户提示；同一通知只展示一次，标题与说明随窗口语言更新。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createElement } from 'react'
import { useTranslation } from 'react-i18next'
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

function RemovedSkillsTitle({ skills }: { skills: RemovedSkill[] }) {
  const { t, i18n } = useTranslation()
  return removedSkillsTitle(skills, t, i18n.language)
}

function RemovedSkillsHint() {
  const { t } = useTranslation()
  return t('capabilities.skills.removedHint')
}

/** 运行时自动移除已确认删除的技能后提示用户 */
export function announceRemovedSkills(state: SessionResourceState): void {
  const removed = takeRemovedSkillsNotice(state)
  if (!removed) return
  toast.info(createElement(RemovedSkillsTitle, { skills: removed.skills }), {
    id: 'removed-skills:' + removed.notice,
    description: createElement(RemovedSkillsHint),
    closeButton: true,
    duration: 8000,
  })
}
