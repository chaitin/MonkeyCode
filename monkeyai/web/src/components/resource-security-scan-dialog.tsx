import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Shield02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { LoaderCircle } from "lucide-react"

import { ScanModelField } from "@/components/scan-model-field"
import { UserAvatar } from "@/components/user-avatar"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FieldError } from "@/components/ui/field"
import { api } from "@/lib/api"
import {
  loadScanDetail,
  auditPrompt,
  auditErrorMessage,
  resultViews,
  type ResourceDetail,
  type ScanInput,
  type ScanState,
  type ScanResourceType,
} from "@/lib/resource-security-scan"
import { cn } from "@/lib/utils"
import { base, localized } from "@/lib/resources"

function ResourceCreator({ user }: { user: ResourceDetail["user"] }) {
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    // Resource details contain a user summary; the avatar URL lives on the member profile.
    api<{ avatar_url?: string | null }>(
      base + "/users/" + encodeURIComponent(user.id),
      {
        signal: controller.signal,
      }
    )
      .then((profile) => {
        if (!controller.signal.aborted) setAvatarUrl(profile.avatar_url ?? null)
      })
      .catch(() => {
        /* Keep the default avatar if the profile is unavailable. */
      })
    return () => controller.abort()
  }, [user.id])

  const name = user.name || user.email || user.id
  return (
    <span className="flex min-w-0 items-center justify-end gap-2">
      <UserAvatar src={avatarUrl} className="!size-5" />
      <bdi className="truncate" title={name}>
        {name}
      </bdi>
    </span>
  )
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,3fr)] items-center gap-4 px-4 py-3 text-sm">
      <dt className="truncate text-muted-foreground" title={label}>
        {label}
      </dt>
      <dd className="min-w-0 break-words text-end">{children}</dd>
    </div>
  )
}

