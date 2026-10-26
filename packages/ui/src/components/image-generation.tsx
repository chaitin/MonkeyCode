// beui.dev/components/agents/image-generation
// 动效、点阵和状态机按原组件保留。三个状态图标改用本项目的 hugeicons，不另引入 lucide。

import { Alert02Icon, Refresh01Icon, Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { cn } from "cn"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import type { CSSProperties, ReactNode } from "react"
import { useEffect, useRef } from "react"
import { useHoverCapable } from "../hooks/use-hover-capable"
import { EASE_IN_OUT, EASE_OUT, SPRING_PRESS } from "../lib/ease"

export type ImageGenerationStatus =
  | "queued"
  | "generating"
  | "refining"
  | "complete"
  | "error"

export interface ImageGenerationProps {
  /** The completed media. Pass an img, Next Image, canvas, video, or custom preview. */
  children?: ReactNode
  status?: ImageGenerationStatus
  /** Accessible description. Defaults to a description derived from prompt. */
  label?: string
  prompt?: string
  resolution?: string
  /** CSS aspect ratio reserved before generated media is available. */
  aspectRatio?: CSSProperties["aspectRatio"]
  size?: "compact" | "fluid"
  /** Lets the active dither cluster follow fine-pointer movement. */
  interactive?: boolean
  statusText?: string
  showStatus?: boolean
  onRetry?: () => void
  /** Defaults to the source copy's English label so callers can pass a translation. */
  retryLabel?: string
  className?: string
  mediaClassName?: string
  statusClassName?: string
}

const STATUS_TEXT: Record<ImageGenerationStatus, string> = {
  queued: "Waiting to generate",
  generating: "Generating image",
  refining: "Refining details",
  complete: "Image ready",
  error: "Generation failed",
}

const MEDIA_STATE: Record<
  ImageGenerationStatus,
  { filter: string; opacity: number; scale: number }
> = {
  queued: { filter: "blur(4px) saturate(0.75)", opacity: 0, scale: 1.02 },
  generating: { filter: "blur(3px) saturate(0.85)", opacity: 0, scale: 1.015 },
  refining: { filter: "blur(1.5px) saturate(0.95)", opacity: 0.62, scale: 1.005 },
  // 完成态不能留 blur(0)：Chromium 108 会因此再合成一层，Win7 上同一张图画两次。
  complete: { filter: "none", opacity: 1, scale: 1 },
  error: { filter: "blur(2px) saturate(0.5)", opacity: 0.28, scale: 1 },
}

const OVERLAY_OPACITY: Record<ImageGenerationStatus, number> = {
  queued: 1,
  generating: 1,
  refining: 0.48,
  complete: 0,
  error: 0,
}

const DOT_GAP = 10
const TWO_PI = Math.PI * 2

/** 点不跟文字色走。磨砂灰和暗色的文字色叠在底上几乎看不见，暗底用白点，亮底用暗点。
 *  只在尺寸变化时采样会把暗色的白点留在亮底上，切主题后必须重采。 */
function contrastDot(background: string): string {
  const probe = document.createElement("canvas")
  probe.width = 1
  probe.height = 1
  const context = probe.getContext("2d", { willReadFrequently: true })
  if (!context) return "#f5f6f8"
  context.fillStyle = "#000"
  context.fillStyle = background
  context.fillRect(0, 0, 1, 1)
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data
  const channel = (value: number) => {
    const scaled = value / 255
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
  return luminance < 0.45 ? "#f5f6f8" : "#1c1c1e"
}

function DitherMark({
  status,
  reduce,
}: {
  status: ImageGenerationStatus
  reduce: boolean
}) {
  if (status === "complete") {
    return <HugeiconsIcon icon={Tick02Icon} size={14} strokeWidth={2} aria-hidden="true" />
  }

  if (status === "error") {
    return <HugeiconsIcon icon={Alert02Icon} size={14} strokeWidth={2} aria-hidden="true" />
  }

  return (
    <motion.span
      aria-hidden="true"
      animate={reduce ? undefined : { rotate: 360 }}
      transition={{
        duration: 2.4,
        ease: EASE_IN_OUT,
        repeat: Number.POSITIVE_INFINITY,
      }}
      className="grid size-3.5 grid-cols-2 place-items-center gap-0.5"
    >
      <span className="size-1 rounded-[1px] bg-current" />
      <span className="size-1 rounded-[1px] bg-current opacity-55" />
      <span className="size-1 rounded-[1px] bg-current opacity-55" />
      <span className="size-1 rounded-[1px] bg-current" />
    </motion.span>
  )
}

function DitherField({
  interactive,
  reduce,
  status,
}: {
  interactive: boolean
  reduce: boolean
  status: ImageGenerationStatus
}) {
  const canHover = useHoverCapable()
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    let context: CanvasRenderingContext2D | null = null
    try {
      context = canvas?.getContext("2d") ?? null
    } catch {
      context = null
    }
    if (!canvas || !context) return

    let frame = 0
    let width = 0
    let height = 0
    let dotColor = "currentColor"
    const pointer = {
      x: 0,
      y: 0,
      targetX: 0,
      targetY: 0,
      inside: false,
    }
    const pointerEnabled = interactive && canHover && !reduce

    const syncDotColor = () => {
      const background = window.getComputedStyle(canvas.parentElement ?? canvas).backgroundColor
      dotColor = contrastDot(background)
    }

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      width = rect.width || canvas.clientWidth || 208
      height = rect.height || canvas.clientHeight || 208
      const dpr = Math.min(window.devicePixelRatio || 1, 2)

      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      syncDotColor()
      pointer.x = width / 2
      pointer.y = height / 2
      pointer.targetX = pointer.x
      pointer.targetY = pointer.y
    }

    const draw = (time: number) => {
      context.clearRect(0, 0, width, height)

      if (!pointer.inside) {
        pointer.targetX =
          width / 2 + (reduce ? 0 : Math.sin(time / 1700) * width * 0.12)
        pointer.targetY =
          height / 2 + (reduce ? 0 : Math.cos(time / 2100) * height * 0.1)
      }

      const follow = reduce ? 1 : pointer.inside ? 0.16 : 0.045
      pointer.x += (pointer.targetX - pointer.x) * follow
      pointer.y += (pointer.targetY - pointer.y) * follow

      const radius = Math.min(width, height) * 0.38
      const columns = Math.ceil(width / DOT_GAP) + 1
      const rows = Math.ceil(height / DOT_GAP) + 1
      const offsetX = (width - (columns - 1) * DOT_GAP) / 2
      const offsetY = (height - (rows - 1) * DOT_GAP) / 2

      context.fillStyle = dotColor

      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const anchorX = offsetX + column * DOT_GAP
          const anchorY = offsetY + row * DOT_GAP
          const deltaX = anchorX - pointer.x
          const deltaY = anchorY - pointer.y
          const distance = Math.hypot(deltaX, deltaY)
          const proximity = Math.max(0, 1 - distance / radius)
          const influence = proximity * proximity * (3 - 2 * proximity)
          const displacement = influence * influence * 9
          const directionX = distance > 0 ? deltaX / distance : 0
          const directionY = distance > 0 ? deltaY / distance : 0
          const x = anchorX + directionX * displacement
          const y = anchorY + directionY * displacement
          const dotRadius = 0.65 + influence * 0.85

          context.globalAlpha = 0.34 + influence * 0.58
          context.beginPath()
          context.arc(x, y, dotRadius, 0, TWO_PI)
          context.fill()
        }
      }

      context.globalAlpha = 1
      if (!reduce) frame = window.requestAnimationFrame(draw)
    }

    const handlePointerMove = (event: PointerEvent) => {
      if (!pointerEnabled) return
      const rect = canvas.getBoundingClientRect()
      pointer.inside = true
      pointer.targetX = event.clientX - rect.left
      pointer.targetY = event.clientY - rect.top
    }

    const handlePointerLeave = () => {
      pointer.inside = false
    }

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(resize)

    const repaint = () => {
      if (frame) window.cancelAnimationFrame(frame)
      frame = 0
      draw(performance.now())
    }

    // 圆形揭开截新画面时，计算样式可能还停在旧底色。属性变化后再补一帧，揭开结束也会再采。
    let themeFrame = 0
    const onTheme = () => {
      syncDotColor()
      repaint()
      if (themeFrame) window.cancelAnimationFrame(themeFrame)
      themeFrame = window.requestAnimationFrame(() => {
        themeFrame = 0
        syncDotColor()
        repaint()
      })
    }
    const themeObserver = new MutationObserver(onTheme)
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "data-accent", "data-theme-vt", "style"],
    })

    resize()
    resizeObserver?.observe(canvas)
    canvas.addEventListener("pointermove", handlePointerMove, { passive: true })
    canvas.addEventListener("pointerleave", handlePointerLeave)
    draw(0)

    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      if (themeFrame) window.cancelAnimationFrame(themeFrame)
      themeObserver.disconnect()
      resizeObserver?.disconnect()
      canvas.removeEventListener("pointermove", handlePointerMove)
      canvas.removeEventListener("pointerleave", handlePointerLeave)
    }
  }, [canHover, interactive, reduce])

  return (
    <motion.div
      aria-hidden="true"
      initial={false}
      animate={{ opacity: OVERLAY_OPACITY[status] }}
      transition={{ duration: reduce ? 0 : 0.4, ease: EASE_OUT }}
      className="absolute inset-0 overflow-hidden bg-muted"
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 size-full text-foreground"
      />
    </motion.div>
  )
}

