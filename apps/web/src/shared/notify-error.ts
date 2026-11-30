/**
 * [INPUT]: 依赖当前窗口语言、本地化错误解析与 Sonner 通知。
 * [OUTPUT]: 按显示时的语言解释错误原因。已登录工作台可用账号恢复动作接管已识别的错误。
 * [POS]: 界面操作失败的即时提示，不改变会话执行状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createElement } from 'react'
import { useTranslation } from 'react-i18next'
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

function ErrorText({ error }: { error: unknown }) {
  const { t } = useTranslation()
  return friendlyError(error, t)
}

export function notifyError(error: unknown, title?: string, id?: string) {
  if (isReportedError(error) || reportAccountError(error)) return
  const message = createElement(ErrorText, { error })
  toast.error(title ?? message, { id, description: title ? message : undefined, closeButton: true, duration: 8000 })
}
