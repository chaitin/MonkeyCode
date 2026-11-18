/**
 * [INPUT]: 依赖本地化错误解析与 sonner 通知。
 * [OUTPUT]: 提供操作错误通知，允许已登录工作台用账号恢复动作接管已识别的错误。
 * [POS]: 界面操作失败的即时提示，不改变会话执行状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import i18next from 'i18next'
import { toast } from 'sonner'
import { errorMessage, friendlyError, isReportedError } from './errors'

type AccountErrorHandler = (message: string, accountId?: string) => boolean
let accountErrorHandler: AccountErrorHandler | undefined

export function handleAccountErrors(handler: AccountErrorHandler) {
  accountErrorHandler = handler
  return () => { if (accountErrorHandler === handler) accountErrorHandler = undefined }
}

export function reportAccountError(error: unknown, accountId?: string) {
  return accountErrorHandler?.(errorMessage(error), accountId) ?? false
}

export function notifyError(error: unknown, title?: string, id?: string) {
  if (isReportedError(error) || reportAccountError(error)) return
  const message = friendlyError(error, (key, options) => String(i18next.t(key, options)))
  toast.error(title ?? message, { id, description: title ? message : undefined, closeButton: true, duration: 8000 })
}
