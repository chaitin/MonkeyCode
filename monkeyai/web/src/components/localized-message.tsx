import { useTranslation } from "react-i18next"
import { translateMessage, type UiMessage } from "@/lib/ui-message"
import { dateTime } from "@/lib/billing"

export function LocalizedMessage({ message, dates, valueKeys }: { message: UiMessage; dates?: Record<string, string>; valueKeys?: Record<string, string> }) {
  const { t, i18n } = useTranslation()
  const localized = typeof message === "string" ? message : {
    ...message,
    values: {
      ...message.values,
      ...Object.fromEntries(Object.entries(valueKeys ?? {}).map(([key, translationKey]) => [key, t(translationKey)])),
      ...Object.fromEntries(Object.entries(dates ?? {}).map(([key, value]) => [key, dateTime(value, undefined, i18n.resolvedLanguage ?? i18n.language)])),
    },
  }
  return <>{translateMessage(t, localized)}</>
}
