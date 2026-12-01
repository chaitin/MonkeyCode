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
} from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { HugeiconsIcon } from "@hugeicons/react"
import { Alert02Icon } from "@hugeicons/core-free-icons"
import { friendlyError } from "@/lib/device-chat-errors"
import { Button } from "@/components/ui/button"
import { ArrowDown } from "lucide-react"
import { DeviceReplyActivity } from "./device-reply-activity"
import { ChatMessage } from "./device-chat-message"
import type { DeviceChannel } from "@/lib/device-connection"
import type { MessageQuote } from "@/lib/device-message-quotes"
import {
  readHistory,
  readJoinedHistory,
  mergeLatest,
  replyActivity,
  refreshedRead,
  type HistoryWindow,
  type SessionSnapshot,
} from "@/lib/device-workspace"

export function DeviceConversation({
  channel,
  session,
  onReady,
  onReuse,
  onQuote,
  transcript: timeline,
  renderComposer,
}: {
  channel?: DeviceChannel
  session: string
  onReady: (
    channel: DeviceChannel,
    session: string,
    snapshot: SessionSnapshot,
    updatedAt: string
  ) => void
  onQuote?: (quote: MessageQuote) => void
  transcript: RefObject<HTMLDivElement | null>
  renderComposer: (history?: readonly string[]) => ReactNode
  onReuse?: (text: string) => void
}) {
  const [{ messages, older }, setHistory] = useState<HistoryWindow>({
    messages: [],
    older: null,
  })
  const [synced, setSynced] = useState<DeviceChannel>(),
    [status, setStatus] = useState("")
  const [sessionError, setSessionError] = useState("")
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
  const stick = useRef(true),
    tailIds = useRef<Set<string> | undefined>(undefined),
    generation = useRef(0),
    busy = useRef(false)
  const anchor = useRef<{ row: HTMLElement; top: number } | null>(null)
  const live = !!channel && synced === channel
  const activity = live && !error ? replyActivity(status, messages.at(-1)) : ""
  const remember = useCallback(() => {
    const el = timeline.current
    if (!el || stick.current) return
    const top = el.getBoundingClientRect().top
    const row = Array.from(
      el.querySelectorAll<HTMLElement>("[data-message-id]")
    ).find((r) => r.getBoundingClientRect().bottom > top)
    anchor.current = row ? { row, top: row.getBoundingClientRect().top } : null
  }, [])
  useEffect(() => {
    if (!channel) return
    const current = ++generation.current
    const controller = new AbortController()
    let subscribed = false
    const reader = refreshedRead(
      async () => {
        if (!subscribed && channel.canWrite) {
          await channel.request("_monkeyai/session/subscribe", {
            sessionId: session,
          })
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
        setSessionError(page.sessionError)
        setError("")
        onReady(channel, session, page, page.updatedAt)
      },
      (e) => setError(e instanceof Error ? e.message : "未能读取会话。")
    )
    const off = channel.listen((method, id) => {
      if (
        id === session &&
        (method === "session/update" || method.startsWith("_monkeyai/session/"))
      )
        reader.schedule()
    })
    void reader.run()
    const onVisible = () => {
      if (document.visibilityState === "visible") reader.schedule()
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      document.removeEventListener("visibilitychange", onVisible)
      generation.current = current + 1
      controller.abort()
      busy.current = false
      reader.stop()
      off()
    }
  }, [channel, session, revision, onReady, remember])
  useLayoutEffect(() => {
    const el = timeline.current,
      saved = anchor.current
    if (!el) return
    if (stick.current) el.scrollTop = el.scrollHeight
    else if (saved?.row.isConnected)
      el.scrollTop += saved.row.getBoundingClientRect().top - saved.top
    anchor.current = null
  }, [messages])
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
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          setAway(!stick.current)
        }}
      >
        <div className="dc-column">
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
          {!error && !messages.some((m) => m.parts.length) && (
            <p className="text-center text-sm text-muted-foreground">
              {synced
                ? "这条会话还没有可显示的消息。"
                : channel
                  ? "正在读取会话…"
                  : "连接后读取会话。"}
            </p>
          )}
          {messages.map(
            (m, i) =>
              m.parts.length > 0 && (
                <Fragment key={m.id}>
                  {m.at !== undefined &&
                    (i === 0 ||
                      messages[i - 1].at === undefined ||
                      new Date(m.at).toDateString() !==
                        new Date(messages[i - 1].at!).toDateString()) && (
                      <div className="dc-date">
                        {new Date(m.at).toLocaleDateString()}
                      </div>
                    )}
                  <ChatMessage
                    message={m}
                    onReuse={onReuse}
                    onQuote={onQuote}
                    active={
                      m.role === "assistant" &&
                      m.endedAt === undefined &&
                      status === "running" &&
                      i === messages.length - 1
                    }
                    continued={messages[i + 1]?.steer === true}
                    live={live}
                  />
                </Fragment>
              )
          )}
          {synced && !live && (
            <p role="status" className="dc-footer">
              {channel ? "正在同步会话…" : "连接已断开，显示上次同步的记录。"}
            </p>
          )}
          {activity && (
            <DeviceReplyActivity label={activity} last={messages.at(-1)} />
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
        <Button
          size="icon-lg"
          variant="ghost"
          aria-label="回到最新消息"
          title="回到最新消息"
          className="dc-latest absolute bottom-3.5 left-1/2 -translate-x-1/2 rounded-full"
          onClick={() => {
            const el = timeline.current
            if (el) {
              el.scrollTop = el.scrollHeight
              stick.current = true
              setAway(false)
            }
          }}
        >
          <ArrowDown aria-hidden="true" />
        </Button>
      )}
    </div>
  )
  return (
    <>
      {conversation}
      <div className="dw-reply">
        {renderComposer(live && !error && !loadingOlder ? history : undefined)}
      </div>
    </>
  )
}
