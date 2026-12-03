import { useLayoutEffect, useRef, useState } from "react"
import { FlashIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { Spinner } from "@/components/ui/spinner"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { friendlyError } from "@/lib/device-chat-errors"
import type { PendingPermission } from "@/lib/device-interactions"
import { DevicePermissionDetails } from "./device-permission-details"
import "./device-permission-card.css"

interface PermissionCardProps {
  readonly ask: PendingPermission
  readonly cwd: string
  readonly onTrust?: () => Promise<void>
  readonly trustDisabled?: boolean
}

export function DevicePermissionCard({
  ask,
  cwd,
  onTrust,
  trustDisabled,
}: PermissionCardProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const submitting = useRef(false)
  const card = useRef<HTMLDivElement>(null),
    content = useRef<HTMLDivElement>(null),
    actions = useRef<HTMLDivElement>(null)
  const trust = useRef<HTMLButtonElement>(null),
    trustLabel = useRef<HTMLSpanElement>(null)
  const [fits, setFits] = useState(false)
  const canTrust = !!onTrust,
    inline = canTrust && fits
  const permission = ask.permission
  // 测量实际按钮，而非视口断点：侧栏和选项文案都能改变可用宽度。
  useLayoutEffect(() => {
    const box = card.current,
      body = content.current,
      row = actions.current,
      button = trust.current,
      label = trustLabel.current
    if (!box || !body || !row || !button || !label || !canTrust) return
    const buttons = Array.from(row.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement
    )
    function pixels(value: string) {
      return parseFloat(value) || 0
    }
    function measure() {
      if (!box || !body || !row || !button || !label || !box.clientWidth) return
      const style = getComputedStyle(button),
        rowStyle = getComputedStyle(row)
      const actionsWidth =
        buttons.reduce((w, el) => w + el.offsetWidth, 0) +
        Math.max(0, buttons.length - 1) * pixels(rowStyle.columnGap)
      const trustWidth =
        label.offsetWidth +
        pixels(style.paddingLeft) +
        pixels(style.paddingRight) +
        2 * pixels(style.borderTopWidth)
      const bodyStyle = getComputedStyle(body)
      setFits(
        box.clientWidth >=
          Math.ceil(
            pixels(bodyStyle.paddingLeft) +
              pixels(bodyStyle.paddingRight) +
              actionsWidth +
              pixels(getComputedStyle(box).columnGap) +
              trustWidth
          )
      )
    }
    measure()
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure)
    for (const el of [box, body, label, ...buttons]) observer?.observe(el)
    window.addEventListener("resize", measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [canTrust, permission])

  async function submit(action: () => Promise<void>) {
    if (submitting.current) return
    submitting.current = true
    setPending(true)
    setError("")
    try {
      await action()
    } catch (e) {
      setError(
        friendlyError(e instanceof Error ? e.message : "提交失败，请重试。")
      )
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  if (!permission)
    return (
      <div data-interaction="approval" className="mr-12 rounded-lg border p-3">
        <div className="text-sm font-medium">需要允许此操作</div>
        {ask.error ? (
          <div role="alert" className="mt-2 text-sm text-destructive">
            {friendlyError(ask.error)}
            <Button variant="link" size="xs" onClick={ask.load}>
              重试
            </Button>
          </div>
        ) : (
          <div role="status" className="mt-2 flex items-center gap-2 text-sm">
            <Spinner />
            正在加载…
          </div>
        )}
      </div>
    )
  return (
    <div
      ref={card}
      data-interaction="approval"
      data-permission-layout={inline ? "inline" : "stacked"}
      aria-busy={pending}
      className={
        "mr-0 grid min-w-0 gap-x-6 overflow-hidden rounded-xl border bg-card sm:mr-12 " +
        (inline
          ? "grid-cols-[minmax(0,1fr)_auto]"
          : "grid-cols-[minmax(0,1fr)]")
      }
    >
      <div
        ref={content}
        className="col-span-full flex min-w-0 flex-col gap-3 p-4 pb-3"
      >
        <DevicePermissionDetails call={permission.toolCall} cwd={cwd} />
      </div>
      <div
        ref={actions}
        className={
          "permission-actions mb-4 flex min-w-0 flex-wrap gap-2 " +
          (inline ? "ml-4" : "mx-4")
        }
      >
        {permission.options
          .filter((o) => o.kind !== "allow_always")
          .map((o) => (
            <Button
              key={o.optionId}
              type="button"
              className="min-w-20 rounded-[8px] px-4"
              variant={o.kind.startsWith("reject") ? "outline" : "default"}
              disabled={pending}
              onClick={() => void submit(() => ask.select(o.optionId))}
            >
              {o.kind === "allow_once"
                ? "允许这次"
                : o.kind === "reject_once"
                  ? "拒绝"
                  : o.name}
            </Button>
          ))}
      </div>
      {pending && (
        <p
          role="status"
          className="col-span-full mx-4 mb-4 text-sm text-muted-foreground"
        >
          正在提交…
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="col-span-full mx-4 mb-4 select-text break-words text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {onTrust && (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                ref={trust}
                type="button"
                variant={inline ? "outline" : "ghost"}
                className={
                  "permission-trust cursor-pointer px-3 shadow-none hover:bg-muted focus-visible:ring-inset " +
                  (inline
                    ? "col-start-2 row-start-2 mb-4 mr-4 h-9 rounded-[8px]"
                    : "h-11 w-full rounded-none border-0 border-t border-border bg-muted/50")
                }
                disabled={pending || trustDisabled}
                onClick={() => void submit(onTrust)}
              />
            }
          >
            <span
              ref={trustLabel}
              className="inline-flex w-max shrink-0 items-center gap-2"
            >
              <HugeiconsIcon
                icon={FlashIcon}
                className="size-3.5"
                size={14}
                strokeWidth={1.6}
                aria-hidden="true"
              />
              完全信任此对话
            </span>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            align={inline ? "end" : "center"}
            sideOffset={8}
            className="permission-trust-tooltip max-w-[min(280px,calc(100vw-32px))] whitespace-normal leading-relaxed"
          >
            允许 AI 在此对话中自动修改文件、运行命令，无需每次确认。
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
