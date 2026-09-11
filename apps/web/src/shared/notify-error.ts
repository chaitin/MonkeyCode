import i18next from 'i18next'
import { toast } from 'sonner'
import { friendlyError, isReportedError } from './errors'

export function notifyError(error: unknown, title?: string, id?: string) {
  if (isReportedError(error)) return
  const message = friendlyError(error, (key, options) => String(i18next.t(key, options)))
  toast.error(title ?? message, { id, description: title ? message : undefined, closeButton: true, duration: 8000 })
}
