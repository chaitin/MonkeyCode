import { LockComputerIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react"

type LockedFeatureOverlayProps = {
  message: string
  icon?: IconSvgElement
}

// Render inside a positioned container. Disable the underlying controls separately.
export function LockedFeatureOverlay({
  message,
  icon = LockComputerIcon,
}: LockedFeatureOverlayProps) {
  return (
    <div
      className="group/feature-lock absolute inset-0 z-10 grid place-items-center bg-card/20 p-4 text-center text-sm font-medium text-card-foreground backdrop-blur-[1px] transition-[background-color,backdrop-filter] hover:bg-card/60 hover:backdrop-blur-[4px] motion-reduce:transition-none"
      role="status"
    >
      <span className="flex flex-col items-center gap-4 opacity-0 transition-opacity group-hover/feature-lock:opacity-100 motion-reduce:transition-none">
        <HugeiconsIcon icon={icon} className="size-8" aria-hidden="true" />
        {message}
      </span>
    </div>
  )
}
