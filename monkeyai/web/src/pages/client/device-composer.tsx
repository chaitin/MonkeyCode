import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react"
import { ArrowUp, LoaderCircle, Square } from "lucide-react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Maximize01Icon, Minimize01Icon } from "@hugeicons/core-free-icons"
import "./device-composer.css"
import { Button } from "@/components/ui/button"
import type { PlanStep, Project } from "@/lib/device-workspace"
import type { DeviceChannel } from "@/lib/device-connection"
import { DeviceQueue, type QueueDispatch } from "./device-queue"
import { DeviceTaskPlan } from "./device-task-plan"
import { ComposerQuote } from "./composer-quotes"
import { ComposerFile } from "./composer-file"
import type { DraftFile } from "@/lib/device-uploads"
import type { MessageQuote } from "@/lib/device-message-quotes"
import { DeviceModelPicker } from "./device-model-picker"
import {
  newModelSelection,
  type NewModelDraft,
  type Selection,
} from "@/lib/device-models"
import { useDeviceModelCatalog } from "./use-device-model-catalog"
import {
  ComposerTools,
  PermissionControl,
  WorkspaceControl,
} from "./composer-controls"
import type { ComposerChoice } from "@/lib/device-composer-options"
import { stopTarget, stopTurn, type Turn } from "@/lib/device-turn"

type StopAttempt = {
  channel: DeviceChannel
  id: string
  result: "waiting" | "unknown" | Awaited<ReturnType<typeof stopTurn>>
}
const stopFeedback = {
  waiting: "正在请求设备停止所选轮次…",
  stopped: "设备已确认停止所选轮次。",
  expired: "所选轮次已不再运行，未停止其他轮次。",
  notStopped: "设备匹配到所选轮次，但未确认停止。",
  unknown: "停止结果未确认，请核对会话状态。",
}

const touchQuery = "(pointer: coarse)"
function watchTouch(callback: () => void) {
  const media = matchMedia(touchQuery)
  media.addEventListener("change", callback)
  return () => media.removeEventListener("change", callback)
}
const touchInput = () => matchMedia(touchQuery).matches

