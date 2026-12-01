import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react"
import { Button } from "@/components/ui/button"
import {
  ArrowUpRight,
  ChevronDown,
  GripVertical,
  Pencil,
  Play,
  X,
} from "lucide-react"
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

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object"
function snapshot(result: unknown, session: string) {
  if (!object(result) || result.sessionId !== session || !object(result.queue))
    throw new Error("设备未返回当前会话的队列。")
  const q = result.queue
  if (!Array.isArray(q.messages) || typeof q.paused !== "boolean")
    throw new Error("设备返回的队列格式无效。")
  const messages = q.messages.map((m: unknown) => {
    if (!object(m) || typeof m.id !== "string" || typeof m.text !== "string")
      throw new Error("待发消息格式无效。")
    const restricted =
      [m.attachments, m.quotes, m.canvasNodes].some(
        (v) => v != null && (!Array.isArray(v) || v.length > 0)
      ) || !!m.quote
    return {
      id: m.id,
      text: m.text,
      restricted,
      editing: Array.isArray(q.editingIds) && q.editingIds.includes(m.id),
      submitting: q.submittingId === m.id,
      uncertain:
        q.dispatchingId === m.id ||
        (object(m.steer) && m.steer.state === "unconfirmed"),
      steering: !!m.steer,
    }
  })
  const preparation =
    typeof q.preparationId === "string" &&
    q.submittingId &&
    typeof result.eventSeq === "number"
      ? { id: q.preparationId, seq: result.eventSeq }
      : undefined
  return {
    paused: q.paused,
    submitting: !!q.submittingId,
    preparing: q.preparing === true,
    messages,
    preparation,
  }
}
type Queue = ReturnType<typeof snapshot>
export type QueueDispatch = {
  channel: DeviceChannel
  session: string
  submitting: boolean
  hasMessages: boolean
  preparing: boolean
  preparation?: Preparation
}
type Edit = { id: string; editId: string; text: string }
const reason = (e: unknown) =>
  e instanceof Error ? e.message : "设备未确认队列操作。"
const method = "_monkeyai/session/queue"

export function DeviceQueue({
  channel,
  session,
  blocked,
  onDispatch,
  ref,
}: {
  channel: DeviceChannel
  session: string
  blocked: boolean
  onDispatch: (value: QueueDispatch | undefined) => void
  ref: Ref<{ next(): void }>
}) {
  const [queue, setQueue] = useState<Queue>()
  const [collapsed, setCollapsed] = useState(false)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<Edit>()
  const lease = useRef<Edit | undefined>(undefined)
  const live = useRef(false),
    lock = useRef(false),
    version = useRef(0)
  const reload = useRef<() => void>(() => {})
  useEffect(() => {
    live.current = true
    const reader = refreshedRead(
      async () => {
        const rev = version.current
        return { rev, value: snapshot(await channel.queue(session), session) }
      },
      ({ rev, value }) => {
        if (rev === version.current && !lock.current) {
          setQueue(value)
          onDispatch({
            channel,
            session,
            submitting: value.submitting,
            hasMessages: value.messages.length > 0,
            preparing: value.preparing,
            preparation: value.preparation
              ? { channel, session, ...value.preparation }
              : undefined,
          })
        }
      },
      (e) => {
        setQueue(undefined)
        onDispatch(undefined)
        setError(reason(e))
      }
    )
    reload.current = reader.schedule
    const off = channel.listen((m, id) => {
      if (m === "_monkeyai/session/state" && id === session) reader.schedule()
    })
    void reader.run()
    return () => {
      live.current = false
      off()
      reader.stop()
      if (lease.current) {
        const { id, editId } = lease.current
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
  }, [channel, session, onDispatch])
  const disabled = blocked || busy || !channel.canWrite
  async function act(
    action: string,
    fields: Record<string, unknown> = {},
    start?: Edit
  ) {
    if (disabled || lock.current) return
    lock.current = true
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
      if (!live.current) return
      if (start) setEdit(start)
      if (action === "endEdit" || action === "update") {
        lease.current = undefined
        setEdit(undefined)
      }
    } catch (e) {
      if (live.current) {
        setError(reason(e) + " 请核对最新队列。")
        // 开始编辑的回执可能丢失，保留原令牌供用户释放，不重放写入。
        if (start) setEdit(start)
      }
    } finally {
      if (live.current) {
        version.current++
        lock.current = false
        setBusy(false)
        setQueue(undefined)
        reload.current()
      }
    }
  }
  const eligible = (m: Queue["messages"][number]) =>
    !m.restricted && !m.editing && !m.submitting && !m.steering && !m.uncertain
  useImperativeHandle(ref, () => ({
    next() {
      if (!queue || queue.paused || queue.submitting || edit) return
      const first = queue.messages.find(eligible)
      if (first) void act("sendNow", { id: first.id })
    },
  }))
  if (!error && !edit && !queue?.messages.length) return null
  return (
    <section aria-label="待发队列" className="dq-messages">
      <div className="dq-header">
        <button
          type="button"
          className="dq-title"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
        >
          待发送{" "}
          <span className="dq-count">{queue?.messages.length ?? "—"}</span>
          <ChevronDown size={11} />
        </button>
        {queue?.paused && (
          <>
            {" "}
            <span className="dq-state">已暂停</span>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              className="dq-resume"
              disabled={
                disabled || !!edit || queue.messages.some((m) => m.uncertain)
              }
              onClick={() => void act("resume")}
            >
              <Play size={12} />
              恢复
            </Button>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="dq-warning">
          {error}{" "}
          <button
            type="button"
            onClick={() => {
              setError("")
              reload.current()
            }}
          >
            刷新队列
          </button>
        </p>
      )}
      {edit && (
        <div className="dq-editor">
          <textarea
            aria-label="编辑待发正文"
            className="w-full rounded border p-1"
            value={edit.text}
            onChange={(e) => setEdit({ ...edit, text: e.target.value })}
          />
          <Button
            type="button"
            size="sm"
            disabled={
              disabled ||
              !edit.text.trim() ||
              !queue?.messages.some(
                (m) => m.id === edit.id && m.editing && !m.restricted
              )
            }
            onClick={() =>
              void act("update", {
                id: edit.id,
                editId: edit.editId,
                text: edit.text,
              })
            }
          >
            保存修改
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() =>
              void act("endEdit", { id: edit.id, editId: edit.editId })
            }
          >
            取消编辑
          </Button>
        </div>
      )}
      <ol className="dq-list" hidden={collapsed}>
        {queue?.messages.map((m, i) => (
          <QueueRow
            key={m.id}
            queue={queue}
            i={i}
            disabled={disabled || !!edit}
            act={act}
          />
        ))}
      </ol>
    </section>
  )
}

