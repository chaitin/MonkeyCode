import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
  type ReactNode,
} from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowUp02Icon, Cancel01Icon, Maximize01Icon, Minimize01Icon, StopIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import "./device-composer.css"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { PlanStep } from "@/lib/device-workspace"
import type { DeviceChannel } from "@/lib/device-connection"
import { DeviceQueue, type QueueActions, type QueueDispatch, type QueueEdit } from "./device-queue"
import type { ChatArrival } from "./device-queue-row"
import { DeviceTaskPlan } from "./device-task-plan"
import { ComposerQuote } from "./composer-quotes"
import { ComposerFile } from "./composer-file"
import type { ChatFileActions } from "./device-chat-files"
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
} from "./composer-controls"
import type { ComposerChoice } from "@/lib/device-composer-options"
import { pauseTurnGoal, stopTarget, stopTurn, type Turn } from "@/lib/device-turn"
import { activityLabels, composerActivity, type Awaiting, type SubmissionPhase } from "@/lib/device-composer-state"

type StopAttempt = {
  channel: DeviceChannel
  id: string
  goal: boolean
  result: "waiting" | "unknown" | Awaited<ReturnType<typeof stopTurn>>
}
const stopFeedback = {
  waiting: "正在请求设备停止所选轮次…",
  stopped: "",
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

export type ComposerTranscript = {
  inputHistory?: readonly string[]
  replyActive?: boolean
  hasInputStage?: boolean
  submittingInChat?: boolean
  toolProgress?: string
  awaiting?: Awaiting
}

export function DeviceComposer({
  focusRequest,
  session,
  inputHistory,
  replyActive,
  hasInputStage,
  submittingInChat,
  toolProgress,
  awaiting,
  project,
  projectUnavailable,
  workspaceControl,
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
  onSend,
  disabled,
  sending,
  submission,
  uploadDetail,
  compacting,
  onCompact,
  expertSwitchPending,
  pending,
  notice,
  queueChannel,
  arrivals,
  dispatch,
  onDispatch,
  fileActions,
  turn,
  plan,
  background,
}: ComposerTranscript & {
  focusRequest: number
  session: string
  project: string
  projectUnavailable: boolean
  workspaceControl: ReactNode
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
  onSend: (selection?: Selection) => void
  disabled: boolean
  sending: boolean
  submission?: SubmissionPhase
  uploadDetail?: string
  compacting: boolean
  onCompact: () => void
  expertSwitchPending: boolean
  pending?: string
  notice: string
  queueChannel?: DeviceChannel
  arrivals: readonly ChatArrival[]
  dispatch?: QueueDispatch
  onDispatch: (value: QueueDispatch | undefined) => void
  fileActions?: ChatFileActions
  turn?: Turn
  plan?: PlanStep[]
  background?: ReactNode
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
  const queue = useRef<QueueActions>(null)
  const [edit, setEdit] = useState<QueueEdit>()
  const inputText = edit?.text ?? draft
  const hasEditorHeader = !!edit || !!quotes.length || !!files.length
  const queueState =
    dispatch?.channel === queueChannel && dispatch?.session === session
      ? dispatch
      : undefined
  const activeDispatch = queueState?.submitting ? queueState : undefined
  const [modelBusy, setModelBusy] = useState(false)
  const inputBlocked = !!awaiting || expertSwitchPending
  const canSend = !inputBlocked && !modelBusy && !configuring && !queueState?.editingBusy && (edit ? !!queueState?.canSaveEdit : !disabled)
  function submit() {
    if (!canSend || composing.current) return
    if (edit) queue.current?.save()
    else onSend(selection)
  }
  const running = turn?.status === "running" || !!activeDispatch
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
    !inputBlocked && !modelBusy && !edit && !queueState.editingBusy &&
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
  const goal = queueChannel?.canWrite && running ? turn?.goalPause : undefined
  const targetId = goal ? "goal:" + goal.id + ":" + goal.generation : target?.id
  const canStop = !!targetId && running
  const waiting = sameChannel && attempt.result === "waiting"
  if (sameChannel && !waiting && targetId && attempt.id !== targetId) setAttempt(undefined)
  const handled =
    sameChannel &&
    attempt.id === targetId &&
    (attempt.result === "stopped" || attempt.result === "expired")
  const stopDisabled = !!waiting || !!handled || expertSwitchPending
  async function stop() {
    if (!targetId || !canStop || !queueChannel || (!goal && !target) || stopDisabled || stopLock.current) return
    stopLock.current = true
    const selected = { channel: queueChannel, id: targetId, goal: !!goal }
    setAttempt({ ...selected, result: "waiting" })
    try {
      const result = goal ? await pauseTurnGoal(queueChannel, session, goal) : await stopTurn(queueChannel, session, target!)
      setAttempt({ ...selected, result })
    } catch {
      setAttempt({ ...selected, result: "unknown" })
    } finally {
      stopLock.current = false
    }
  }
  const feedback = attempt && (!targetId || attempt.id === targetId) && (
    attempt.goal ? attempt.result === "unknown" || (attempt.result === "waiting" && !sameChannel)
      ? "未确认目标暂停，请核对目标状态。" : ""
    : attempt.result === "waiting" && !sameChannel ? stopFeedback.unknown : stopFeedback[attempt.result]
  )
  const compositionEnd = useRef(-Infinity)
  useLayoutEffect(() => {
    const el = input.current
    if (el) {
      el.style.height = "auto"
      if (!expanded) el.style.height = el.scrollHeight + "px"
    }
  }, [inputText, expanded, input, hasEditorHeader])
  useEffect(() => {
    if (!mobile) input.current?.focus({ preventScroll: true })
  }, [session, project, mobile, focusRequest, input, edit?.id])
  const hasPlan = !!plan?.length
  const activity = composerActivity({ awaiting, dispatch: activeDispatch, submission, status: turn?.status, compacting, configuring: configuring || modelBusy })
  const activityLabel = activity && activityLabels[activity]
  const backgroundSlot = !running && background
  const suppressActivity = hasInputStage || (activity === "running" && replyActive) ||
    (submittingInChat && (activity === "uploading" || activity === "submitting" || activity === "preparing" || activity === "running"))
  const toolSummary = !!toolProgress && !suppressActivity
  const label = suppressActivity ? undefined : toolSummary && (!activity || activity === "running") ? toolProgress : activityLabel
  const staticDot = toolSummary ? !running || activity !== "running" : !!awaiting || activity === "error" || activity === "interrupted"
  const showStop = canStop && !hasInput && !edit
  const showStopLink = canStop && !goal && !showStop
  const stopLabel = goal ? "暂停目标" : "停止"
  const stopTitle = stopLabel + (expanded ? "" : " · Esc")
  const sendLabel = edit ? "保存" : !session ? "开始" : running ? "加入待发送" : "发送"
  const canSendNext = running && !edit && !inputBlocked && !sending && !modelBusy && !configuring && !waiting && pending === undefined && !hasInput && !quotes.length && queueState?.canSendNext
  const keyboardHint = inputBlocked ? (awaiting ? activityLabels[awaiting === "permission" ? "awaitingApproval" : "awaitingInput"] : "专家切换待确认")
    : edit ? (mobile ? "点勾号保存修改" : "Enter 保存修改 · Esc 取消")
    : mobile ? (showStop ? "点按钮" + stopLabel : "换行后，点箭头发送。")
    : recallEnabled && !draft ? "↑ 浏览输入历史 · Enter 发送"
    : canSendNext ? "Enter 插队发送下一条待发送消息"
    : running ? "Enter 加入待发送" + (canStop ? " · Esc " + stopLabel : "")
    : "Enter 发送 · Shift Enter 换行"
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
      {!session && workspaceControl}
      <p
        id={hint}
        className="dw-footnote"
        data-browsing={!!browsing || undefined}
        data-warning={
          (!session && projectUnavailable) ||
          undefined
        }
      >
        {!session && projectUnavailable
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
              : keyboardHint}
      </p>
      {!session && permission}
    </div>
  )
  return (
    <>
      {(backgroundSlot || hasPlan || label || showStopLink) && (
        <div className="dc-composer-status" inert={expanded}>
          <div className="dc-composer-status-content">
            {backgroundSlot || (hasPlan ? (
              <DeviceTaskPlan
                key={running ? "running" : "rest"}
                plan={plan}
                running={running}
                activity={activity === "running" || activity === "configuring" ? undefined : activityLabel}
              />
            ) : label && (
              <div className="dc-composer-activity" data-activity={activity} data-tool-summary={toolSummary || undefined} role="status" aria-live="polite" aria-atomic="true">
                {staticDot && <span className={toolSummary ? "dc-plan-dot" : "dc-composer-dot"} aria-hidden="true" />}
                <span className={!toolSummary && !staticDot && activity !== "running" ? "dc-activity-verb" : undefined} title={activity === "uploading" ? uploadDetail || label : label}>
                  {label}
                </span>
              </div>
            ))}
          </div>
          {showStopLink && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="dc-stop-link"
              disabled={stopDisabled}
              title={stopTitle}
              onClick={() => void stop()}
            >
              <HugeiconsIcon icon={StopIcon} size={12} aria-hidden="true" />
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
              edit || attachmentIssue || sending || pending !== undefined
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
          if (!edit) onFiles(Array.from(e.dataTransfer.files))
        }}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {session && noticeLine}
        {expertSwitchPending && <p role="status" className="dw-feedback">上次专家切换的结果尚未确认。确认状态前暂停发送。</p>}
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
              edit={edit}
              onEdit={setEdit}
              channel={queueChannel}
              arrivals={arrivals}
              session={session}
              blocked={sending || pending !== undefined || expertSwitchPending}
              running={running}
              fileActions={fileActions}
              onViewSource={(q) => { setExpanded(false); onViewSource(q) }}
              onDispatch={onDispatch}
            />
          )}
          <div className="dc-editor" data-with-header={hasEditorHeader || undefined}>
            {dragging && (
              <div className="dc-file-drop" aria-hidden="true">
                {edit ? "编辑待发送文字时不能添加附件" : attachmentIssue || "松开以添加附件"}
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
            {edit && <div className="dc-editing" role="status">
              <span>编辑待发送消息</span>
              <Button type="button" size="icon-xs" variant="ghost" aria-label="取消编辑" title="取消编辑"
                disabled={!queueChannel?.canWrite || sending || pending !== undefined || expertSwitchPending || queueState?.editLocked}
                onClick={() => queue.current?.cancel()}>
                <HugeiconsIcon icon={Cancel01Icon} size={13} aria-hidden="true" />
              </Button>
            </div>}
            {!edit && (quotes.length > 0 || files.length > 0) && (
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
              aria-label={edit ? "编辑待发送消息" : "任务内容"}
              aria-describedby={hint}
              placeholder={session ? "继续这条会话…" : "描述你想完成的任务…"}
              value={inputText}
              readOnly={queueState?.editingBusy || (sending && (!session || !!files.length))}
              onPaste={(e) => {
                const pasted = Array.from(e.clipboardData.files)
                if (pasted.length) {
                  e.preventDefault()
                  if (!edit) onFiles(pasted)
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
                if (edit) setEdit({ ...edit, text: e.target.value })
                else onDraft(e.target.value)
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
                if (e.key === "Escape" && dragging) {
                  e.preventDefault()
                  if (!e.repeat) { dragDepth.current = 0; setDragging(false) }
                  return
                }
                if (e.key === "Escape" && expanded) {
                  e.preventDefault()
                  if (!e.repeat) toggleExpanded(false)
                  return
                }
                if (e.key === "Escape" && edit) {
                  e.preventDefault()
                  if (!e.repeat) queue.current?.cancel()
                  return
                }
                if (e.key === "Escape" && canStop && !stopDisabled) {
                  e.preventDefault()
                  if (!e.repeat) void stop()
                  return
                }
                if (!mobile && e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault()
                  if (e.repeat) return
                  if (canSendNext) queue.current?.next()
                  else submit()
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
              running={running || !!awaiting}
              onExpert={(expertId) => onOption({ expertId })}
              showMention={!!session || (!!project && !projectUnavailable)}
              fileHint={
                onAuthorizeFiles
                  ? "添加附件（需授权）"
                  : attachmentIssue
                    ? "添加附件（暂不可用）"
                    : undefined
              }
              pickFiles={
                edit || sending || pending !== undefined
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
                        : inputBlocked ? "readonly" : false
                  }
                  onBusy={setModelBusy}
                  onCompact={onCompact}
                  onConfirmed={onModelConfirmed}
                />
              )}
              {showStop && (
                <Button
                  key={targetId}
                  type="button"
                  size="icon-sm"
                  variant="default"
                  className="dw-turn-action rounded-full"
                  disabled={stopDisabled}
                  aria-label={stopLabel}
                  aria-busy={!!waiting}
                  title={stopTitle}
                  onClick={() => void stop()}
                >
                  <span className="dc-stop-icon" aria-hidden="true" />
                </Button>
              )}
              {!showStop && (
                <Button
                  type="submit"
                  size="icon-sm"
                  className="dw-turn-action rounded-full"
                  disabled={!canSend}
                  aria-label={sendLabel}
                  title={mobile ? sendLabel : sendLabel + " · Enter"}
                >
                  {session && (submission || compacting || configuring || modelBusy || queueState?.editingBusy) ? (
                    <Spinner />
                  ) : (
                    <HugeiconsIcon icon={edit ? Tick02Icon : ArrowUp02Icon} size={19} strokeWidth={2} aria-hidden="true" />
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
