import {
  Fragment,
  memo,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip"
import {
  parseUserMarkdown,
  type UserMarkdownInline,
} from "@/lib/device-user-markdown"
import { errorSummary, friendlyError } from "@/lib/device-chat-errors"
import { Marked } from "marked"
import { useUserMarkdown } from "./user-markdown-preference"
import type { MessageQuote } from "@/lib/device-message-quotes"
import DOMPurify from "dompurify"
import hljs from "highlight.js/lib/common"
import {
  finalReplyIndex,
  type ChatPart,
  type Message,
} from "@/lib/device-workspace"
import { ChevronRight, CircleAlert } from "lucide-react"
import { ChatDeliveries, ChatFileCard, type ChatFileActions } from "./device-chat-files"
import "./device-chat.css"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  Copy01Icon,
  Alert02Icon,
  ArrowRight01Icon,
  Settings02Icon,
  ComputerTerminal01Icon,
  File01Icon,
  FileEditIcon,
  Search01Icon,
  Globe02Icon,
  CodeIcon,
  BookOpen01Icon,
  Tick02Icon,
  QuoteIcon,
  Edit02Icon,
  Comment01Icon,
} from "@hugeicons/core-free-icons"

const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
const markdown = new Marked({
  breaks: true,
  renderer: {
    html: ({ text }) => escape(text),
    image: ({ text }) => escape(text),
    code({ raw, text, lang }) {
      const lines = raw.trimEnd().split("\n"),
        fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0])?.[1]
      const close = lines.at(-1)?.trim() || ""
      const closed =
        !fence ||
        (lines.length > 1 &&
          close.length >= fence.length &&
          [...close].every((c) => c === fence[0]))
      const language = lang?.split(/\s/)[0]
      const body =
        language && closed && hljs.getLanguage(language)
          ? hljs.highlight(text, { language }).value
          : escape(text)
      const count = text.split("\n").length
      const compact = count <= 3 && language !== "diff"
      const title =
        (language && hljs.getLanguage(language)?.name) || language || "纯文本"
      const numbers = Array.from({ length: count }, (_, i) => i + 1).join("\n")
      return (
        '<figure class="dc-code' +
        (compact ? " dc-code-compact" : "") +
        '"><figcaption>' +
        escape(title) +
        '</figcaption><div class="dc-code-scroll"><span class="dc-lines" aria-hidden="true">' +
        numbers +
        "</span><pre><code>" +
        body +
        "</code></pre></div></figure>"
      )
    },
  },
})
const userTags = [
  "p",
  "br",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "code",
  "pre",
  "span",
]
const assistantTags = [
  "div",
  "figure",
  "figcaption",
  ...userTags,
  "em",
  "del",
  "a",
  "ul",
  "ol",
  "li",
  "blockquote",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "td",
  "th",
]
function inline(parts: UserMarkdownInline[]): ReactNode {
  return parts.map((part, i) =>
    part.type === "code" ? (
      <code key={i}>{part.text}</code>
    ) : part.type === "strong" ? (
      <strong key={i}>{inline(part.children)}</strong>
    ) : (
      part.text
    )
  )
}
const UserBody = memo(function UserBody({ text }: { text: string }) {
  return (
    <div className="dc-markdown whitespace-pre-wrap">
      {parseUserMarkdown(text).map((b, i) =>
        b.type === "code" ? (
          <pre key={i}>
            <code>{b.text}</code>
          </pre>
        ) : b.type === "heading" ? (
          <div
            role="heading"
            aria-level={b.level}
            className="font-semibold"
            key={i}
          >
            {inline(b.children)}
          </div>
        ) : (
          <div key={i}>
            {b.lines.map((line, j) => (
              <Fragment key={j}>
                {j > 0 && "\n"}
                {inline(line)}
              </Fragment>
            ))}
          </div>
        )
      )}
    </div>
  )
})
function UserBubble({ text }: { text: string }) {
  const markdown = useUserMarkdown()
  const [open, setOpen] = useState(false),
    contentId = useId()
  const characters = Array.from(text),
    long = characters.length > 180 || text.split("\n").length > 6
  return (
    <div className="dc-user-bubble">
      <div id={contentId}>
        {long && !open ? (
          <p className="dc-user-preview">
            {characters.slice(0, 180).join("")}…
          </p>
        ) : markdown ? (
          <UserBody text={text} />
        ) : (
          <p className="whitespace-pre-wrap">{text}</p>
        )}
      </div>
      {long && (
        <button
          type="button"
          className="dc-user-toggle"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={(e) => {
            setOpen(!open)
            if (open) {
              const button = e.currentTarget
              requestAnimationFrame(() =>
                button.scrollIntoView({ block: "nearest" })
              )
            }
          }}
        >
          {open ? "收起消息" : "展开消息"}
        </button>
      )}
    </div>
  )
}
const Body = memo(function Body({ text }: { text: string }) {
  const html = useMemo(
    () =>
      DOMPurify.sanitize(markdown.parse(text, { async: false }), {
        ALLOWED_TAGS: assistantTags,
        ALLOWED_ATTR: ["class", "href", "start"],
        ALLOWED_URI_REGEXP: /^(?:https?:\/\/|mailto:)/i,
      }),
    [text]
  )
  return (
    <div className="dc-markdown" dangerouslySetInnerHTML={{ __html: html }} />
  )
})
const labels: Record<string, string> = {
  pending: "等待执行",
  in_progress: "执行中",
  completed: "已完成",
  failed: "失败",
}
function FooterAction({
  label,
  icon,
  onClick,
  unavailable,
}: {
  label: string
  icon: typeof QuoteIcon
  onClick?: () => void
  unavailable?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button />}
        type="button"
        className="dc-copy"
        aria-label={label}
        aria-disabled={!onClick}
        onClick={onClick}
      >
        <HugeiconsIcon
          icon={icon}
          size={icon === QuoteIcon ? 16 : 14}
          strokeWidth={1.6}
          aria-hidden="true"
        />
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {!onClick && unavailable ? " · " + unavailable : ""}
      </TooltipContent>
    </Tooltip>
  )
}
export function CopyText({
  text,
  action = "复制消息",
}: {
  text: string
  action?: string
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle")
  useEffect(() => {
    if (state === "idle") return
    const timer = setTimeout(() => setState("idle"), 2000)
    return () => clearTimeout(timer)
  }, [state])
  const label =
    state === "copied"
      ? "已复制"
      : state === "failed"
        ? "复制失败，点击重试"
        : action
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button />}
        type="button"
        className="dc-copy"
        data-state={state}
        aria-label={label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            setState("copied")
          } catch {
            setState("failed")
          }
        }}
      >
        {state === "copied" ? (
          <HugeiconsIcon icon={Tick02Icon} size={14} strokeWidth={1.6} />
        ) : state === "failed" ? (
          <CircleAlert size={14} />
        ) : (
          <HugeiconsIcon icon={Copy01Icon} size={14} strokeWidth={1.6} />
        )}
        <span role="status" className="sr-only">
          {state === "idle" ? "" : label}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {state === "failed" ? "复制失败，请重试" : label}
      </TooltipContent>
    </Tooltip>
  )
}
// Phosphor lightbulb-filament，MIT；见 public/licenses/phosphor-icons.txt。
function ThoughtIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 256 256"
      fill="currentColor"
      aria-hidden="true"
      className="dc-thought-icon"
    >
      <path d="M176,232a8,8,0,0,1-8,8H88a8,8,0,0,1,0-16h80A8,8,0,0,1,176,232Zm40-128a87.55,87.55,0,0,1-33.64,69.21A16.24,16.24,0,0,0,176,186v6a16,16,0,0,1-16,16H96a16,16,0,0,1-16-16v-6a16,16,0,0,0-6.23-12.66A87.59,87.59,0,0,1,40,104.5C39.74,56.83,78.26,17.15,125.88,16A88,88,0,0,1,216,104Zm-16,0a72,72,0,0,0-73.74-72c-39,.92-70.47,33.39-70.26,72.39a71.64,71.64,0,0,0,27.64,56.3h0A32,32,0,0,1,96,186v6h24V147.31L90.34,117.66a8,8,0,0,1,11.32-11.32L128,132.69l26.34-26.35a8,8,0,0,1,11.32,11.32L136,147.31V192h24v-6a32.12,32.12,0,0,1,12.47-25.35A71.65,71.65,0,0,0,200,104Z" />
    </svg>
  )
}
type ToolPart = Extract<ChatPart, { type: "tool_call" }>
function actionIcon(name: string) {
  switch (name) {
    case "Cmd":
    case "Bash":
    case "PowerShell":
      return ComputerTerminal01Icon
    case "Read":
    case "McpReadResource":
      return File01Icon
    case "Write":
    case "Edit":
    case "apply_patch":
    case "TaskUpdate":
    case "NotebookEdit":
      return FileEditIcon
    case "Grep":
    case "Glob":
    case "WebSearch":
    case "ToolSearch":
    case "CapabilitySearch":
    case "SkillSearch":
      return Search01Icon
    case "WebFetch":
      return Globe02Icon
    case "LSP":
      return CodeIcon
    case "Skill":
    case "SkillLoad":
      return BookOpen01Icon
    default:
      return Settings02Icon
  }
}
function upstreamErrorMessage(raw: string): string | undefined {
  let value: unknown = raw.replace(/^API error \d{3}[^:\r\n]*:\s*/, '')
  let message: string | undefined
  // 网关可能把上游 JSON 再编码成 error.message 字符串；只沿明确的 error / message 字段解包。
  for (let depth = 0; depth < 12; depth++) {
    if (typeof value === 'string') {
      try { value = JSON.parse(value) }
      catch { return message }
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const object = value as { error?: unknown; message?: unknown }
      if (typeof object.error === 'string' || (object.error && typeof object.error === 'object')) {
        value = object.error
      } else if (typeof object.message === 'string') {
        message = object.message
        value = message
      } else return message
    } else return message
  }
  return message
}

