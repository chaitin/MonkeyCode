import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useAppToast } from "@/components/animated-toast-provider"
import { LocalizedMessage } from "@/components/localized-message"
import { translateMessage, uiError, type UiMessage } from "@/lib/ui-message"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { FormError } from "./common"
import type { useEnvironmentData } from "@/hooks/use-environment-data"
import { api, ApiError } from "@/lib/api"
import type { Environment, Operation } from "@/lib/environments"

export type RuntimeInfo = {
  current_version: string
  latest_version: string
  can_update: boolean
  update_available: boolean
  reason?: string
  operation?: Operation
}

export function RuntimeUpgrade({
  environment,
  runtime,
  refreshOperations,
}: {
  environment: Environment
  runtime: ReturnType<typeof useEnvironmentData<RuntimeInfo>>
  refreshOperations: () => void
}) {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const path = `/api/admin/v1/environments/${environment.id}/runtime`
  const info = runtime.data
  const [request, setRequest] = useState<{
    version: string
    generation: number
    request_key: string
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<UiMessage>("")
  const available =
    info?.can_update &&
    (info.update_available || !info.current_version) &&
    !!info.latest_version
  const canConfirm =
    available &&
    request?.version === info.latest_version &&
    request?.generation === environment.generation
  async function submit() {
    if (!request || busy || !canConfirm) return
    setBusy(true)
    setError("")
    try {
      await api(path + "/upgrade", {
        method: "POST",
        body: JSON.stringify(request),
      })
      setRequest(null)
      refreshOperations()
    } catch (err) {
      setError(uiError(err, "webUi.requestFailed"))
      if (err instanceof ApiError && (err.status === 409 || err.status === 404))
        setRequest(null)
    } finally {
      setBusy(false)
      runtime.refresh()
    }
  }
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            if (!available) {
              showToast({
                status: runtime.error ? "error" : "info",
                title: (
                  <LocalizedMessage
                    message={
                      runtime.errorMessage ||
                      info?.reason || {
                        key: runtime.loading
                          ? "environmentAdmin.loading"
                          : "environmentAdmin.noRuntimeUpdate",
                      }
                    }
                  />
                ),
              })
              return
            }
            setError("")
            setRequest({
              version: info.latest_version,
              generation: environment.generation,
              request_key: crypto.randomUUID(),
            })
          }}
        >
          {t("pages.engineHosts.upgrade.shortAction")}
        </Button>
        <span className="min-w-0 break-all">
          {(info ? info.current_version : environment.runtime_version) ||
            t("environmentAdmin.runtimeUnknown")}
        </span>
      </div>
      {info?.operation && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("environmentAdmin.upgradeRuntime")} ·{" "}
          {info.operation.target_version} ·{" "}
          {t(`environmentAdmin.operationStates.${info.operation.status}`)}
        </p>
      )}
      {!request && <FormError error={translateMessage(t, error)} />}
      <AlertDialog
        open={!!request}
        onOpenChange={(open) => {
          if (!open && !busy) setRequest(null)
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("environmentAdmin.upgradeRuntime")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("environmentAdmin.confirmRuntime", {
                version: request?.version,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <FormError error={translateMessage(t, error)} />
          <AlertDialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setRequest(null)}
            >
              {t("environmentAdmin.cancel")}
            </Button>
            <Button
              disabled={busy || !canConfirm}
              onClick={() => void submit()}
            >
              {t(
                busy
                  ? "environmentAdmin.submitting"
                  : "environmentAdmin.confirm"
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
