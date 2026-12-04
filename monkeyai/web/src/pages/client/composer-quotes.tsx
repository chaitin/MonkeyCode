import { useMemo, useState } from "react"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import type { MessageQuote } from "@/lib/device-message-quotes"
import { parseUserMarkdown, type UserMarkdownInline } from "@/lib/user-markdown"
import "./composer-quotes.css"

function inlineText(p: UserMarkdownInline): string {
  return p.type === "strong" ? p.children.map(inlineText).join("") : p.text
}
export function ComposerQuote({
  quote,
  disabled,
  onRemove,
  onViewSource,
  excerpt = false,
}: {
  quote: MessageQuote
  disabled?: boolean
  onRemove?: () => void
  onViewSource?: () => void
  excerpt?: boolean
}) {
  const [open, setOpen] = useState(false)
  const display = useMemo(
    () =>
      excerpt
        ? quote.text
        : parseUserMarkdown(quote.text)
            .map((b) =>
              b.type === "code"
                ? b.text
                : b.type === "heading"
                  ? b.children.map(inlineText).join("")
                  : b.lines.map((l) => l.map(inlineText).join("")).join("\n")
            )
            .join("\n") || quote.text,
    [quote.text, excerpt]
  )
  const chars = Array.from(display.replace(/\s+/gu, " ").trim())
  const date = new Date(quote.at)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="dq-quote" role="group" aria-label="消息引用">
        <PopoverTrigger
          type="button"
          openOnHover
          delay={200}
          closeDelay={120}
          className="dq-quote-trigger"
        >
          <span className="dq-quote-icon">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden="true"
            >
              <rect x="3" y="4" width="18" height="16" rx="4" />
              <path d="M8 9h8M8 13h5" />
            </svg>
          </span>
          <span className="dq-quote-title">
            {chars.slice(0, 100).join("")}
            {chars.length > 100 ? "…" : ""}
          </span>
        </PopoverTrigger>
        {onRemove && (
          <button
            type="button"
            className="dq-quote-remove"
            disabled={disabled}
            aria-label="移除引用"
            onClick={onRemove}
          >
            ×
          </button>
        )}
      </div>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className="dq-quote-popover"
        aria-label="消息引用"
        initialFocus={(interaction) => interaction === "keyboard"}
        finalFocus={(interaction) => interaction === "keyboard"}
      >
        <div className="dq-quote-heading">
          <span>{quote.role === "user" ? "你" : "助手"}</span>
          {Number.isFinite(date.getTime()) && (
            <time dateTime={date.toISOString()}>
              {date.toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </time>
          )}
          {onViewSource && (
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onViewSource()
              }}
            >
              跳转原文
            </button>
          )}
        </div>
        <div className="dq-quote-text" tabIndex={0}>
          {display}
        </div>
      </PopoverContent>
    </Popover>
  )
}
