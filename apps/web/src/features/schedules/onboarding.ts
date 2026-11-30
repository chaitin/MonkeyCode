/**
 * [INPUT]: 读取当前界面语言、执行设备握手中的样例清单和旧版中英文文件名。
 * [OUTPUT]: 提供 onboardingAttachments，返回入职模板的三份随包附件。
 * [POS]: 模板编辑器展示执行设备实际提供的文件名，草稿和保存请求共用同一引用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { scheduleEn, scheduleZh } from '@/shared/i18n/locales/schedules'
import type { ScheduleAttachment } from './data'

const samples = ['checklist', 'accounts', 'training'] as const

export function onboardingAttachments(locale: string, files?: Readonly<Record<string, string>>): ScheduleAttachment[] {
  const legacy = locale.startsWith('zh') ? 'zh' : 'en'
  const requested = locale === 'zh-CN' || locale === 'en-US' ? legacy : locale
  const language = samples.every(id => files?.[requested + '/' + id]) ? requested : legacy
  const legacyNames = legacy === 'zh' ? scheduleZh.starters.onboarding : scheduleEn.starters.onboarding
  return samples.map(id => {
    const key = language + '/' + id
    return { name: files?.[key] || legacyNames[id], uri: 'schedule-sample:' + key }
  })
}
