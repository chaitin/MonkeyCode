import { useTranslation } from "react-i18next"

export function ClientPage() {
  const { t } = useTranslation()
  return (
    <main className="grid min-h-screen place-items-center text-muted-foreground">
      <p>{t("webUi.clientInDevelopment")}</p>
    </main>
  )
}
