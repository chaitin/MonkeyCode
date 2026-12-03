import { HugeiconsIcon } from "@hugeicons/react"
import { GraduationCapIcon } from "@hugeicons/core-free-icons"
import { memo, type CSSProperties } from "react"
import { expertAvatarColors } from "@/lib/device-expert-color"
import general from "@/assets/sidebar-general-assistant.png"
import design from "@/assets/sidebar-design-expert.png"

export const DeviceSessionAvatar = memo(function DeviceSessionAvatar({
  expertId,
}: {
  expertId: string
}) {
  const src = !expertId
    ? general
    : expertId === "monkeyai-design"
      ? design
      : undefined
  const name = !expertId ? "通用助理" : src ? "设计专家" : expertId
  return (
    <span
      className="dw-session-avatar"
      aria-hidden="true"
      title={name}
      style={src ? undefined : (expertAvatarColors(expertId) as CSSProperties)}
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          width={expertId ? 16 : 20}
          height={expertId ? 16 : 20}
        />
      ) : (
        <HugeiconsIcon icon={GraduationCapIcon} size={16} strokeWidth={1.5} />
      )}
    </span>
  )
})