export function ResourceSecurityScanDialog({
  resourceType,
  resourceId,
  onClose,
}: {
  resourceType: ScanResourceType
  resourceId: string
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const [detail, setDetail] = useState<
    { resource: ResourceDetail; prompt: string } | "failed" | null
  >(null)
  const [detailAttempt, setDetailAttempt] = useState(0)
  const [scanState, setScanState] = useState<ScanState>("idle")
  const [reason, setReason] = useState("")
  const scanRequest = useRef<AbortController | null>(null)
  const [modelId, setModelId] = useState("")
  const changeModel = useCallback((id: string) => {
    setModelId(id)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    loadScanDetail(resourceType, resourceId, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) return
        setDetail(loaded?.prompt?.trim() ? loaded : "failed")
        if (loaded?.resource.audit_safe != null) {
          setScanState(loaded.resource.audit_safe ? "safe" : "risky")
          setReason(loaded.resource.audit_reason ?? "")
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setDetail("failed")
      })
    return () => controller.abort()
  }, [resourceType, resourceId, detailAttempt])

  useEffect(() => () => scanRequest.current?.abort(), [])

  const resource = detail && detail !== "failed" ? detail.resource : null
  const resourceText = resource ? localized(resource, i18n.language) : null
  const scanInput =
    detail && detail !== "failed" && modelId
      ? { resourceType, resourceId, modelId, prompt: detail.prompt }
      : null

  const label = (key: string) => t("pages.skills.securityScan." + key)
  const pageKey = resourceType === "skill" ? "pages.skills" : "pages.rules"
  const resourceLabel = (key: string) => t(pageKey + ".securityScan." + key)
  const result =
    scanState === "idle" || scanState === "scanning"
      ? null
      : resultViews[scanState]
  const isSystem = resource?.ownership_type === "system"
  const typeLabel =
    resourceType === "skill"
      ? t(isSystem ? "pages.skills.systemSkill" : "pages.skills.userSkill")
      : t(isSystem ? "pages.rules.systemRule" : "pages.rules.userRule")
  const modelFieldId = resourceType + "-scan-model"

  const startScan = async (input: ScanInput) => {
    if (scanRequest.current || !resource) return
    const controller = new AbortController()
    scanRequest.current = controller
    setScanState("scanning")
    try {
      const result = await auditPrompt(input, controller.signal, i18n.language)
      if (!controller.signal.aborted) {
        setScanState(result.outcome)
        setReason(result.outcome === "risky" ? result.reason : "")
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setScanState("failed")
        setReason(auditErrorMessage(error, t("webUi.requestFailed")))
      }
    } finally {
      scanRequest.current = null
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{label("title")}</DialogTitle>
          <DialogDescription>{resourceLabel("description")}</DialogDescription>
        </DialogHeader>

        <section className="min-w-0 space-y-3">
          <h3 className="text-sm font-medium">{resourceLabel("infoTitle")}</h3>
          {detail === "failed" ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <FieldError>{resourceLabel("detailError")}</FieldError>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setDetail(null)
                  setDetailAttempt((attempt) => attempt + 1)
                }}
              >
                {label("retry")}
              </Button>
            </div>
          ) : resource && resourceText ? (
            <dl className="divide-y rounded-lg border">
              <InfoRow label={t(pageKey + ".name")}>
                <bdi>{resourceText.name}</bdi>
              </InfoRow>
              <InfoRow label={t(pageKey + ".type")}>
                <Badge
                  variant="outline"
                  className="max-w-full"
                  title={typeLabel}
                >
                  <span className="truncate">{typeLabel}</span>
                </Badge>
              </InfoRow>
              <InfoRow label={label("creator")}>
                <ResourceCreator key={resource.user.id} user={resource.user} />
              </InfoRow>
              {resourceType === "skill" && resource.origin === "package" && (
                <InfoRow label={label("fileCount")}>
                  {resource.file_count}
                </InfoRow>
              )}
              {resourceText.description && (
                <InfoRow
                  label={t(
                    resourceType === "skill"
                      ? "pages.skills.skillDescription"
                      : "pages.rules.ruleDescription"
                  )}
                >
                  <bdi
                    className="block truncate"
                    title={resourceText.description}
                  >
                    {resourceText.description}
                  </bdi>
                </InfoRow>
              )}
            </dl>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {t("resources.loading")}
            </p>
          )}
        </section>

        <div className="grid gap-3">
          <ScanModelField
            id={modelFieldId}
            modelId={modelId}
            onChange={changeModel}
            disabled={scanState === "scanning"}
          />

          <section
            aria-live="polite"
            className={cn(
              "rounded-lg p-4 shadow-xs ring-1 ring-foreground/10",
              scanState === "safe" &&
                "bg-success/[0.03] ring-success/20 dark:bg-success/5",
              scanState === "risky" &&
                "bg-destructive/[0.03] ring-destructive/20 dark:bg-destructive/5",
              scanState === "failed" && "ring-foreground/5"
            )}
          >
            {scanState === "idle" && (
              <div className="flex items-start gap-3">
                <HugeiconsIcon
                  aria-hidden="true"
                  className="mt-0.5 size-5 shrink-0 text-muted-foreground"
                  icon={Shield02Icon}
                  strokeWidth={1.5}
                />
                <div className="min-w-0">
                  <p className="font-medium">{label("idleTitle")}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {label("idleDescription")}
                  </p>
                </div>
              </div>
            )}
            {scanState === "scanning" && (
              <div className="flex items-start gap-3">
                <LoaderCircle
                  strokeWidth={1.5}
                  aria-hidden="true"
                  className="mt-0.5 size-5 shrink-0 text-muted-foreground motion-safe:animate-spin"
                />
                <div className="min-w-0">
                  <p className="skill-scan-shimmer w-fit font-medium">
                    {label("scanning")}
                  </p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {resourceLabel("scanningHint")}
                  </p>
                </div>
              </div>
            )}
            {result && (
              <div className="flex items-start gap-3">
                <HugeiconsIcon
                  icon={result.icon}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  className={`mt-0.5 size-5 shrink-0 ${result.color}`}
                />
                <div className="min-w-0 flex-1">
                  <p className={cn("font-medium", result.color)}>
                    {label(result.title)}
                  </p>
                  <p
                    className={
                      scanState === "risky"
                        ? "mt-1 text-sm text-destructive"
                        : "mt-1 text-sm"
                    }
                  >
                    {scanState === "safe"
                      ? resourceLabel("safeDescription")
                      : reason}
                  </p>
                </div>
              </div>
            )}
          </section>
        </div>

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>
            {t("common.close")}
          </DialogClose>
          <Button
            disabled={scanState === "scanning" || !scanInput}
            loading={scanState === "scanning"}
            type="button"
            onClick={() => {
              if (scanInput) startScan(scanInput)
            }}
          >
            {scanState === "scanning"
              ? label("scanning")
              : result
                ? label("rescan")
                : label("start")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
