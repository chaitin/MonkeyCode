import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon, ArrowDown02Icon } from "@hugeicons/core-free-icons"
import { friendlyError } from "@/lib/device-chat-errors"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { DeviceReplyActivity } from "./device-reply-activity"
import type { ComposerTranscript } from "./device-composer"
import { DeviceQuestionCard } from "./device-question-card"
import { DevicePermissionCard } from "./device-permission-card"
import { ChatMessage } from "./device-chat-message"
import type { ChatFileActions } from "./device-chat-files"
import { QueueMessageParts, type QueueDispatch } from "./device-queue"
import { chatTimeline, type ChatArrival } from "./device-queue-row"
import { inputStageLabels } from "@/lib/device-composer-state"
import { followChatBottom, atChatBottom } from "./device-chat-scroll"
import type { DeviceChannel } from "@/lib/device-connection"
import type { MessageQuote } from "@/lib/device-message-quotes"
import {
  readHistory,
  readJoinedHistory,
  mergeLatest,
  pendingInteractionNotice,
  replyActivity,
  refreshedRead,
  type HistoryWindow,
  type SessionSnapshot,
} from "@/lib/device-workspace"

const noInteractions = () => () => {}
const noArrivals: readonly ChatArrival[] = []

export function DeviceConversation({
  fileActions,
  queueDispatch,
  arrivals = noArrivals,
  onSettled,
  uploadDetail,
  onViewSource,
  channel,
  session,
  cwd = "",
  onTrust,
  trustDisabled,
  onReady,
  onReuse,
  onQuote,
  transcript: timeline,
  renderComposer,
}: {
  channel?: DeviceChannel
  fileActions?: ChatFileActions
  queueDispatch?: QueueDispatch
  arrivals?: readonly ChatArrival[]
  onSettled?: (ch: DeviceChannel, session: string, ids: readonly string[]) => void
  uploadDetail?: string
  onViewSource: (quote: MessageQuote) => void
  session: string
  cwd?: string
  onTrust?: () => Promise<void>
  trustDisabled?: boolean
  onReady: (
    channel: DeviceChannel,
    session: string,
    snapshot: SessionSnapshot,
    updatedAt: string
  ) => void
  onQuote?: (quote: MessageQuote) => void
  transcript: RefObject<HTMLDivElement | null>
  renderComposer: (context: ComposerTranscript) => ReactNode
  onReuse?: (text: string) => void
}) {
  const [{ messages, older }, setHistory] = useState<HistoryWindow>({
    messages: [],
    older: null,
  })
  const [synced, setSynced] = useState<DeviceChannel>(),
    [status, setStatus] = useState("")
  const [sessionError, setSessionError] = useState("")
  const [progress, setProgress] = useState<{ channel: DeviceChannel; summary: string; sequence: number }>()
  const [error, setError] = useState(""),
    [olderError, setOlderError] = useState("")
  const [revision, retry] = useState(0),
    [away, setAway] = useState(false),
    [loadingOlder, setLoadingOlder] = useState(false)
  const history = useMemo(
    () =>
      messages.flatMap((m) => (m.recallText ? [m.recallText] : [])).reverse(),
    [messages]
  )
  const sentinel = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const refreshHistory = useRef<(() => void) | null>(null)
  const stick = useRef(true),
    tailIds = useRef<Set<string> | undefined>(undefined),
    generation = useRef(0),
    busy = useRef(false)
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null)
  const live = !!channel && synced === channel
  const queue = live && queueDispatch?.channel === channel && queueDispatch?.session === session ? queueDispatch : undefined
  // 老设备有时只在提交中的快照里给出历史编号。保留这个对应关系，队列清空后也不换 React key。
  const [links, setLinks] = useState<ReadonlyMap<string, string>>(() => new Map())
  const { rows, landed, links: nextLinks } = useMemo(
    () => chatTimeline(messages, queue?.previews ?? [], arrivals, queue?.waiting ?? [], links),
    [messages, queue?.previews, arrivals, queue?.waiting, links]
  )
  useLayoutEffect(() => {
    if (nextLinks !== links) setLinks(nextLinks)
  }, [nextLinks, links])
  const drained = queue?.drained
  useEffect(() => {
    if (!channel || !onSettled || !drained?.length) return
    const ids = drained.filter(id => landed.has(id))
    if (ids.length) onSettled(channel, session, ids)
  }, [channel, session, onSettled, drained, landed])
  const missing = drained?.filter(id => !landed.has(id)).join(",")
  const submittingIds = new Set(arrivals.filter(a => a.optimistic && a.receiptSeq === undefined).map(a => a.id))
  if (queue?.submittingId) submittingIds.add(queue.submittingId)
  const submittingInChat = rows.some(({ preview, queueId }) =>
    (preview && !preview.pendingSteer) || (!!queueId && submittingIds.has(queueId)))
  const inbox = channel?.interactions
  const interaction = useSyncExternalStore(inbox?.subscribe ?? noInteractions, () => channel?.canWrite ? inbox?.current(session) : undefined)
  const reportedInteraction = useSyncExternalStore(inbox?.subscribe ?? noInteractions, () => inbox?.reported(session))
  const question = interaction?.kind === "question" ? interaction : undefined
  const permission = interaction?.kind === "permission" ? interaction : undefined
  const pendingNotice = pendingInteractionNotice(reportedInteraction, interaction?.kind)
  const awaiting = interaction?.kind ?? reportedInteraction
  const pendingLabel = awaiting === "permission"
    ? (permission ? "有操作待确认 · 前往处理" : "有操作待确认 · 查看提示")
    : awaiting === "question"
      ? (question ? "有问题待回答 · 前往回答" : "有问题待回答 · 查看提示")
      : undefined
  useEffect(() => {
    if (!interaction?.error) interaction?.load?.()
  }, [interaction])
  const deliveryHosts = useMemo(() => {
    const hosts = new Map<string, string>()
    for (const m of messages) {
      if (m.turnId && m.role === "assistant" && m.parts.some(p => !["error", "history_notice", "compaction"].includes(p.type))) hosts.set(m.turnId, m.id)
    }
    return hosts
  }, [messages])
  // 直发条目还在提交时，不能把它当作模型已经开始回复。
  const activity = live && !error && !submittingInChat
    ? replyActivity(status, messages.at(-1)) : ""
  const inputStage = !activity && !error ? queue?.inputStage : undefined
  const remember = useCallback(() => {
    const el = timeline.current
    if (!el || stick.current) return
    const top = el.getBoundingClientRect().top
    const row = Array.from(
      el.querySelectorAll<HTMLElement>("[data-message-id]")
    ).find((r) => r.getBoundingClientRect().bottom > top)
    anchor.current = row ? { row, top: row.getBoundingClientRect().top } : null
  }, [timeline])
  useEffect(() => {
    if (!channel) return
    const current = ++generation.current
    const controller = new AbortController()
    let subscribed = false
    let execution: string | undefined
    const reader = refreshedRead(
      async () => {
        if (!subscribed && channel.canWrite) {
          await channel.interactions.watchSession(session, controller.signal)
          subscribed = true
        }
        return readJoinedHistory(
          channel,
          session,
          tailIds.current,
          controller.signal
        )
      },
      (page) => {
        remember()
        setHistory((previous) => mergeLatest(previous, page))
        tailIds.current = page.tailIds
        if (!busy.current) setLoadingOlder(false)
        setSynced(channel)
        setStatus(page.status)
        if (page.status !== "running" || (execution && execution !== page.turn.executionId)) setProgress(undefined)
        execution = page.turn.executionId
        setSessionError(page.sessionError)
        setError("")
        onReady(channel, session, page, page.updatedAt)
      },
      (e) => setError(e instanceof Error ? e.message : "未能读取会话。")
    )
    const off = channel.listen((method, id, params) => {
      if (id !== session) return
      if (method === "_monkeyai/session/tool_progress") {
        const { summary, sequence } = params
        if (typeof summary === "string" && summary.trim() && typeof sequence === "number" && Number.isSafeInteger(sequence)) {
          setProgress(prev => prev?.channel === channel && prev.sequence >= sequence ? prev : { channel, summary, sequence })
        }
        return
      }
      if (method === "_monkeyai/session/state" && params.finish === true) setProgress(undefined)
      if (
        id === session &&
        (method === "session/update" || method.startsWith("_monkeyai/session/"))
      )
        reader.schedule()
    })
    refreshHistory.current = reader.schedule
    void reader.run()
    const onVisible = () => {
      if (document.visibilityState === "visible") reader.schedule()
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      refreshHistory.current = null
      document.removeEventListener("visibilitychange", onVisible)
      generation.current = current + 1
      controller.abort()
      busy.current = false
      reader.stop()
      off()
    }
  }, [channel, session, revision, onReady, remember])
  useEffect(() => {
    if (missing) refreshHistory.current?.()
  }, [missing, channel, session])
  useLayoutEffect(() => {
    const el = timeline.current, saved = anchor.current
    anchor.current = null
    if (el && !stick.current && saved?.row.isConnected) {
      const delta = saved.row.getBoundingClientRect().top - saved.top
      if (Math.abs(delta) > 1) el.scrollTop += delta
    }
  }, [messages, timeline])
  useLayoutEffect(() => {
    const el = timeline.current, content = column.current
    if (!el || !content) return
    // 只有消息列或可视区域真的变高/变矮才跟随；队列修订、相同历史和回执不会抢滚动。
    const follow = () => followChatBottom(el, stick.current)
    const observer = new ResizeObserver(follow)
    observer.observe(content)
    observer.observe(el)
    follow()
    return () => observer.disconnect()
  }, [timeline])
  const earlier = useCallback(async () => {
    if (!live || !channel || !older || busy.current) return
    const current = generation.current
    busy.current = true
    setLoadingOlder(true)
    try {
      const page = await readHistory(channel, session, older)
      if (current !== generation.current) return
      stick.current = false
      remember()
      setHistory((prior) =>
        prior.older !== older
          ? prior
          : {
              messages: [
                ...new Map(
                  [...page.messages, ...prior.messages].map((m) => [m.id, m])
                ).values(),
              ],
              older: page.older === older ? null : page.older,
            }
      )
      setOlderError("")
    } catch (e) {
      if (current === generation.current)
        setOlderError(e instanceof Error ? e.message : "未能读取更早的消息。")
    } finally {
      if (current === generation.current) {
        busy.current = false
        setLoadingOlder(false)
      }
    }
  }, [live, channel, older, remember, session])
  useEffect(() => {
    const el = timeline.current,
      target = sentinel.current
    if (!el || !target || !live || olderError) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (
          entry.isIntersecting &&
          (!stick.current || el.scrollHeight <= el.clientHeight)
        )
          void earlier()
      },
      { root: el, rootMargin: "240px 0px 0px" }
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [earlier, live, olderError, away])
  const conversation = (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={timeline}
        role="region"
        aria-label="会话消息"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto"
        style={{
          overflowAnchor: "none",
          scrollbarColor: "var(--muted-foreground) transparent",
        }}
        onClickCapture={(e) => {
          if (
            e.target instanceof Element &&
            e.target.closest("summary,.dc-user-toggle,.dc-trace-trigger")
          ) {
            stick.current = false
            setAway(true)
          }
        }}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = atChatBottom(el)
          setAway(!stick.current)
        }}
      >
        <div className="dc-column" ref={column}>
          {older && (
            <div className="dc-pagination" ref={sentinel}>
              <Button
                size="sm"
                variant="ghost"
                className={
                  olderError || loadingOlder ? "" : "sr-only focus:not-sr-only"
                }
                disabled={!live || loadingOlder}
                onClick={() => void earlier()}
              >
                {loadingOlder
                  ? "正在读取…"
                  : olderError
                    ? "重试加载更早的消息"
                    : "加载更早的消息"}
              </Button>
              {olderError && <p role="alert">{olderError}</p>}
            </div>
          )}
          {error && (
            <div role="alert" className="text-sm text-destructive">
              {error}{" "}
              <button
                className="underline"
                disabled={!channel}
                onClick={() => retry((n) => n + 1)}
              >
                重试读取
              </button>
            </div>
          )}
          {!error && !interaction && !rows.length && !pendingNotice && (
            <p className="text-center text-sm text-muted-foreground">
              {synced
                ? "这条会话还没有可显示的消息。"
                : channel
                  ? "正在读取会话…"
                  : "连接后读取会话。"}
            </p>
          )}
          {rows.map(({ key, message: m, preview, queueId }, i) => {
            const inSlot = !!queueId && queueId === queue?.submittingId
            const stage = inSlot && inputStage
            const isPending = !!preview || (!!queueId && submittingIds.has(queueId))
            const pendingLabel = preview?.pendingSteer ? "已交付，等待本轮接收"
              : uploadDetail && queueId === arrivals.at(-1)?.id ? uploadDetail
              : stage ? inputStageLabels[stage]
              : inSlot && queue?.preparing ? "正在准备会话…"
              : queueId && drained?.includes(queueId) ? "正在同步聊天记录…"
              : "正在提交…"
            const previousAt = rows[i - 1]?.message.at
            return (
              <Fragment key={key}>
                {m.at !== undefined && (previousAt === undefined || new Date(m.at).toDateString() !== new Date(previousAt).toDateString()) && (
                  <div className="dc-date">{new Date(m.at).toLocaleDateString()}</div>
                )}
                <ChatMessage
                  message={m}
                  pending={isPending ? { preview: !!preview, footer: (
                    <footer className="dc-footer dc-submission-status" role="status">
                      {!preview?.pendingSteer && <Spinner small />}{pendingLabel}
                    </footer>
                  ) } : undefined}
                  extras={!!m.references?.length && <QueueMessageParts parts={m.references} session={session} onViewSource={onViewSource} />}
                  fileActions={live ? fileActions : undefined}
                  showDelivery={!!m.turnId && deliveryHosts.get(m.turnId) === m.id}
                  onReuse={onReuse}
                  onQuote={onQuote}
                  active={m.role === "assistant" && m.endedAt === undefined && status === "running" && i === rows.length - 1}
                  continued={rows[i + 1]?.message.steer === true}
                  live={live}
                />
              </Fragment>
            )
          })}
          {synced && !live && (
            <p role="status" className="dc-footer">
              {channel ? "正在同步会话…" : "连接已断开，显示上次同步的记录。"}
            </p>
          )}
          {permission && <DevicePermissionCard key={permission.key} ask={permission} cwd={cwd} onTrust={onTrust} trustDisabled={trustDisabled} />}
          {question && <DeviceQuestionCard key={question.key} ask={question} atBottom={!away} />}
          {(activity || (inputStage && !submittingInChat) || pendingNotice) && (
            <DeviceReplyActivity label={activity} last={messages.at(-1)} stage={inputStage} awaiting={awaiting} detail={pendingNotice} />
          )}
          {sessionError && (
            <Alert variant="destructive" className="mr-12 w-auto">
              <HugeiconsIcon icon={Alert02Icon} size={16} aria-hidden="true" />
              <AlertDescription className="break-all">{friendlyError(sessionError)}</AlertDescription>
            </Alert>
          )}
        </div>
      </div>
      {away && (
        <div className="absolute bottom-3.5 left-1/2 z-[5] -translate-x-1/2">
          <Button
            type="button"
            size={pendingLabel ? "sm" : "icon-lg"}
            variant="ghost"
            aria-label={pendingLabel ?? "回到最新消息"}
            title={pendingLabel ?? "回到最新消息"}
            data-pending-interaction={awaiting}
            className="dc-latest"
            onClick={() => {
              const el = timeline.current
              if (el) {
                el.scrollTop = el.scrollHeight
                stick.current = true
                setAway(false)
              }
            }}
          >
            <HugeiconsIcon icon={ArrowDown02Icon} size={16} aria-hidden="true" />
            {pendingLabel}
          </Button>
        </div>
      )}
    </div>
  )
  return (
    <>
      {conversation}
      <div className="dw-reply">
        {renderComposer({
          inputHistory: live && !error && !loadingOlder ? history : undefined,
          replyActive: !!activity,
          hasInputStage: !!queue?.inputStage && !error,
          submittingInChat,
          toolProgress: live && !error && progress?.channel === channel && status === "running" ? progress?.summary : undefined,
          awaiting,
        })}
      </div>
    </>
  )
}
