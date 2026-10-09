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