function ErrorNotice({ text, raw }: { text: string; raw?: string }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const message = open && raw ? upstreamErrorMessage(raw) : undefined
  return (
    <div className="dc-error" role="note">
      <div className="dc-error-line">
        <HugeiconsIcon icon={Alert02Icon} size={12} strokeWidth={1.7} aria-hidden="true" />
        <span>{raw?.trim() ? errorSummary(text) : friendlyError(text)}</span>
        {!!raw?.trim() && <button type="button" className="dc-error-toggle" aria-expanded={open} aria-controls={id} aria-label={open ? "收起错误详情" : "查看错误详情"} onClick={() => setOpen(!open)}>
          详情<HugeiconsIcon icon={ArrowRight01Icon} size={12} strokeWidth={1.7} aria-hidden="true" />
        </button>}
      </div>
      {open && raw?.trim() && <div className="dc-error-details" id={id}>
        <div className="dc-error-heading">原始报错<CopyText text={raw} action="复制原始报错" /></div>
        {message && message !== raw && <p>{message}</p>}
        <pre tabIndex={0} aria-label="原始报错">{raw}</pre>
      </div>}
    </div>
  )
}

function Block({
  part,
  user,
  live,
  childrenCalls = [],
}: {
  part: ChatPart
  user: boolean
  live: boolean
  childrenCalls?: ToolPart[]
}) {
  if (part.type === "text")
    return user ? <UserBubble text={part.text} /> : <Body text={part.text} />
  if (part.type === "tool_call") {
    const single = childrenCalls.length === 1 ? childrenCalls[0] : undefined
    const status = single?.status === "failed" ? "failed" : part.status
    const icons = childrenCalls.map((p) => actionIcon(p.name))
    const icon =
      status === "failed"
        ? Alert02Icon
        : icons.length
          ? icons.every((i) => i === icons[0])
            ? icons[0]
            : Settings02Icon
          : actionIcon(part.name)
    const shown = single ?? part
    const expandable =
      childrenCalls.length > 1 ||
      shown.input !== undefined ||
      shown.output !== undefined
    const Row = expandable ? "details" : "div"
    const Trigger = expandable ? "summary" : "button"
    const label =
      childrenCalls.length > 1
        ? "批量执行"
        : shown.name === "TaskOutput"
          ? "查看任务结果"
          : shown.title
    return (
      <Row
        className="dc-record"
        data-status={status}
        data-live={live}
        open={childrenCalls.length > 1 || undefined}
      >
        <Trigger
          className="dc-tool-label"
          {...(!expandable ? { type: "button" as const, disabled: true } : {})}
        >
          <HugeiconsIcon
            icon={icon}
            size={18}
            strokeWidth={1.6}
            aria-hidden="true"
          />
          <span className="dc-step-label">{label}</span>
          {shown.name === "TaskOutput" &&
            shown.title !== label &&
            shown.title !== shown.name && (
              <span className="dc-step-object">{shown.title}</span>
            )}
          <small className={live ? "sr-only" : undefined}>
            {!live && (status === "in_progress" || status === "pending")
              ? "上次同步时："
              : ""}
            {labels[status] || ""}
          </small>
          {expandable && (
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              size={11}
              strokeWidth={1.6}
              className="dc-chevron"
              aria-hidden="true"
            />
          )}
        </Trigger>
        {childrenCalls.length > 1 ? (
          <ol className="dc-trace-steps dc-program-steps">
            {childrenCalls.map((c) => (
              <li key={c.id}>
                <Block part={c} live={live} user={false} />
              </li>
            ))}
          </ol>
        ) : (
          <>
            {shown.input !== undefined && (
              <>
                <small>输入</small>
                <pre>
                  {typeof shown.input === "string"
                    ? shown.input
                    : JSON.stringify(shown.input, null, 2)}
                </pre>
              </>
            )}
            {shown.output !== undefined && (
              <>
                <small>输出{shown.truncated ? "（节选）" : ""}</small>
                <pre>{shown.output}</pre>
              </>
            )}
          </>
        )}
      </Row>
    )
  }
  if (part.type === "error") return <ErrorNotice text={part.text} raw={part.raw} />
  if (part.type === "thought")
    return (
      <details className="dc-record">
        <summary>
          <ThoughtIcon />
          思考过程
          <ChevronRight className="dc-chevron" aria-hidden="true" size={12} />
        </summary>
        <Body text={part.text} />
      </details>
    )
  if (part.type === "file") return null
  return <p className="text-sm text-muted-foreground">{part.text}</p>
}
function TracePanel({
  label,
  open,
  toggle,
  thought = false,
  working = false,
  children,
}: {
  label: string
  open: boolean
  toggle: () => void
  thought?: boolean
  working?: boolean
  children: ReactNode
}) {
  const id = useId()
  return (
    <div className="dc-trace">
      <button
        type="button"
        className="dc-trace-trigger"
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
      >
        {thought && <ThoughtIcon />}
        <span className={working ? "dc-activity-verb" : undefined}>
          {label}
        </span>
        <ChevronRight aria-hidden="true" size={11} />
        <small aria-hidden="true">{open ? "收起" : "展开"}</small>
      </button>
      <div
        id={id}
        role="region"
        aria-label={label}
        className="dc-trace-motion"
        data-open={open}
        inert={!open}
      >
        <div>{children}</div>
      </div>
    </div>
  )
}
function TraceGroup({
  parts,
  live,
  working,
  embedded,
}: {
  parts: ChatPart[]
  live: boolean
  working: boolean
  embedded: boolean
}) {
  const [manual, setManual] = useState<boolean>()
  const thought = parts.every((p) => p.type === "thought"),
    open = manual ?? (working && !thought)
  const content = thought ? (
    <Body
      text={parts.map((p) => (p.type === "thought" ? p.text : "")).join("")}
    />
  ) : (
    <div className="dc-trace-viewport" data-working={working}>
      <ol className="dc-trace-steps">
        {parts.map(
          (p, i) =>
            !(
              p.type === "tool_call" &&
              p.parentId &&
              parts.some(
                (parent) =>
                  parent.type === "tool_call" &&
                  parent.name === "ExecuteCode" &&
                  !parent.parentId &&
                  parent.id === p.parentId
              )
            ) && (
              <li key={p.type === "tool_call" ? p.id : i}>
                <Block
                  part={p}
                  user={false}
                  live={live}
                  childrenCalls={
                    p.type === "tool_call" &&
                    p.name === "ExecuteCode" &&
                    !p.parentId
                      ? parts.filter(
                          (child): child is ToolPart =>
                            child.type === "tool_call" &&
                            child.parentId === p.id
                        )
                      : undefined
                  }
                />
              </li>
            )
        )}
      </ol>
    </div>
  )
  if (embedded && !thought) return content
  return (
    <TracePanel
      label={thought ? "思考过程" : "执行过程"}
      thought={thought}
      working={working && live}
      open={open}
      toggle={() => setManual(!open)}
    >
      {content}
    </TracePanel>
  )
}
export function ChatMessage({
  message: m,
  pending,
  extras,
  fileActions,
  showDelivery,
  continued,
  live,
  active,
  onReuse,
  onQuote,
}: {
  message: Message
  pending?: { preview: boolean; footer: ReactNode }
  extras?: ReactNode
  fileActions?: ChatFileActions
  showDelivery?: boolean
  continued: boolean
  live: boolean
  active: boolean
  onReuse?: (text: string) => void
  onQuote?: (quote: MessageQuote) => void
}) {
  // 用户正在读详情时，回复结束也不把这段记录移进新的折叠容器。
  const [reading, setReading] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const user = m.role === "user",
    split = user || reading ? 0 : finalReplyIndex(m, continued)
  const inHistory = (i: number) =>
    i < split && ["text", "tool_call", "thought"].includes(m.parts[i].type)
  const history: ReactNode[] = [],
    visible: ReactNode[] = []
  let userTextIndex = 0
  for (let i = 0; i < m.parts.length; i++) {
    const part = m.parts[i],
      start = i,
      embedded = inHistory(i),
      target = embedded ? history : visible
    if (part.type === "file") {
      if (!user) {
        const cards = [<ChatFileCard key={i} file={part.file} actions={fileActions} />]
        for (let next = m.parts[i + 1]; next?.type === "file"; next = m.parts[i + 1]) {
          i++
          cards.push(<ChatFileCard key={i} file={next.file} actions={fileActions} />)
        }
        visible.push(<div className="dc-assistant-files" key={start}>{cards}</div>)
      }
      continue
    }
    if (!user && (part.type === "tool_call" || part.type === "thought")) {
      while (
        i + 1 < m.parts.length &&
        ["tool_call", "thought"].includes(m.parts[i + 1].type)
      )
        i++
      target.push(
        <TraceGroup
          key={start}
          parts={m.parts.slice(start, i + 1)}
          embedded={embedded}
          working={active && i === m.parts.length - 1}
          live={live}
        />
      )
    } else
      target.push(<Block key={user && part.type === "text" ? "text:" + userTextIndex++ : start} part={part} user={user} live={live} />)
  }
  const time = user ? m.at : (m.endedAt ?? m.at)
  const date = time === undefined ? undefined : new Date(time)
  const fullTime = date?.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
  const seconds =
    !user && m.endedAt !== undefined && m.startedAt !== undefined
      ? Math.max(0, Math.round((m.endedAt - m.startedAt) / 1000))
      : undefined
  const hours = Math.floor((seconds ?? 0) / 3600),
    minutes = Math.floor((seconds ?? 0) / 60) % 60,
    rest = (seconds ?? 0) % 60
  const elapsed =
    seconds === undefined
      ? undefined
      : seconds === 0
        ? "不到 1 秒"
        : hours
          ? hours + "小时" + (minutes ? minutes + "分钟" : "")
          : (minutes ? minutes + "分钟" : "") + (rest ? rest + "秒" : "")
  const copyBody = m.parts
    .slice(historyOpen ? 0 : split)
    .flatMap((p) => (p.type === "text" ? [p.text] : []))
    .join("\n\n")
  return (
    <article
      data-message-id={pending?.preview ? undefined : m.id}
      tabIndex={-1}
      ref={(row) => {
        if (!row || split) return
        const toggle = () => setReading(!!row.querySelector("details[open]"))
        row.addEventListener("toggle", toggle, true)
        return () => row.removeEventListener("toggle", toggle, true)
      }}
      className="dc-message"
      data-role={m.role}
      data-user-files={user && m.hasFiles || undefined}
      aria-label={pending?.preview ? "待回显消息" : user ? "你" : "助手"}
    >
      {split > 0 && (
        <TracePanel
          label="执行过程"
          open={historyOpen}
          toggle={() => setHistoryOpen(!historyOpen)}
        >
          {history}
        </TracePanel>
      )}
      {user && m.hasFiles && <div className="dc-user-files">{m.parts.filter(p => p.type === "file").map((p, i) => <ChatFileCard key={i} file={p.file} actions={fileActions} userAttachment />)}</div>}
      {extras}
      {visible}
      {showDelivery && !!m.delivered?.length && <ChatDeliveries files={m.delivered} actions={fileActions} />}
      {pending ? pending.footer : !active && (date || copyBody) && (
        <footer className="dc-footer">
          <span className="dc-footer-info">
            {date && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <time
                      dateTime={date.toISOString()}
                      tabIndex={0}
                      aria-label={fullTime}
                    />
                  }
                >
                  {!user &&
                    m.endedAt !== undefined &&
                    (continued ? "本段结束于 " : "结束于 ")}
                  {date.toLocaleTimeString("zh-CN", {
                    hour: "2-digit",
                    minute: "2-digit",
                    hourCycle: "h23",
                  })}
                </TooltipTrigger>
                <TooltipContent side="bottom" align={user ? "end" : "start"}>
                  {fullTime}
                </TooltipContent>
              </Tooltip>
            )}
            {elapsed && <span className="dc-duration">用时 {elapsed}</span>}
          </span>
          {(copyBody || !user) && (
            <span
              className="dc-footer-actions"
              role="group"
              aria-label="消息操作"
            >
              {m.quoteSource && (
                <FooterAction
                  label="引用消息"
                  icon={QuoteIcon}
                  onClick={onQuote ? () => onQuote(m.quoteSource!) : undefined}
                  unavailable="当前连接不可添加引用"
                />
              )}
              {copyBody && <CopyText text={copyBody} />}
              {user ? (
                <FooterAction
                  label="编辑后重新发送"
                  icon={Edit02Icon}
                  onClick={
                    onReuse && !m.parts.some((p) => p.type === "file")
                      ? () => onReuse(copyBody)
                      : undefined
                  }
                  unavailable={
                    m.parts.some((p) => p.type === "file")
                      ? "当前无法复用附件"
                      : "当前无法编辑草稿"
                  }
                />
              ) : (
                <FooterAction
                  label="提交反馈"
                  icon={Comment01Icon}
                  unavailable="请在客户端提交反馈"
                />
              )}
            </span>
          )}
        </footer>
      )}
    </article>
  )
}
