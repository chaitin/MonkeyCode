export function withDesignPreferences(
  text: string,
  designType: string | undefined,
  header: string,
  style: string,
  designSystem: string,
) {
  if ((designType !== 'prototype' && designType !== 'slide_deck') || (!style && !designSystem)) return text
  return `${text}\n\n${header}${style}${designSystem}`
}

export const withInitialDesignPreferences = withDesignPreferences

export function designPreferencesKey(accountId: string | undefined, sessionId: string) {
  return `design-preferences:${accountId ?? ''}:${sessionId}`
}

export function saveDesignPreferences(storage: Pick<Storage, 'setItem'>, accountId: string | undefined, sessionId: string, preferences: object) {
  storage.setItem(designPreferencesKey(accountId, sessionId), JSON.stringify(preferences))
}
