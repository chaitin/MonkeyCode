import { useEffect } from "react"
import { DirectionProvider } from "@base-ui/react/direction-provider"
import { useTranslation } from "react-i18next"
import { useAuth } from "@/hooks/use-auth"
import { useBranding } from "@/hooks/use-branding"
import { ClientPage } from "@/pages/client/client-page"

export default function App() {
  const { user, isLoading, sessionFailed, refresh } = useAuth()
  const { branding } = useBranding()
  const { i18n, t } = useTranslation()

  useEffect(() => {
    document.title = branding.product_name
  }, [branding.product_name])

  useEffect(() => {
    if (!isLoading && !sessionFailed && !user) window.location.replace("/login")
  }, [isLoading, sessionFailed, user])

  if (sessionFailed) return (
    <main className="grid min-h-screen place-content-center gap-4 text-center">
      <p role="alert">{t("login.sessionFailed")}</p>
      <button type="button" onClick={() => void refresh()}>{t("accountSettings.retry")}</button>
    </main>
  )
  if (isLoading || !user) return (
    <main role="status" className="grid min-h-screen place-items-center text-sm">
      {t("authUi.checking")}
    </main>
  )
  return <DirectionProvider direction={i18n.dir()}><ClientPage /></DirectionProvider>
}
