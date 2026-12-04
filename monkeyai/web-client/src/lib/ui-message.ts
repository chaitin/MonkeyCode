import type { TFunction } from "i18next"

export type UiMessage = string | { key: string; values?: Record<string, string | number> }

// Keep error metadata independent of browser-only i18n initialization.
export class LocalizedError extends Error {
  readonly translation: Exclude<UiMessage, string> | undefined

  constructor(key: string | undefined, fallback: string, values?: Record<string, string | number>) {
    super(fallback)
    this.translation = key ? { key, values } : undefined
  }
}

export function uiError(reason: unknown, fallbackKey: string): UiMessage {
  return reason instanceof LocalizedError && reason.translation
    ? reason.translation
    : reason instanceof Error && reason.message
      ? reason.message
      : { key: fallbackKey }
}

export function translateMessage(t: TFunction, message: UiMessage): string {
  return typeof message === "string" ? message : t(message.key, message.values ?? {})
}
