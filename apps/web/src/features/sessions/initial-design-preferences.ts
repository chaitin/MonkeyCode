export function withDesignPreferences(
  text: string,
  designType: string | undefined,
  header: string,
  style: string,
  designSystem: string,
  location = '',
) {
  if (!designType || (!style && !designSystem)) return text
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
