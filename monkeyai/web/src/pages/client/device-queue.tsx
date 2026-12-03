import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowDown01Icon,
  ArrowUpRight01Icon,
  BubbleChatIcon,
  Cancel01Icon,
  DragDropVerticalIcon,
  Edit02Icon,
  Layout01Icon,
  PlayIcon,
} from "@hugeicons/core-free-icons"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import "./device-queue.css"
import type { DeviceChannel } from "@/lib/device-connection"
import type { Preparation } from "@/lib/device-turn"
import { refreshedRead } from "@/lib/device-workspace"
import { readDeviceQueue, nextQueueMessage, queueForChat, hasQueueReceipt, type ChatArrival } from "./device-queue-row"
import { ChatFileCard, type ChatFileActions } from "./device-chat-files"
import { ComposerQuote } from "./composer-quotes"
import type { MessageQuote } from "@/lib/device-message-quotes"

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object"
type Queue = ReturnType<typeof readDeviceQueue>
export type QueueDispatch = {
  channel: DeviceChannel
  session: string
  submitting: boolean
  submittingId?: string
  hasMessages: boolean
  needsReview: boolean
  waiting: string[]
  drained: string[]
  preparing: boolean
  inputStage?: Queue["inputStage"]
  canSendNext: boolean
  canSaveEdit: boolean
  editingBusy: boolean
  editLocked: boolean
  previews: Queue["previews"]
  preparation?: Preparation
}
export type QueueEdit = { id: string; editId: string; text: string }
export type QueueActions = { next(): void; save(): void; cancel(): void }
const reason = (e: unknown) =>
  e instanceof Error ? e.message : "设备未确认队列操作。"
const method = "_monkeyai/session/queue"

