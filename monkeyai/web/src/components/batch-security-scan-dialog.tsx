import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { LoaderCircle } from "lucide-react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ScanModelField } from "@/components/scan-model-field"
import {
  loadScanDetail,
  auditPrompt,
  auditErrorMessage,
  resultViews,
  type ScanResourceType,
  type AuditResult,
} from "@/lib/resource-security-scan"
import { cn } from "@/lib/utils"

export type ScanTarget = { id: string; name: string }
type ItemResult = AuditResult | { outcome: "failed"; reason: string }

export function BatchSecurityScanDialog({
  type,
  targets,
  onClose,
}: {
  type: ScanResourceType
  targets: readonly ScanTarget[]
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const [modelId, setModelId] = useState("")
  const [running, setRunning] = useState(false)
  const [results, setResults] = useState<ItemResult[]>([])
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const changeModel = useCallback((id: string) => {
    setModelId(id)
    setResults([])
  }, [])
  const close = () => {
    request.current?.abort()
    onClose()
  }
  const start = async () => {
    if (!modelId || request.current || !targets.length) return
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    setResults([])
    setRunning(true)
    try {
      for (const { id } of targets) {
        if (signal.aborted) return
        let result: ItemResult = {
          outcome: "failed",
          reason: resourceLabel("detailError"),
        }
        let auditing = false
        try {
          const detail = await loadScanDetail(type, id, signal)
          if (signal.aborted) return
          if (detail?.prompt?.trim()) {
            auditing = true
            result = await auditPrompt(
              {
                resourceType: type,
                resourceId: id,
                modelId,
                prompt: detail.prompt,
              },
              signal,
              i18n.language
            )
          }
        } catch (error) {
          if (signal.aborted) return
          result = {
            outcome: "failed",
            reason: auditErrorMessage(
              error,
              auditing ? t("webUi.requestFailed") : resourceLabel("detailError")
            ),
          }
        }
        if (signal.aborted) return
        const settled = result
        setResults((prev) => [...prev, settled])
      }
    } finally {
      if (!signal.aborted) setRunning(false)
      request.current = null
    }
  }
  const scanLabel = (key: string) => t("pages.skills.securityScan." + key)
  const resourceLabel = (key: string) =>
    t("pages." + type + "s.securityScan." + key)
  const progress = t("resources.batch.progress", {
    completed: results.length,
    total: targets.length,
    resource: t("resources.batch.resourceNames." + type),
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("resources.batchScan.title")}</DialogTitle>
          <DialogDescription>
            {t("resources.batchScan.selection", { count: targets.length })}
          </DialogDescription>
        </DialogHeader>
        <ScanModelField
          id="batch-scan-model"
          modelId={modelId}
          onChange={changeModel}
          disabled={running}
        />
        <div className="min-h-0 space-y-2">
          <p
            role="status"
            className="text-sm tabular-nums text-muted-foreground"
          >
            {progress}
          </p>
          <ul className="max-h-[40vh] divide-y overflow-y-auto rounded-lg border">
            {targets.map((target, i) => {
              const entry = results[i]
              const result = entry?.outcome
              const view = result ? resultViews[result] : null
              const active = running && i === results.length
              const title =
                result === "safe"
                  ? resourceLabel("safeDescription")
                  : view
                    ? scanLabel(view.title)
                    : active
                      ? scanLabel("scanning")
                      : t("resources.batchScan.queued")
              const reason =
                entry && entry.outcome !== "safe" ? entry.reason : null
              return (
                <li key={target.id} className="space-y-1 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <bdi
                      className="min-w-0 flex-1 truncate font-medium"
                      title={target.name}
                    >
                      {target.name}
                    </bdi>
                    <span
                      className={cn(
                        "flex items-center gap-1 text-xs",
                        view?.color ?? "text-muted-foreground"
                      )}
                    >
                      {view ? (
                        <HugeiconsIcon
                          icon={view.icon}
                          className="size-4"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      ) : active ? (
                        <LoaderCircle
                          className="size-4 motion-safe:animate-spin"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                      ) : null}
                      {title}
                    </span>
                  </div>
                  {reason && (
                    <p
                      className={
                        result === "risky"
                          ? "text-destructive"
                          : "text-muted-foreground"
                      }
                    >
                      {reason}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            {running
              ? t("resources.batchScan.stopAndClose")
              : t("common.close")}
          </Button>
          <Button
            type="button"
            loading={running}
            disabled={!modelId || running || !targets.length}
            onClick={start}
          >
            {running
              ? scanLabel("scanning")
              : results.length
                ? scanLabel("rescan")
                : scanLabel("start")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
