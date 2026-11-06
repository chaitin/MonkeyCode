/**
 * [INPUT]: 依赖调用方提供设计偏好是否启用、偏好文案、任务路径与按账号隔离的存储。
 * [OUTPUT]: 提供首条及后续消息的偏好拼接、任务说明路径和偏好存储入口。
 * [POS]: 首页与会话页共用的偏好转换层；启用条件跟随选择入口，不依赖设计类型，不读取资源目录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function withDesignPreferences(
  text: string,
  enabled: boolean,
  header: string,
  style: string,
  designSystem: string,
  location = '',
) {
  if (!enabled || (!style && !designSystem)) return text
  return `${text}\n\n${header}${style}${designSystem}${location ? `\n${location}` : ''}`
}

export const withInitialDesignPreferences = withDesignPreferences

export function designTaskFilePath(cwd: string, localDesignPath: string) {
  return `${cwd.replaceAll('\\', '/').replace(/\/+$/, '')}/${localDesignPath}/DESIGN_TASK.md`
}

export function designPreferencesKey(accountId: string | undefined, sessionId: string) {
  return `design-preferences:${accountId ?? ''}:${sessionId}`
}

export function saveDesignPreferences(storage: Pick<Storage, 'setItem'>, accountId: string | undefined, sessionId: string, preferences: object) {
  storage.setItem(designPreferencesKey(accountId, sessionId), JSON.stringify(preferences))
}
