/**
 * [INPUT]: 依赖本地化错误解析与 sonner 通知。
 * [OUTPUT]: 提供去除重复报告的 notifyError 入口。
 * [POS]: 界面操作失败的即时提示，不改变会话执行状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import i18next from 'i18next'
import { toast } from 'sonner'
import { friendlyError, isReportedError } from './errors'

export function notifyError(error: unknown, title?: string, id?: string) {
  if (isReportedError(error)) return
  const message = friendlyError(error, (key, options) => String(i18next.t(key, options)))
  toast.error(title ?? message, { id, description: title ? message : undefined, closeButton: true, duration: 8000 })
}
