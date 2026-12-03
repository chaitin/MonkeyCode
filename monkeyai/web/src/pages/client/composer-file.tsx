import { useEffect, useRef } from "react"
import { Paperclip } from "lucide-react"
import type { DraftFile } from "@/lib/device-uploads"

export function ComposerFile({
  entry,
  disabled,
  onRemove,
}: {
  entry: DraftFile
  disabled: boolean
  onRemove: () => void
}) {
  const img = useRef<HTMLImageElement>(null)
  const preview =
    entry.file &&
    ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(
      entry.file.type
    )
  useEffect(() => {
    if (!img.current || !entry.file) return
    const url = URL.createObjectURL(entry.file)
    img.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [entry.file])
  return (
    <div className="dq-quote" role="group" aria-label={"附件：" + entry.name}>
      <span className="dq-quote-icon">
        {preview ? (
          <img
            className="size-[18px] rounded-sm object-cover"
            ref={img}
            alt=""
          />
        ) : (
          <Paperclip size={16} />
        )}
      </span>
      <span className="dq-quote-title flex-1" title={entry.name}>
        {entry.name}
      </span>
      {!entry.file && <small className="shrink-0">需重选</small>}
      <button
        type="button"
        className="dq-quote-remove"
        disabled={disabled}
        aria-label={"移除附件：" + entry.name}
        onClick={onRemove}
      >
        ×
      </button>
    </div>
  )
}
