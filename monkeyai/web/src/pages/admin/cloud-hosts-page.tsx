import { useState } from "react"
import { useTranslation } from "react-i18next"
import { LockedFeatureOverlay } from "@/components/locked-feature-overlay"
import { useCapabilities } from "@/hooks/use-capabilities"
import { EngineHostsPage } from "./engine-hosts-page"
import { EnvironmentsPage } from "./environments-page"

export function CloudHostsPage() {
  const [revision, setRevision] = useState(0)
  const { t } = useTranslation()
  const capabilities = useCapabilities()
  const locked = capabilities?.allow_cloud_computer === false
  const lockedMessage = t("licenseCapabilities.brandingLocked")

  return (
    <div className="flex min-h-[calc(100dvh-5rem)] flex-col gap-4 p-4 pt-px">
      <div className="relative isolate min-w-0 rounded-xl [&>[role=status]]:rounded-xl">
        <div inert={locked}>
          <EngineHostsPage onHostSaved={() => setRevision((v) => v + 1)} />
        </div>
        {locked && <LockedFeatureOverlay message={lockedMessage} />}
      </div>
      <div className="relative isolate min-w-0 rounded-xl [&>[role=status]]:rounded-xl">
        <div inert={locked}>
          <EnvironmentsPage hostRevision={revision} locked={locked} />
        </div>
        {locked && <LockedFeatureOverlay message={lockedMessage} />}
      </div>
    </div>
  )
}
