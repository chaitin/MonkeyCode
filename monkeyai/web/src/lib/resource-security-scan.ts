import {
  BlockedIcon,
  SecurityCheckIcon,
  SecurityPasswordIcon,
} from "@hugeicons/core-free-icons"
import { api, ApiError } from "@/lib/api"
import { LocalizedError } from "@/lib/ui-message"
import { base, type ResourceRow } from "@/lib/resources"

export type ScanResourceType = "skill" | "rule"
export type ResourceDetail = Pick<
  ResourceRow,
  | "name"
  | "description"
  | "name_i18n"
  | "description_i18n"
  | "user"
  | "origin"
  | "ownership_type"
  | "revision"
  | "audit_safe"
  | "audit_reason"
> & { file_count?: number }
export type ScanInput = {
  resourceType: ScanResourceType
  resourceId: string
  modelId: string
  prompt: string
}

export async function loadScanDetail(
  type: ScanResourceType,
  id: string,
  signal: AbortSignal
) {
  const options = { signal, cache: "no-store" } as const
  const path = base + "/" + type + "s/" + encodeURIComponent(id)
  if (type === "rule") {
    const resource = await api<ResourceDetail & { content: string }>(
      path,
      options
    )
    return { resource, prompt: resource.content }
  }
  const [resource, manifest] = await Promise.all([
    api<ResourceDetail>(path, options),
    api<{ content: string; revision: number }>(path + "/manifest", options),
  ])
  return resource.revision === manifest.revision
    ? { resource, prompt: manifest.content }
    : null
}

export type ScanOutcome = "safe" | "risky" | "failed"
export type AuditResult =
  { outcome: "safe" } | { outcome: "risky"; reason: string }
export type ScanState = "idle" | "scanning" | ScanOutcome

export const resultViews = {
  safe: {
    icon: SecurityCheckIcon,
    color: "text-success",
    title: "completed",
  },
  risky: {
    icon: BlockedIcon,
    color: "text-destructive",
    title: "completedWithRisk",
  },
  failed: {
    icon: SecurityPasswordIcon,
    color: "text-warning",
    title: "failed",
  },
} as const

export async function auditPrompt(
  input: ScanInput,
  signal: AbortSignal,
  language: string
): Promise<AuditResult> {
  const response = await api<{ safe: boolean; reason: string | null }>(
    base + "/prompt-audits",
    {
      method: "POST",
      signal,
      headers: { "Accept-Language": language },
      body: JSON.stringify({
        model_id: input.modelId,
        prompt: input.prompt,
        [input.resourceType === "rule" ? "rule_id" : "skill_id"]:
          input.resourceId,
      }),
    }
  )
  if (response?.safe === true && response.reason === null)
    return { outcome: "safe" }
  if (
    response?.safe === false &&
    typeof response.reason === "string" &&
    response.reason.trim()
  )
    return { outcome: "risky", reason: response.reason }
  throw new LocalizedError("webUi.requestFailed", "请求失败，请重试")
}

export function auditErrorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError && !error.translation && error.message
    ? error.message
    : fallback
}
