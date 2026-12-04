import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import {
  thinkingLevel,
  thinkingFromLevel,
  type Thinking,
} from "@/lib/device-models"

const labels: Record<string, string> = {
  off: "关闭",
  on: "开启",
  minimal: "最低",
  low: "较低",
  medium: "中等",
  high: "较高",
  xhigh: "更高",
  max: "最高",
}

export function depthLabel(level: string) {
  return labels[level] ?? level
}

export function DeviceThinkingDepth({
  levels,
  thinking,
  disabled,
  onSelect,
}: {
  levels: string[]
  thinking?: Thinking
  disabled: boolean
  onSelect: (next: Thinking) => void
}) {
  const id = useId()
  const value = thinking
    ? thinkingLevel(thinking)
    : levels.includes("medium")
      ? "medium"
      : levels.find((level) => level !== "off")
  const track = useRef<HTMLDivElement>(null)
  const selected = useRef<HTMLLabelElement>(null)
  const [box, setBox] = useState<{
    left: number
    top: number
    width: number
    height: number
  } | null>(null)
  useLayoutEffect(() => {
    const item = selected.current,
      group = track.current
    if (!item || !group) {
      setBox(null)
      return
    }
    function measure() {
      if (!item) return
      const {
        offsetLeft: left,
        offsetTop: top,
        offsetWidth: width,
        offsetHeight: height,
      } = item
      setBox((prev) =>
        prev &&
        prev.left === left &&
        prev.top === top &&
        prev.width === width &&
        prev.height === height
          ? prev
          : { left, top, width, height }
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(group)
    for (const option of group.querySelectorAll("label"))
      observer.observe(option)
    return () => observer.disconnect()
  }, [levels, value])

  return (
    <>
      <div className="dw-depth-divider" aria-hidden="true" />
      <fieldset
        disabled={disabled}
        className="dw-depth"
        aria-labelledby={id}
        aria-describedby={id + "-hint"}
      >
        <div className="dw-depth-head">
          <span id={id}>思考深度</span>
          <span id={id + "-hint"}>越深越慢，考虑越周全</span>
        </div>
        <div className="dw-depth-track" ref={track}>
          {box && (
            <span
              aria-hidden="true"
              className="dw-model-tab-indicator dw-depth-indicator"
              style={
                {
                  "--active-tab-left": box.left + "px",
                  "--active-tab-top": box.top + "px",
                  "--active-tab-width": box.width + "px",
                  "--active-tab-height": box.height + "px",
                } as CSSProperties
              }
            />
          )}
          {levels.map((level) => (
            <label
              key={level}
              ref={value === level ? selected : undefined}
              className="dw-depth-option"
              data-off={level === "off" || undefined}
              data-selected={value === level || undefined}
            >
              <input
                type="radio"
                name={id}
                checked={level === value}
                value={level}
                onChange={() => onSelect(thinkingFromLevel(level))}
              />
              {depthLabel(level)}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  )
}