export function DeviceComposer({
  focusRequest,
  session,
  inputHistory,
  project,
  projects,
  controlsChannel,
  choice,
  knownExperts,
  optionsDisabled,
  configuring,
  onOption,
  onModelConfirmed,
  draft,
  editor: input,
  quotes,
  files,
  onFiles,
  onRemoveFile,
  onAuthorizeFiles,
  attachmentIssue,
  quoteLimit,
  onViewSource,
  onRemoveQuote,
  onDraft,
  onProject,
  onSend,
  disabled,
  sending,
  pending,
  notice,
  queueChannel,
  turn,
  plan,
}: {
  focusRequest: number
  session: string
  inputHistory?: readonly string[]
  project: string
  projects: Project[]
  controlsChannel?: DeviceChannel
  choice?: ComposerChoice
  knownExperts: string[]
  optionsDisabled: boolean
  configuring: boolean
  onOption: (change: { mode: string } | { expertId: string }) => void
  onModelConfirmed: (next: NonNullable<Turn["modelState"]>) => void
  draft: string
  editor: RefObject<HTMLTextAreaElement | null>
  quotes: MessageQuote[]
  files: DraftFile[]
  onFiles: (files: File[]) => void
  onRemoveFile: (id: string) => void
  onAuthorizeFiles?: () => void
  attachmentIssue: string
  quoteLimit: number
  onViewSource: (q: MessageQuote) => void
  onRemoveQuote: (id: string) => void
  onDraft: (text: string) => void
  onProject: (id: string) => void
  onSend: (selection?: Selection) => void
  disabled: boolean
  sending: boolean
  pending?: string
  notice: string
  queueChannel?: DeviceChannel
  turn?: Turn
  plan?: PlanStep[]
}) {
  const hint = useId()
  const picker = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const hasInput = !!draft.trim() || !!files.length
  const mobile = useSyncExternalStore(watchTouch, touchInput)
  const composing = useRef(false)
  const [expanded, setExpanded] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const toggleExpanded = (value: boolean) => {
    setExpanded(value)
    input.current?.focus({ preventScroll: true })
  }
  const queue = useRef<{ next(): void }>(null)
  const [dispatch, setDispatch] = useState<QueueDispatch>()
  const queueState =
    dispatch?.channel === queueChannel && dispatch?.session === session
      ? dispatch
      : undefined
  const activeDispatch = queueState?.submitting ? queueState : undefined
  const recallEnabled = !!(
    queueChannel?.canWrite &&
    inputHistory?.length &&
    queueState &&
    !queueState.hasMessages &&
    !activeDispatch &&
    !sending &&
    pending === undefined &&
    !files.length &&
    !configuring &&
    !quotes.length
  )
  const [browsing, setBrowsing] = useState<{
    entries: readonly string[]
    index: number
    channel: DeviceChannel
  } | null>(null)
  if (
    browsing &&
    (!recallEnabled ||
      browsing.channel !== queueChannel ||
      draft !== browsing.entries[browsing.index])
  )
    setBrowsing(null)
  const [attempt, setAttempt] = useState<StopAttempt>()
  const stopLock = useRef(false)
  const [modelBusy, setModelBusy] = useState(false)
  const catalog = useDeviceModelCatalog(controlsChannel)
  const [modelDraft, setModelDraft] = useState<NewModelDraft>({})
  const selection = session
    ? undefined
    : newModelSelection(catalog.models, modelDraft)
  function changeModelDraft(change: Selection) {
    const model = change.model ?? selection?.model
    setModelDraft((prior) => ({
      ...prior,
      ...(change.model || change.thinking ? { model } : {}),
      ...(model && change.thinking
        ? { depths: { ...prior.depths, [model]: change.thinking } }
        : {}),
      ...(change.mediaModels
        ? { mediaModels: { ...prior.mediaModels, ...change.mediaModels } }
        : {}),
    }))
  }
  const target = stopTarget(
    queueChannel,
    session,
    turn,
    activeDispatch?.preparation
  )
  const sameChannel = attempt && attempt.channel === queueChannel
  const waiting = sameChannel && attempt.result === "waiting"
  const handled =
    sameChannel &&
    attempt.id === target?.id &&
    (attempt.result === "stopped" || attempt.result === "expired")
  const stopDisabled = !!waiting || !!handled || sending
  async function stop() {
    if (!target || !queueChannel || stopDisabled || stopLock.current) return
    stopLock.current = true
    const selected = { channel: queueChannel, id: target.id }
    setAttempt({ ...selected, result: "waiting" })
    try {
      const result = await stopTurn(queueChannel, session, target)
      setAttempt({ ...selected, result })
    } catch {
      setAttempt({ ...selected, result: "unknown" })
    } finally {
      stopLock.current = false
    }
  }
  const feedback =
    attempt &&
    (attempt.result === "waiting" && !sameChannel
      ? stopFeedback.unknown
      : stopFeedback[attempt.result])
  const compositionEnd = useRef(-Infinity)
  useLayoutEffect(() => {
    const el = input.current
    if (el) {
      el.style.height = "auto"
      if (!expanded) el.style.height = el.scrollHeight + "px"
    }
  }, [draft, expanded, input, quotes.length])
  useEffect(() => {
    if (!mobile) input.current?.focus({ preventScroll: true })
  }, [session, project, mobile, focusRequest, input])
  const selected = projects.find((p) => p.id === project)
  const hasPlan = !!plan?.length
  const running = turn?.status === "running" || !!activeDispatch
  const planActivity = activeDispatch
    ? activeDispatch.preparing
      ? "正在准备会话…"
      : "正在发送…"
    : turn?.status === "error"
      ? "执行出错"
      : turn?.status === "interrupted"
        ? "本轮已中断"
        : undefined
  const showStopLink = !!target && hasInput
  const noticeLine = notice && (
    <p role="status" className="dw-feedback">
      {notice}
    </p>
  )
  const permission = (
    <PermissionControl
      mode={choice?.mode}
      disabled={optionsDisabled || configuring || modelBusy}
      home={!session}
      onChange={(mode) => onOption({ mode })}
    />
  )
  const footer = (
    <div className={session ? "dc-composer-footer" : "dc-composer-footer dc-environment"}>
      {!session && (
        <WorkspaceControl
          project={project}
          projects={projects}
          disabled={sending}
          onProject={onProject}
        />
      )}
      <p
        id={hint}
        className="dw-footnote"
        data-browsing={!!browsing || undefined}
        data-warning={
          (!session && !!project && (!selected || selected.missing)) ||
          undefined
        }
      >
        {!session && project && (!selected || selected.missing)
          ? "项目目录不可用，请选择其他工作区。"
          : browsing
            ? "历史 " +
              (browsing.index + 1) +
              "/" +
              browsing.entries.length +
              " · ↑ 更早 · ↓ " +
              (browsing.index ? "更新" : "返回空草稿")
            : expanded
              ? "Esc 收起输入框"
              : mobile
                ? "换行后，点箭头发送。"
                : recallEnabled && !draft
                  ? "↑ 浏览输入历史 · Enter 发送"
                  : turn?.status === "running" && hasInput
                    ? target
                      ? "Enter 加入待发送 · Esc 停止"
                      : "Enter 加入待发送"
                    : "Enter 发送 · Shift + Enter 换行"}
      </p>
      {!session && permission}
    </div>
  )
  return (
    <>
      {(hasPlan || showStopLink) && (
        <div
          className={hasPlan ? "dc-plan-row" : "dc-composer-activity"}
          inert={expanded}
        >
          {hasPlan ? (
            <DeviceTaskPlan
              key={running ? "running" : "rest"}
              plan={plan}
              running={running}
              activity={planActivity}
            />
          ) : (
            <span>
              {target?.field === "preparationId" ? "正在准备" : "运行中"}
            </span>
          )}
          {showStopLink && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="dc-stop-link"
              disabled={stopDisabled}
              aria-label="停止当前轮"
              title={expanded ? "停止当前轮" : "停止当前轮 · Esc"}
              onClick={() => void stop()}
            >
              <Square size={12} />
              停止
            </Button>
          )}
        </div>
      )}
      {expanded && (
        <div
          className="dc-scrim"
          aria-hidden="true"
          onClick={() => toggleExpanded(false)}
        />
      )}
      <form
        ref={form}
        data-expanded={expanded || undefined}
        aria-label={expanded ? "展开的任务输入框" : "任务输入框"}
        onKeyDown={(e) => {
          if (
            !expanded ||
            e.defaultPrevented ||
            !form.current?.contains(e.target as Node) ||
            composing.current ||
            e.nativeEvent.isComposing ||
            e.keyCode === 229
          )
            return
          if (e.key === "Escape") {
            if (
              form.current.querySelector(
                '[aria-haspopup="menu"][aria-expanded="true"]'
              )
            )
              return
            e.preventDefault()
            toggleExpanded(false)
          }
          if (e.key === "Tab") {
            const els = Array.from(
              form.current.querySelectorAll<HTMLElement>(
                'button:not(:disabled),textarea:not(:disabled),summary,[tabindex="0"]'
              )
            ).filter((el) => el.getClientRects().length > 0)
            const edge = e.shiftKey ? els[0] : els.at(-1)
            if (edge === document.activeElement) {
              e.preventDefault()
              ;(e.shiftKey ? els.at(-1) : els[0])?.focus()
            }
          }
        }}
        className="dw-composer"
        onDragEnter={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return
          e.preventDefault()
          dragDepth.current++
          setDragging(true)
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault()
            e.dataTransfer.dropEffect =
              attachmentIssue || sending || pending !== undefined
                ? "none"
                : "copy"
          }
        }}
        onDragLeave={(e) => {
          if (!dragDepth.current) return
          e.preventDefault()
          if (--dragDepth.current === 0) setDragging(false)
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return
          e.preventDefault()
          dragDepth.current = 0
          setDragging(false)
          onFiles(Array.from(e.dataTransfer.files))
        }}
        onSubmit={(e) => {
          e.preventDefault()
          if (!disabled && !modelBusy && !composing.current) onSend(selection)
        }}
      >
        {session && noticeLine}
        <div className="dw-frame">
          <input
            type="file"
            multiple
            hidden
            ref={picker}
            aria-label="选择附件"
            onChange={(e) => {
              onFiles(Array.from(e.currentTarget.files ?? []))
              e.currentTarget.value = ""
            }}
          />
          {queueChannel && (
            <DeviceQueue
              key={session}
              ref={queue}
              channel={queueChannel}
              session={session}
              blocked={sending || pending !== undefined}
              onDispatch={setDispatch}
            />
          )}
          <div className="dc-editor">
            {dragging && (
              <div className="dc-file-drop" aria-hidden="true">
                {attachmentIssue || "松开以添加附件"}
              </div>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="dc-expand"
              aria-label={expanded ? "收起输入框" : "展开输入框"}
              title={expanded ? "收起输入框" : "展开输入框"}
              aria-expanded={expanded}
              onClick={() => toggleExpanded(!expanded)}
            >
              <HugeiconsIcon
                icon={expanded ? Minimize01Icon : Maximize01Icon}
                size={14}
                strokeWidth={1.6}
                className="size-3.5"
                aria-hidden="true"
              />
            </Button>
            {(quotes.length > 0 || files.length > 0) && (
              <div className="dq-quotes" aria-label="已添加的附件与引用">
                {files.map((f) => (
                  <ComposerFile
                    key={f.id}
                    entry={f}
                    disabled={sending}
                    onRemove={() => onRemoveFile(f.id)}
                  />
                ))}
                {files.some((f) => !f.file) && (
                  <p className="dq-quote-warning" role="status">
                    刷新后需重新选择原文件，或移除附件后发送。
                  </p>
                )}
                {quotes.map((q) => (
                  <ComposerQuote
                    key={q.messageId}
                    quote={q}
                    disabled={sending}
                    onRemove={() => onRemoveQuote(q.messageId)}
                    onViewSource={() => {
                      setExpanded(false)
                      onViewSource(q)
                    }}
                  />
                ))}
                {quotes.length > quoteLimit && (
                  <p className="dq-quote-warning" role="status">
                    当前连接不支持发送这些引用。引用和草稿已保留。
                  </p>
                )}
              </div>
            )}
            <textarea
              ref={input}
              rows={2}
              aria-label="任务内容"
              aria-describedby={hint}
              placeholder={session ? "继续这条会话…" : "描述你想完成的任务…"}
              value={draft}
              readOnly={sending && (!session || !!files.length)}
              onPaste={(e) => {
                const pasted = Array.from(e.clipboardData.files)
                if (pasted.length) {
                  e.preventDefault()
                  onFiles(pasted)
                }
              }}
              enterKeyHint={mobile ? "enter" : undefined}
              onCompositionStart={() => {
                composing.current = true
              }}
              onCompositionEnd={() => {
                composing.current = false
                compositionEnd.current = performance.now()
              }}
              onPointerDown={() => setBrowsing(null)}
              onBlur={() => setBrowsing(null)}
              onChange={(e) => {
                setBrowsing(null)
                onDraft(e.target.value)
              }}
              onKeyDown={(e) => {
                if (
                  e.defaultPrevented ||
                  composing.current ||
                  e.nativeEvent.isComposing ||
                  e.keyCode === 229 ||
                  performance.now() - compositionEnd.current <= 50
                )
                  return
                const modified =
                  e.altKey || e.ctrlKey || e.metaKey || e.shiftKey
                const field = e.currentTarget
                if (
                  browsing &&
                  (modified ||
                    field.selectionStart !== draft.length ||
                    field.selectionEnd !== draft.length ||
                    [
                      "ArrowLeft",
                      "ArrowRight",
                      "Home",
                      "End",
                      "PageUp",
                      "PageDown",
                    ].includes(e.key))
                ) {
                  setBrowsing(null)
                } else if (
                  recallEnabled &&
                  queueChannel &&
                  inputHistory &&
                  !modified &&
                  (e.key === "ArrowUp" || e.key === "ArrowDown") &&
                  (browsing || (!draft && e.key === "ArrowUp"))
                ) {
                  if (e.repeat && !browsing) return
                  e.preventDefault()
                  if (e.repeat) return
                  // 进入时固定快照，实时回复或翻页不会挪动正在浏览的条目。
                  const entries = browsing?.entries ?? inputHistory
                  const i = browsing?.index ?? -1
                  const index =
                    e.key === "ArrowUp"
                      ? Math.min(i + 1, entries.length - 1)
                      : i - 1
                  setBrowsing(
                    index < 0 ? null : { entries, index, channel: queueChannel }
                  )
                  onDraft(index < 0 ? "" : entries[index])
                  return
                }
                if (e.key === "Escape" && expanded) {
                  e.preventDefault()
                  if (!e.repeat) toggleExpanded(false)
                  return
                }
                if (e.key === "Escape" && target) {
                  e.preventDefault()
                  if (!e.repeat) void stop()
                  return
                }
                if (!mobile && e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault()
                  if (modelBusy) return
                  if (!disabled && !e.repeat) onSend(selection)
                  else if (
                    !e.repeat &&
                    !hasInput &&
                    turn?.status === "running" &&
                    !waiting &&
                    !sending &&
                    pending === undefined
                  )
                    queue.current?.next()
                }
              }}
            />
          </div>
          <div className="dw-tools">
            <ComposerTools
              session={session}
              channel={controlsChannel}
              choice={choice}
              knownExperts={knownExperts}
              disabled={optionsDisabled || modelBusy}
              configuring={configuring}
              running={turn?.status === "running"}
              onExpert={(expertId) => onOption({ expertId })}
              showMention={!!session || (!!selected && !selected.missing)}
              fileHint={
                onAuthorizeFiles
                  ? "添加附件（需授权）"
                  : attachmentIssue
                    ? "添加附件（暂不可用）"
                    : undefined
              }
              pickFiles={
                sending || pending !== undefined
                  ? undefined
                  : (onAuthorizeFiles ??
                    (attachmentIssue
                      ? undefined
                      : () => picker.current?.click()))
              }
            />
            <div className="dc-actions">
              {session && permission}
              {controlsChannel && (
                <DeviceModelPicker
                  channel={controlsChannel}
                  catalog={catalog}
                  session={session}
                  snapshot={turn?.modelState}
                  draft={selection}
                  onDraft={changeModelDraft}
                  blocked={
                    running
                      ? "running"
                      : sending ||
                          configuring ||
                          pending !== undefined ||
                          target
                        ? "readonly"
                        : false
                  }
                  onBusy={setModelBusy}
                  onConfirmed={onModelConfirmed}
                />
              )}
              {target && !hasInput && (
                <Button
                  key={target.field + target.id}
                  type="button"
                  size="icon"
                  variant="default"
                  className="dw-turn-action rounded-full"
                  disabled={stopDisabled}
                  aria-label="停止当前轮"
                  title="停止当前轮（Esc）"
                  onClick={() => void stop()}
                >
                  {waiting ? (
                    <LoaderCircle className="animate-spin motion-reduce:animate-none" />
                  ) : (
                    <Square size={14} fill="currentColor" />
                  )}
                </Button>
              )}
              {(!target || hasInput) && (
                <Button
                  type="submit"
                  size="icon"
                  className="dw-turn-action rounded-full"
                  disabled={disabled || modelBusy}
                  aria-label="发送"
                  title={sending ? "正在提交…" : "发送任务"}
                >
                  {sending ? (
                    <LoaderCircle className="animate-spin motion-reduce:animate-none" />
                  ) : (
                    <ArrowUp />
                  )}
                </Button>
              )}
            </div>
          </div>
          {!session && footer}
        </div>
        {session && footer}
        {!session && noticeLine}
        {feedback && (
          <p role="status" className="dw-feedback">
            {feedback}
          </p>
        )}
      </form>
    </>
  )
}
