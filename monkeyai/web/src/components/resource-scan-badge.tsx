import { HugeiconsIcon } from "@hugeicons/react"
import { useTranslation } from "react-i18next"
import { Badge } from "@/components/ui/badge"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { resultViews } from "@/lib/resource-security-scan"

export function ResourceScanBadge({ safe }: { safe?: boolean | null }) {
  const { t } = useTranslation()
  if (safe == null) return null
  const verdict = safe ? "safe" : "risky"
  const label = t(
    safe
      ? "pages.skills.securityScan.safeDescription"
      : "resources.scanRiskDetected"
  )
  return (
    <Tooltip>
      <Badge
        variant={safe ? "successOutline" : "destructive"}
        className="cursor-default px-1.5"
        render={<TooltipTrigger render={<span />} tabIndex={0} />}
        aria-label={label}
      >
        <HugeiconsIcon
          icon={resultViews[verdict].icon}
          aria-hidden="true"
          strokeWidth={1.5}
        />
      </Badge>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
