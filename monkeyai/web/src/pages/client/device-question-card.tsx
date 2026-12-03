import { useEffect, useId, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  HelpCircleIcon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import type { PendingQuestion } from "@/lib/device-interactions"
import "./device-question-card.css"

export function DeviceQuestionCard({
  ask,
  atBottom,
}: {
  ask: PendingQuestion
  atBottom: boolean
}) {
  const [step, setStep] = useState(0)
  const [picked, setPicked] = useState<Record<number, string[]>>({})
  const [custom, setCustom] = useState<Record<number, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")
  const lock = useRef(false),
    composing = useRef(false),
    compositionEnterUntil = useRef(0)
  const titleId = useId(),
    title = useRef<HTMLParagraphElement>(null),
    input = useRef<HTMLTextAreaElement>(null)
  const previous = useRef(0)
  const items = ask.questions,
    q = items?.[step]
  useEffect(() => {
    if (previous.current !== step) {
      composing.current = false
      compositionEnterUntil.current = 0
      ;(q?.options.length ? title.current : input.current)?.focus()
    }
    previous.current = step
  }, [step, q])
  const answered = (i: number) =>
    custom[i] ? !!custom[i].trim() : !!picked[i]?.length
  const complete = items?.every((_, i) => answered(i))
  const submit = async (skip = false) => {
    if (lock.current || (!skip && !complete)) return
    lock.current = true
    setSubmitting(true)
    setError("")
    try {
      await ask.answer(
        skip
          ? { cancelled: true }
          : {
              answers: items!.map((item, i) => {
                const extra = custom[i]?.trim()
                const choices = picked[i] ?? []
                return {
                  header: item.header,
                  question: item.question,
                  selected: extra ? [...choices, extra] : choices,
                  ...(extra && { custom: true }),
                }
              }),
            }
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : "回答未能送达，请重试。")
    } finally {
      lock.current = false
      setSubmitting(false)
    }
  }
  if (!q || !items)
    return (
      <div data-interaction="question" className="question-card">
        <div className="question-card-content">
          <div className="text-sm font-medium">需要确认</div>
          {ask.error ? (
            <>
              <div role="alert" className="mt-2 text-sm text-destructive">
                {ask.error}
                <Button variant="link" size="xs" onClick={ask.load}>
                  重试
                </Button>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={submitting}
                onClick={() => void submit(true)}
              >
                稍后回答
              </Button>
            </>
          ) : (
            <div role="status" className="mt-2 flex items-center gap-2 text-sm">
              <Spinner />
              正在加载…
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      </div>
    )
  const sel = picked[step] ?? []
  const match = q.question.match(/^「([^」\n]+)」\n([\s\S]+)$/)
  const context = [q.header, match?.[1]].filter(Boolean).join(" · ")
  const last = step === items.length - 1
  const toggle = (label: string) => {
    if (!q.multiSelect) setCustom((c) => ({ ...c, [step]: "" }))
    setPicked((p) => {
      const before = p[step] ?? []
      return {
        ...p,
        [step]: !q.multiSelect
          ? [label]
          : before.includes(label)
            ? before.filter((x) => x !== label)
            : [...before, label],
      }
    })
  }
  const options = q.options.map((o) => {
    const described = !!o.description?.trim()
    return (
      <Label
        key={o.label}
        className={[
          "question-option flex min-w-0 cursor-pointer gap-3 rounded-lg px-2 py-2 font-normal",
          described ? "items-start" : "items-center",
          sel.includes(o.label) && "question-option-selected",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {q.multiSelect ? (
          <Checkbox
            disabled={submitting}
            checked={sel.includes(o.label)}
            onCheckedChange={() => toggle(o.label)}
            className={described ? "mt-0.5" : ""}
          />
        ) : (
          <RadioGroupItem
            value={o.label}
            className={described ? "mt-0.5" : ""}
          />
        )}
        <span className="flex min-w-0 flex-col gap-0.5 break-words">
          <span className="text-sm leading-snug">{o.label}</span>
          {described && (
            <span className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
              {o.description}
            </span>
          )}
        </span>
      </Label>
    )
  })
  return (
    <div
      className="question-card"
      data-interaction="question"
      aria-label="需要确认"
      aria-busy={submitting}
    >
      <HugeiconsIcon
        icon={HelpCircleIcon}
        size={18}
        strokeWidth={1.5}
        className="question-card-icon"
        aria-hidden="true"
      />
      <div className="question-card-content">
        <div key={step} className="question-step flex min-w-0 flex-col gap-2.5">
          <div className="question-heading">
            <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
              {context && (
                <p className="question-context m-0 text-xs text-muted-foreground">
                  {context}
                </p>
              )}
              <p
                ref={title}
                id={titleId}
                tabIndex={-1}
                className="question-title m-0 select-text whitespace-pre-wrap break-words text-sm font-medium leading-6"
              >
                {match?.[2] ?? q.question}
              </p>
            </div>
            {items.length > 1 && (
              <span className="question-counter" aria-hidden="true">
                {step + 1}/{items.length}
              </span>
            )}
          </div>
          {options.length > 0 &&
            (q.multiSelect ? (
              <div
                role="group"
                aria-labelledby={titleId}
                className="grid gap-0.5"
              >
                {options}
              </div>
            ) : (
              <RadioGroup
                aria-labelledby={titleId}
                disabled={submitting}
                className="gap-0.5"
                value={sel[0] ?? null}
                onValueChange={(v) => toggle(String(v))}
              >
                {options}
              </RadioGroup>
            ))}
          <Textarea
            ref={input}
            rows={1}
            autoFocus={atBottom && !options.length}
            disabled={submitting}
            className="question-custom"
            aria-label="输入你的回答…"
            placeholder="输入你的回答…"
            value={custom[step] ?? ""}
            onChange={(e) => {
              const value = e.target.value
              setCustom((c) => ({ ...c, [step]: value }))
              if (value && !q.multiSelect)
                setPicked((p) => ({ ...p, [step]: [] }))
            }}
            onCompositionStart={() => {
              composing.current = true
              compositionEnterUntil.current = 0
            }}
            onCompositionEnd={() => {
              composing.current = false
              compositionEnterUntil.current = Date.now() + 500
            }}
            onKeyDown={(e) => {
              if (
                e.key !== "Enter" ||
                e.shiftKey ||
                composing.current ||
                e.nativeEvent.isComposing ||
                e.nativeEvent.keyCode === 229
              )
                return
              e.preventDefault()
              // 中文选字结束后的第一次回车不翻页、不提交。
              const selecting = Date.now() < compositionEnterUntil.current
              compositionEnterUntil.current = 0
              if (selecting) return
              if (last) void submit()
              else if (answered(step)) setStep(step + 1)
            }}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="question-actions">
          {items.length > 1 && (
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                className="question-nav"
                aria-label="上一题"
                disabled={submitting || step === 0}
                onClick={() => setStep(step - 1)}
              >
                <HugeiconsIcon
                  icon={ArrowLeft01Icon}
                  size={16}
                  aria-hidden="true"
                />
              </Button>
              <span className="question-progress" role="status">
                <span className="sr-only">
                  第 {step + 1} 题，共 {items.length} 题
                </span>
                {items.map((_, i) => (
                  <span
                    key={i}
                    aria-hidden="true"
                    className={
                      i === step
                        ? "question-dot question-dot-current"
                        : "question-dot"
                    }
                  />
                ))}
              </span>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="question-skip"
            disabled={submitting}
            onClick={() => void submit(true)}
          >
            稍后回答
          </Button>
          {last ? (
            <Button
              size="sm"
              className="question-submit"
              disabled={!complete || submitting}
              onClick={() => void submit()}
            >
              {submitting && <Spinner small />}确认选择
            </Button>
          ) : (
            <Button
              size="icon-sm"
              className="question-submit question-nav"
              aria-label="下一题"
              disabled={!answered(step) || submitting}
              onClick={() => setStep(step + 1)}
            >
              <HugeiconsIcon
                icon={ArrowRight01Icon}
                size={16}
                aria-hidden="true"
              />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
