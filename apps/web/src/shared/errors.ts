/** Unwrap ACP's generic envelope and Electron's IPC prefix without showing stacks. */
export function errorMessage(error: unknown): string {
  const seen = new Set<unknown>()
  const unwrap = (value: unknown, depth: number): string => {
    if (depth > 5 || value == null || seen.has(value)) return ''
    seen.add(value)
    if (typeof value === 'string') return value.replace(/^Error invoking remote method '[^']+': /, '').replace(/^(?:OAuthError|Error): /, '').trim()
    if (typeof value !== 'object') return ''
    const object = value as { message?: unknown; data?: unknown; details?: unknown; reason?: unknown }
    const message = typeof object.message === 'string' ? unwrap(object.message, depth + 1) : ''
    if (message && !/^(?:Internal error|Invalid params|Unknown error|Error)$/i.test(message)) return message
    const data = unwrap(object.data, depth + 1) || unwrap(object.details, depth + 1)
    return data || (typeof object.reason === 'string' ? object.reason : message)
  }
  return unwrap(error, 0) || 'Unknown error'
}

/** A turn failure already emitted a session notification, but must still restore the draft. */
export class ReportedError extends Error {
  readonly reported = true
}

export function isReportedError(error: unknown): boolean {
  return error instanceof ReportedError
}

export function friendlyError(error: unknown, t: (key: string, options?: Record<string, unknown>) => string): string {
  const message = errorMessage(error)
  const unsupported = message.match(/thinking effort "([^"]+)" is not supported by this model \(supported: ([^)]+)\)/)
  if (unsupported) {
    const label = (value: string) => /^(minimal|low|medium|high|xhigh|max)$/.test(value) ? t('session.thinkingShort.' + value) : value
    return t('errors.unsupportedThinking', { effort: label(unsupported[1]), supported: unsupported[2].split(',').map(value => label(value.trim())).join(t('errors.listSeparator')) })
  }
  if (['session_running', 'Session is busy; cannot change thinking while running'].includes(message)) return t('errors.sessionRunning')
  // 前端 ACP 请求超时与宿主的运行时熔断都用固定标识，展示时翻译
  if (message === 'acp_timeout') return t('errors.timeout')
  if (message === 'runtime_failed') return t('errors.runtimeFailed')
  if (/^(Internal error|Unknown error)$/i.test(message)) return t('errors.unknown')
  return message
}