export function ImageGeneration({
  children,
  status = "generating",
  label,
  prompt,
  resolution = "1024 × 1024",
  aspectRatio = "1 / 1",
  size = "compact",
  interactive = true,
  statusText,
  showStatus = true,
  onRetry,
  retryLabel = "Try again",
  className,
  mediaClassName,
  statusClassName,
}: ImageGenerationProps) {
  const reduce = useReducedMotion() ?? false
  const active =
    status === "queued" || status === "generating" || status === "refining"
  const mediaState = MEDIA_STATE[status]
  const resolvedStatusText = statusText ?? STATUS_TEXT[status]
  const resolvedLabel =
    label ?? (prompt ? `${resolvedStatusText}: ${prompt}` : resolvedStatusText)

  return (
    <div
      data-slot="image-generation"
      data-state={status}
      aria-busy={active}
      className={cn("w-full", className)}
    >
      <div
        className={cn(
          "w-full",
          size === "compact" && "mx-auto max-w-52",
        )}
      >
        <div
          role="img"
          aria-label={resolvedLabel}
          style={{ aspectRatio }}
          className="relative isolate w-full overflow-hidden rounded-xl bg-muted"
        >
          <motion.div
            aria-hidden={children ? undefined : true}
            initial={false}
            animate={
              reduce || status === "complete"
                ? { opacity: mediaState.opacity, filter: "none", scale: 1 }
                : {
                    filter: mediaState.filter,
                    opacity: mediaState.opacity,
                    scale: mediaState.scale,
                  }
            }
            transition={
              reduce ? { duration: 0 } : { duration: 0.4, ease: EASE_OUT }
            }
            data-image-media=""
            className={cn(
              "absolute inset-0 [&>*]:size-full [&>*]:object-cover [&_img]:size-full [&_img]:object-cover",
              mediaClassName,
            )}
          >
            {children}
          </motion.div>

          <AnimatePresence initial={false}>
            {active ? (
              <motion.div
                key="dither-field"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: reduce ? 0 : 0.25, ease: EASE_OUT }}
                className="absolute inset-0"
              >
                <DitherField
                  interactive={interactive}
                  reduce={reduce}
                  status={status}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>

          {resolution ? (
            <span className="absolute top-2 right-2 z-10 rounded-full bg-background/75 px-2 py-0.5 font-mono text-xs tabular-nums text-muted-foreground">
              {resolution}
            </span>
          ) : null}
        </div>

        {showStatus || prompt ? (
          <div className="mt-3 text-left">
            {showStatus ? (
              <div
                aria-live="polite"
                className={cn(
                  "flex min-h-5 items-center gap-2 text-sm font-medium text-foreground",
                  status === "error" && "text-destructive",
                  statusClassName,
                )}
              >
                <DitherMark status={status} reduce={reduce} />
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span
                    key={resolvedStatusText}
                    initial={reduce ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduce ? undefined : { opacity: 0, y: -4 }}
                    transition={{
                      duration: reduce ? 0 : 0.15,
                      ease: EASE_OUT,
                    }}
                  >
                    {resolvedStatusText}
                  </motion.span>
                </AnimatePresence>
              </div>
            ) : null}
            {prompt ? (
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                “{prompt}”
              </p>
            ) : null}
          </div>
        ) : null}

        {status === "error" && onRetry ? (
          <motion.button
            type="button"
            onClick={onRetry}
            whileTap={reduce ? undefined : { scale: 0.96 }}
            transition={SPRING_PRESS}
            className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-sm font-medium text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            <HugeiconsIcon icon={Refresh01Icon} size={16} strokeWidth={2} aria-hidden="true" />
            {retryLabel}
          </motion.button>
        ) : null}
      </div>
    </div>
  )
}