export function DeviceQueue({
  channel,
  session,
  blocked,
  running,
  arrivals,
  fileActions,
  onViewSource,
  onDispatch,
  edit,
  onEdit,
  ref,
}: {
  channel: DeviceChannel
  session: string
  blocked: boolean
  running: boolean
  arrivals: readonly ChatArrival[]
  fileActions?: ChatFileActions
  onViewSource: (quote: MessageQuote) => void
  onDispatch: (value: QueueDispatch | undefined) => void
  edit?: QueueEdit
  onEdit: (edit?: QueueEdit) => void
  ref: Ref<QueueActions>
}) {
  const [snapshot, setSnapshot] = useState<{ channel: DeviceChannel; session: string; value: Queue; checked: string[] }>()
  const scoped = snapshot?.channel === channel && snapshot.session === session ? snapshot : undefined
  const view = useMemo(() => scoped && queueForChat(scoped.value, arrivals, scoped.checked), [scoped, arrivals])
  const queue = view?.queue
  const acknowledged = useRef<string[]>([])
  useLayoutEffect(() => {
    acknowledged.current = arrivals.filter(a => a.receiptSeq !== undefined).map(a => a.id)
  }, [arrivals])
  const [collapsed, setCollapsed] = useState(false)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const lease = useRef<QueueEdit | undefined>(undefined)
  const handled = useRef(new Set<string>())
  const generation = useRef(0),
    lock = useRef(false),
    version = useRef(0)
  const reload = useRef<() => void>(() => {})
  useEffect(() => {
    generation.current++
    let latestSeq = -1
    function accept(raw: unknown, checked?: string[]) {
      const seq = object(raw) && typeof raw.eventSeq === "number" ? raw.eventSeq : undefined
      if (seq !== undefined && seq < latestSeq) return
      const value = readDeviceQueue(raw, session)
      if (seq !== undefined) latestSeq = seq
      for (const id of handled.current) {
        if (!value.messages.some(m => m.id === id)) handled.current.delete(id)
      }
      setSnapshot(prior => ({ channel, session, value, checked: checked ?? (prior?.channel === channel && prior.session === session ? prior.checked : []) }))
      setRefreshing(false)
      setBusy(false)
    }
    const reader = refreshedRead(
      async () => {
        const rev = version.current
        return {
          rev,
          checked: acknowledged.current,
          value: await channel.queue(session),
        }
      },
      ({ rev, value, checked }) => {
        if (rev === version.current && !lock.current) accept(value, checked)
      },
      (e) => {
        setSnapshot(undefined)
        setRefreshing(false)
        setBusy(false)
        setError(reason(e))
      }
    )
    reload.current = reader.schedule
    const off = channel.listen((m, id, params) => {
      if (m !== "_monkeyai/session/state" || id !== session) return
      if (params.queue && Number.isSafeInteger(params.eventSeq) && !lock.current) {
        try { accept(params); return } catch { /* 不完整的队列通知按修订重新读取。 */ }
      }
      reader.schedule()
    })
    void reader.run()
    return () => {
      generation.current++
      lock.current = false
      off()
      reader.stop()
      onDispatch(undefined)
      if (lease.current) {
        const { id, editId } = lease.current
        lease.current = undefined
        onEdit(undefined)
        void channel
          .request(method, {
            sessionId: session,
            action: "endEdit",
            id,
            editId,
          })
          .catch(() => {})
      }
    }
  }, [channel, session, onDispatch, onEdit])
  // 仅当手里的快照落后于这次直发回执时补读；不靠定时隐藏队列。
  const toCheck = scoped && arrivals.filter(a => a.receiptSeq !== undefined && !hasQueueReceipt(scoped.value, a, scoped.checked)).map(a => a.id).join(",")
  useEffect(() => {
    if (toCheck) reload.current()
  }, [toCheck])
  const disabled = blocked || busy || refreshing || !channel.canWrite
  const canSendNext = !disabled && !edit && !!nextQueueMessage(queue, handled.current)
  const canSaveEdit = !disabled && !!edit?.text.trim() && !!queue?.messages.some(m => m.id === edit.id && m.editing && !m.restricted)
  const editingBusy = busy && !!lease.current
  useLayoutEffect(() => {
    onDispatch(queue && view ? {
      waiting: view.waiting, drained: view.drained,
      channel, session, submitting: queue.submitting, submittingId: queue.submittingId, preparing: queue.preparing,
      inputStage: queue.inputStage, previews: queue.previews, canSendNext, canSaveEdit, editingBusy, editLocked: disabled,
      hasMessages: !!(queue.messages.length || queue.previews.length), needsReview: queue.needsReview,
      preparation: queue.preparation ? { channel, session, ...queue.preparation } : undefined,
    } : undefined)
  }, [queue, view, channel, session, canSendNext, canSaveEdit, editingBusy, disabled, onDispatch])
  async function act(
    action: string,
    fields: Record<string, unknown> = {},
    start?: QueueEdit
  ) {
    if (disabled || lock.current) return
    lock.current = true
    const gen = generation.current
    version.current++
    setBusy(true)
    setError("")
    if (start) lease.current = start
    try {
      const reply = await channel.request(method, {
        sessionId: session,
        action,
        ...fields,
        ...(action === "sendNow"
          ? { _meta: { operationId: crypto.randomUUID() } }
          : {}),
      })
      if (!object(reply) || reply.sessionId !== session)
        throw new Error("设备未确认当前会话的队列操作。")
      if (gen !== generation.current) return
      if (action === "sendNow" && typeof fields.id === "string")
        handled.current.add(fields.id)
      if (start) onEdit(start)
      if (action === "endEdit" || action === "update") {
        lease.current = undefined
        onEdit(undefined)
      }
    } catch (e) {
      if (gen === generation.current) {
        setError(reason(e) + " 请核对最新队列。")
        // 开始编辑的回执可能丢失，保留原令牌供用户释放，不重放写入。
        if (start) onEdit(start)
      }
    } finally {
      if (gen === generation.current) {
        version.current++
        lock.current = false
        setBusy(false)
        setRefreshing(true)
        reload.current()
      }
    }
  }
  useImperativeHandle(ref, () => ({
    next() {
      if (edit || disabled || lock.current) return
      const first = nextQueueMessage(queue, handled.current)
      if (first) void act("sendNow", { id: first.id })
    },
    save() {
      if (canSaveEdit && edit) void act("update", { id: edit.id, editId: edit.editId, text: edit.text })
    },
    cancel() {
      if (edit) void act("endEdit", { id: edit.id, editId: edit.editId })
    },
  }))
  if (!error && !queue?.messages.length && !queue?.needsReview)
    return null
  const needsReview = queue?.needsReview
  return (
    <section aria-label="待发送" className="dq-messages">
      {!!queue?.messages.length && (
        <div className="dq-header">
          <button
            type="button"
            className="dq-title"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((v) => !v)}
          >
            待发送<span className="dq-count">{queue.messages.length}</span>
            <HugeiconsIcon
              icon={ArrowDown01Icon}
              size={11}
              className={collapsed ? "-rotate-90" : undefined}
              aria-hidden="true"
            />
          </button>
          {queue?.paused && (
            <>
              <span className="dq-state" role="status">
                已暂停
              </span>
              <Button
                size="xs"
                variant="ghost"
                type="button"
                className="dq-resume"
                disabled={disabled || !!edit || needsReview}
                onClick={() => void act("resume")}
              >
                <HugeiconsIcon
                  icon={PlayIcon}
                  size={12}
                  className="size-3"
                  aria-hidden="true"
                />
                恢复
              </Button>
            </>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="dq-warning">
          {error}{" "}
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            type="button"
            onClick={() => {
              setError("")
              reload.current()
            }}
          >
            刷新队列
          </Button>
        </div>
      )}
      {needsReview && (
        <p role="status" className="dq-warning">
          上次提交未能确认结果，请先查看聊天记录，再删除或重发该条消息。
        </p>
      )}
      {!collapsed && !!queue?.messages.length && (
        <ol className="dq-list">
          {queue?.messages.map((m, i) => (
            <QueueRow
              key={m.id}
              queue={queue}
              i={i}
              running={running}
              fileActions={fileActions}
              session={session}
              onViewSource={onViewSource}
              disabled={disabled || !!edit}
              act={act}
            />
          ))}
        </ol>
      )}
    </section>
  )
}

export function QueueMessageParts({
  parts,
  session,
  fileActions,
  onViewSource,
}: {
  parts: Queue["messages"][number]["parts"]
  session: string
  fileActions?: ChatFileActions
  onViewSource: (quote: MessageQuote) => void
}) {
  if (!parts.length) return null
  return (
        <div className="dq-files" role="group" aria-label="附件与引用">
          {parts.map((p, index) => {
            if (p.kind === "file")
              return (
                <ChatFileCard
                  key={"file:" + p.file.id + index}
                  file={p.file}
                  actions={fileActions}
                  userAttachment
                />
              )
            if (p.kind === "quote" && p.source) {
              const source = p.source
              return (
                <ComposerQuote
                  key={"quote:" + source.messageId + index}
                  quote={source}
                  excerpt={p.excerpt}
                  onViewSource={
                    source.sessionId === session
                      ? () => onViewSource(source)
                      : undefined
                  }
                />
              )
            }
            return (
              <span key={p.kind + index} className="dq-quote" title={p.title}>
                <span className="dq-quote-icon">
                  <HugeiconsIcon
                    icon={p.kind === "canvas" ? Layout01Icon : BubbleChatIcon}
                    size={16}
                    aria-hidden="true"
                  />
                </span>
                <span className="dq-quote-title">{p.title}</span>
              </span>
            )
          })}
        </div>
  )
}

function QueueRow({
  queue,
  i,
  running,
  fileActions,
  session,
  onViewSource,
  disabled,
  act,
}: {
  queue: Queue
  i: number
  running: boolean
  fileActions?: ChatFileActions
  session: string
  onViewSource: (quote: MessageQuote) => void
  disabled: boolean
  act: (
    action: string,
    fields: Record<string, unknown>,
    start?: QueueEdit
  ) => Promise<void>
}) {
  const m = queue.messages[i]
  const actions = m.actions
  const movable = !disabled && actions === "ready"
  const move = (down: boolean) => {
    if (!movable || (down ? i === queue.messages.length - 1 : i === 0)) return
    void act("move", {
      id: m.id,
      beforeId: down
        ? (queue.messages[i + 2]?.id ?? null)
        : queue.messages[i - 1].id,
    })
  }
  const state = m.submitting
    ? "正在提交…"
    : actions === "recover"
      ? "发送结果待确认"
      : m.restricted && !m.editing
        ? "请在客户端操作"
        : m.steering
          ? "已交付，等待接收"
          : ""
  const sendLabel =
    actions === "recover" ? "核对后重发" : running ? "插入本轮" : "立即发送"
  return (
    <li
      className="dq-item"
      tabIndex={0}
      onDragOver={(e) => {
        if (
          !disabled &&
          e.dataTransfer.types.includes("application/x-dw-queue")
        )
          e.preventDefault()
      }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData("application/x-dw-queue")
        const source = queue.messages.find((item) => item.id === id)
        if (disabled || !source || source.actions !== "ready" || id === m.id)
          return
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        const beforeId =
          e.clientY < rect.top + rect.height / 2
            ? m.id
            : (queue.messages[i + 1]?.id ?? null)
        if (beforeId !== id) void act("move", { id, beforeId })
      }}
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          className="dq-grip"
          aria-label="调整顺序"
          title="拖动排序，或聚焦后按 Alt + ↑ / ↓"
          disabled={!movable || queue.messages.length < 2}
          draggable={movable && queue.messages.length > 1}
          onDragStart={(e) => {
            e.dataTransfer.setData("application/x-dw-queue", m.id)
            e.dataTransfer.effectAllowed = "move"
          }}
          onKeyDown={(e) => {
            if (e.altKey && ["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault()
              move(e.key === "ArrowDown")
            }
          }}
        >
          {m.submitting ? (
            <Spinner small />
          ) : (
            <HugeiconsIcon
              icon={DragDropVerticalIcon}
              size={13}
              aria-hidden="true"
            />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem disabled={!i} onClick={() => move(false)}>
            上移
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={i === queue.messages.length - 1}
            onClick={() => move(true)}
          >
            下移
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="dq-content">
        {m.text && <p className="dq-text" title={m.text}>{m.text}</p>}
        <QueueMessageParts
          parts={m.parts}
          session={session}
          fileActions={fileActions}
          onViewSource={onViewSource}
        />
        {state && (
          <span className="dq-state" role="status">
            {state}
          </span>
        )}
      </div>
      {m.editing && (
        <span className="dq-state" role="status">
          编辑中
        </span>
      )}
      {actions !== "hidden" && (
        <div className="dq-actions">
          {!m.restricted && (
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              className="dq-secondary-action"
              title="编辑"
              aria-label="编辑"
              disabled={!movable}
              onClick={() => {
                const editId = crypto.randomUUID()
                void act(
                  "beginEdit",
                  { id: m.id, editId },
                  { id: m.id, editId, text: m.text }
                )
              }}
            >
              <HugeiconsIcon
                icon={Edit02Icon}
                size={13}
                className="size-[13px]"
                aria-hidden="true"
              />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            className="dq-secondary-action"
            title="删除"
            aria-label="删除"
            disabled={disabled || actions === "locked"}
            onClick={() => void act("remove", { id: m.id })}
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              size={13}
              className="size-[13px]"
              aria-hidden="true"
            />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            className="dq-send-now"
            title={
              running && actions !== "recover"
                ? "插入本轮：当前步骤完成后读取，不打断正在执行的操作"
                : sendLabel
            }
            aria-label={sendLabel}
            disabled={disabled || actions === "locked" || queue.submitting}
            onClick={() => void act("sendNow", { id: m.id })}
          >
            <HugeiconsIcon
              icon={ArrowUpRight01Icon}
              size={14}
              className="size-3.5"
              aria-hidden="true"
            />
          </Button>
        </div>
      )}
    </li>
  )
}