function QueueRow({
  queue,
  i,
  disabled,
  act,
}: {
  queue: Queue
  i: number
  disabled: boolean
  act: (
    action: string,
    fields: Record<string, unknown>,
    start?: Edit
  ) => Promise<void>
}) {
  const m = queue.messages[i]
  const locked =
    disabled ||
    m.restricted ||
    m.editing ||
    m.submitting ||
    (m.steering && !m.uncertain)
  const movable = !locked && !m.uncertain
  const move = (down: boolean) => {
    if (!movable || (down ? i === queue.messages.length - 1 : i === 0)) return
    void act("move", {
      id: m.id,
      beforeId: down
        ? (queue.messages[i + 2]?.id ?? null)
        : queue.messages[i - 1].id,
    })
  }
  const state = m.restricted
    ? "含附件或引用，请在客户端操作"
    : m.submitting
      ? "正在提交…"
      : m.editing
        ? "编辑中"
        : m.uncertain
          ? "发送结果待确认，请先核对记录"
          : m.steering
            ? "已交付，等待接收"
            : ""
  const sendLabel = m.uncertain ? "核对后重发" : "立即发送"
  return (
    <li
      className="dq-item"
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
        if (
          disabled ||
          !source ||
          source.restricted ||
          source.editing ||
          source.submitting ||
          source.uncertain ||
          source.steering ||
          id === m.id
        )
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
          title="拖动排序，或按 Alt + ↑ / ↓"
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
          <GripVertical size={13} />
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
        <p className="dq-text" title={m.text}>
          {m.text}
        </p>
        {state && <span className="dq-state">{state}</span>}
      </div>
      {!m.restricted && !m.editing && (
        <div className="dq-actions">
          <button
            type="button"
            className="dq-secondary-action"
            title="编辑"
            aria-label="编辑"
            disabled={locked || m.uncertain}
            onClick={() => {
              const editId = crypto.randomUUID()
              void act(
                "beginEdit",
                { id: m.id, editId },
                { id: m.id, editId, text: m.text }
              )
            }}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="dq-secondary-action"
            title="删除"
            aria-label="删除"
            disabled={locked}
            onClick={() => void act("remove", { id: m.id })}
          >
            <X size={13} />
          </button>
          <button
            type="button"
            className="dq-send-now"
            title={sendLabel}
            aria-label={sendLabel}
            disabled={locked || queue.submitting}
            onClick={() => void act("sendNow", { id: m.id })}
          >
            <ArrowUpRight size={14} />
          </button>
        </div>
      )}
    </li>
  )
}
