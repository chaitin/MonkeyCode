import type { DeviceChannel } from "./device-connection"
import type { UploadedFile } from "./device-uploads"
import { deliveredFiles, type ChatFile } from "./device-chat-files.ts"
import {
  canvasParts,
  messageQuoteParts,
  quoteFromMessage,
  sourceText,
  validQuotes,
  type ChatReference,
  type MessageQuote,
} from "./device-message-quotes.ts"
import {
  observedConfig,
  type ComposerConfig,
  type ComposerChoice,
} from "./device-composer-options.ts"
import { modelState, type Selection } from "./device-models.ts"
import { readTurn, type Turn } from "./device-turn.ts"
import type { RunningTask } from "./device-composer-state"

export type Project = {
  id: string
  name: string
  cwd: string
  missing: boolean
}
export type Session = {
  id: string
  title: string
  projectId: string
  cwd: string
  updatedAt: string
  archivedAt: string
  pinned: boolean
  isDefaultWorkspace: boolean
  status: string
  readAt: string
  agentsRunning: boolean
  processesRunning?: boolean
  goalStatus: string
  pendingInteraction?: "permission" | "question"
  revision?: number
  expertId: string
  userTitle: boolean
}
export type ChatPart =
  | {
      type:
        "text" | "thought" | "error" | "history_notice" | "compaction"
      text: string
      raw?: string
    }
  | { type: "file"; text: string; file: ChatFile }
  | {
      type: "tool_call"
      id: string
      title: string
      name: string
      parentId?: string
      status: string
      input?: unknown
      output?: string
      truncated: boolean
    }
export type Message = {
  queueMessageId?: string
  turnId?: string
  delivered?: ChatFile[]
  text: string
  id: string
  role: "user" | "assistant"
  parts: ChatPart[]
  references?: ChatReference[]
  quoteSource?: MessageQuote
  hasFiles: boolean
  recallText?: string
  steer: boolean
  at?: number
  startedAt?: number
  endedAt?: number
}
export function finalReplyIndex(message: Message, continued: boolean) {
  if (message.endedAt === undefined || continued) return 0
  const parts = message.parts
  let last = parts.length - 1
  while (last >= 0 && parts[last].type !== "text") last--
  const process = (p: ChatPart) =>
    p.type === "tool_call" || p.type === "thought"
  return last > 0 &&
    parts.slice(0, last).some((p) => process(p) || p.type === "text") &&
    !parts.slice(last + 1).some(process)
    ? last
    : 0
}
export type PlanStep = {
  content: string
  status: "pending" | "in_progress" | "completed"
}
export type SessionSnapshot = {
  plan: PlanStep[]
  runningTasks?: RunningTask[]
  turn: Turn
  config: ComposerConfig
}
export type HistoryPage = SessionSnapshot & {
  updatedAt: string
  messages: Message[]
  older: string | null
  status: string
  sessionError: string
}
const actionLabels: Record<string, string> = {
  Bash: "执行命令",
  PowerShell: "执行命令",
  Cmd: "执行命令",
  Read: "读取文件",
  Write: "写入文件",
  Edit: "修改文件",
  NotebookEdit: "修改笔记本",
  apply_patch: "应用修改",
  Glob: "查找文件",
  Grep: "搜索内容",
  LSP: "查看代码信息",
  Agent: "委派任务",
  TaskUpdate: "更新任务",
  TaskOutput: "查看任务结果",
  TaskStop: "停止任务",
  WebFetch: "读取网页",
  WebSearch: "搜索网页",
  browser_research: "搜索网页",
  mcp__monkeyai_browser__browser_research: "搜索网页",
  mcp__monkey_browser__browser_research: "搜索网页",
  browser_builtin_open: "读取网页",
  mcp__monkeyai_browser__browser_builtin_open: "读取网页",
  mcp__monkey_browser__browser_builtin_open: "读取网页",
  Skill: "使用技能",
  SkillLoad: "加载技能",
  SkillSearch: "搜索技能",
  ToolSearch: "搜索工具",
  CapabilitySearch: "查找工具和技能",
  ToolLoad: "加载工具",
  McpListResources: "列出资源",
  McpReadResource: "读取资源",
  EnterPlanMode: "开始规划",
  ExitPlanMode: "完成规划",
  AskUserQuestion: "询问用户",
  PresentFiles: "交付成果",
  SendMessage: "发送协作消息",
  SendUserMessage: "发送消息",
  Workflow: "执行工作流",
  EnterWorktree: "创建独立工作区",
  ExitWorktree: "退出独立工作区",
  MemoryRead: "读取记忆",
  MemoryWrite: "保存记忆",
  MemorySearch: "搜索记忆",
  MemoryDelete: "删除记忆",
  CronCreate: "创建定时任务",
  ScheduleWakeup: "创建定时任务",
  CronList: "查看定时任务",
  CronDelete: "删除定时任务",
  ReportFindings: "汇报发现",
  StructuredOutput: "整理结果",
  ExecuteCode: "运行程序",
}
export function deviceToolAction(name: string, input?: unknown): string | undefined {
  if (!Object.hasOwn(actionLabels, name)) return
  const action = actionLabels[name]
  if (record(input) && input.run_in_background === true) {
    if (action === "执行命令") return "后台运行命令"
    if (action === "委派任务") return "后台委派任务"
  }
  return action
}
export function replyActivity(status: string, last?: Message): string {
  if (status !== "running") return ""
  const parts =
    last?.role === "assistant" && last.endedAt === undefined ? last.parts : []
  let tool: ChatPart | undefined
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part.type === "tool_call" && (part.status === "pending" || part.status === "in_progress")) {
      tool = part
      break
    }
  }
  if (tool?.type === "tool_call") {
    const action = deviceToolAction(tool.name, tool.input) ?? "调用工具"
    return "正在" + action + "…"
  }
  const tail = parts.at(-1)
  if (tail?.type === "thought") return "正在思考…"
  if (tail?.type === "text") return "正在回复…"
  return "正在调用模型…"
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
const str = (v: unknown) => (typeof v === "string" ? v : "")
function readPlan(value: unknown): PlanStep[] {
  if (!Array.isArray(value)) return []
  const steps: PlanStep[] = []
  for (const entry of value) {
    // 不让坏步骤阻断消息读取，也不展示缺行后分母失真的计划。
    if (
      !record(entry) ||
      typeof entry.content !== "string" ||
      (entry.status !== "pending" &&
        entry.status !== "in_progress" &&
        entry.status !== "completed")
    )
      return []
    steps.push({ content: entry.content, status: entry.status })
  }
  return steps
}
function readProject(x: unknown): Project {
  if (!record(x) || !str(x.id) || !str(x.cwd))
    throw new Error("设备项目信息不完整。")
  return { id: str(x.id), name: str(x.name) || str(x.cwd), cwd: str(x.cwd), missing: x.missing === true }
}

export async function createDeviceProject(ch: DeviceChannel, name: string, cwd: string) {
  if (!ch.canWrite) throw new Error("当前设备连接为只读。")
  return readProject(await ch.request("_monkeyai/projects/create", { name, cwd }))
}

export function pendingInteractionNotice(reported: Session["pendingInteraction"], delivered: Session["pendingInteraction"]) {
  if (delivered || !reported) return
  return reported === "permission"
    ? "网页尚未收到确认卡片，请在设备客户端打开此会话处理。"
    : "网页尚未收到问题卡片，请在设备客户端打开此会话回答。"
}

export async function directory(ch: DeviceChannel) {
  const [p, s] = await Promise.all([
    ch.request("_monkeyai/projects/list"),
    ch.request("session/list"),
  ])
  if (!Array.isArray(p) || !record(s) || !Array.isArray(s.sessions))
    throw new Error("设备返回的项目或会话列表无效。")
  const projects = p.map(readProject)
  const sessions: Session[] = s.sessions.flatMap((x) => {
    if (!record(x) || !str(x.sessionId)) throw new Error("设备会话信息不完整。")
    const meta = record(x._meta) ? x._meta : {}
    return meta.parent
      ? []
      : [
          {
            id: str(x.sessionId),
            title:
              str(x.title) ||
              (meta.isDefaultWorkspace !== true &&
                str(x.cwd).split(/[\/]/).pop()) ||
              "新建会话",
            cwd: str(x.cwd),
            updatedAt: str(x.updatedAt),
            archivedAt: str(meta.archivedAt),
            pinned: meta.pinned === true,
            isDefaultWorkspace: meta.isDefaultWorkspace === true,
            status: str(meta.status),
            readAt: str(meta.readAt),
            agentsRunning: meta.agentsRunning === true,
            processesRunning: typeof meta.processesRunning === "boolean" ? meta.processesRunning : undefined,
            goalStatus:
              record(meta.goalSummary) && meta.goalSummary.is_current === true
                ? str(meta.goalSummary.status)
                : "",
            pendingInteraction:
              meta.pendingInteraction === "permission" || meta.pendingInteraction === "question"
                ? meta.pendingInteraction
                : undefined,
            expertId: str(meta.expertId),
            userTitle: meta.titleSource === "user",
            projectId: str(meta.projectId),
            revision: observedConfig(meta).revision,
          },
        ]
  })
  return { projects, sessions }
}
export async function readHistory(
  ch: DeviceChannel,
  id: string,
  cursor?: string
): Promise<HistoryPage> {
  const page = await ch.history(id, cursor)
  if (
    !record(page) ||
    !record(page.session) ||
    page.session.id !== id ||
    !Array.isArray(page.messages)
  )
    throw new Error("设备返回的会话消息无效。")
  const tools = record(page.toolCalls) ? page.toolCalls : {}
  const byTurn = deliveredFiles(page.deliveries)
  const messages: Message[] = page.messages.map((m) => {
    if (
      !record(m) ||
      !str(m.id) ||
      !Array.isArray(m.parts) ||
      (m.role !== "assistant" && m.role !== "user")
    )
      throw new Error("消息格式无效。")
    const parts: ChatPart[] = []
    for (const part of m.parts.filter(record)) {
      const type = part.type
      if (type === "tool_call") {
        const id = str(part.toolCallId),
          value = tools[id],
          tool = record(value) ? value : {}
        parts.push({
          type,
          id,
          title: str(tool.title) || str(tool.name) || "工具调用",
          name: str(tool.name),
          parentId: str(tool.parentToolCallId) || undefined,
          status: tool.isError === true ? "failed" : str(tool.status),
          input: tool.input,
          output: typeof tool.output === "string" ? tool.output : undefined,
          truncated: tool.outputTruncated === true,
        })
      } else if (type === "error")
        parts.push({
          type,
          text: str(part.reason) || "执行出错",
          raw: str(part.rawError),
        })
      else if (type === "file") {
        const title = str(part.name) || "附件", target = str(part.uri)
        parts.push({ type, text: title, file: { id: target, title, target, fileRef: part.fileRef } })
      }
      else if (type === "compaction")
        parts.push({ type, text: str(part.text) || "上下文压缩记录" })
      else if (type === "history_notice" && m.role === "assistant") continue
      else if (
        (type === "text" || type === "thought" || type === "history_notice") &&
        str(part.text).trim()
      )
        parts.push({ type, text: str(part.text) })
    }
    const timestamp = (v: unknown) =>
      typeof v === "number" && Number.isFinite(new Date(v).getTime())
        ? v
        : undefined
    const source = m.parts.filter(record)
    const hasFiles = source.some((p) => p.type === "file")
    const references = m.role === "user" ? [
      ...messageQuoteParts(m),
      ...canvasParts(source.filter(p => p.type === "canvas_node"),
        new Set(source.flatMap(p => p.type === "file" && typeof p.canvasNodeId === "string" ? [p.canvasNodeId] : []))),
    ] : []
    const turnId = str(m.turnId), delivered = byTurn.get(turnId)
    return {
      ...(turnId ? { turnId } : {}),
      ...(m.role === "assistant" && delivered ? { delivered: [...delivered.values()] } : {}),
      quoteSource: quoteFromMessage(id, m, source),
      ...(references.length ? { references } : {}),
      text: parts
        .flatMap((p) =>
          p.type === "tool_call"
            ? ["工具：" + p.title]
            : p.type === "thought"
              ? []
              : [p.text]
        )
        .join("\n\n"),
      hasFiles,
      // 目前不能恢复附件，不能把带附件的输入悄悄降级为纯文字。
      recallText:
        m.role === "user" &&
        !hasFiles &&
        !(record(m.origin) && m.origin.type === "notification")
          ? sourceText(m.role, source)
          : undefined,
      id: str(m.id),
      role: m.role,
      queueMessageId: str(m.queueMessageId) || undefined,
      parts,
      steer: record(m.origin) && m.origin.type === "steer",
      at: timestamp(m.at),
      startedAt: timestamp(m.startedAt),
      endedAt: timestamp(m.endedAt),
    }
  })
  return {
    messages,
    updatedAt: str(page.session.updatedAt),
    older: str(page.olderCursor) || null,
    plan: readPlan(page.session.plan),
    runningTasks: Array.isArray(page.session.tasks) ? page.session.tasks.flatMap((t): RunningTask[] =>
      record(t) && t.status === "running" && (t.type === "agent" || t.type === "process") && typeof t.id === "string"
        ? [{ id: t.id, type: t.type, subject: str(t.subject) }] : []
    ) : undefined,
    turn: {
      ...readTurn(page.session, page.eventSeq),
      modelState: modelState(page.session),
    },
    config: observedConfig(page.session),
    status: str(page.session.status),
    sessionError:
      page.session.lastErrorInTranscript === true
        ? ""
        : str(page.session.lastError),
  }
}
// 普通历史页的最新一页没有向后游标。沿这次返回的旧页游标找到交集后再发布整段，失败时保留原视图。
export async function readJoinedHistory(
  ch: DeviceChannel,
  id: string,
  known: ReadonlySet<string> | undefined,
  signal: AbortSignal
) {
  const latest = await readHistory(ch, id)
  let page = latest
  const pages = [latest.messages],
    seen = new Set<string>()
  while (known && page.older && !page.messages.some((m) => known.has(m.id))) {
    if (signal.aborted) throw new DOMException("读取已取消", "AbortError")
    if (seen.has(page.older))
      throw new Error("设备重复返回同一个历史游标，未能补齐消息。")
    seen.add(page.older)
    page = await readHistory(ch, id, page.older)
    pages.push(page.messages)
  }
  const messages =
    pages.length === 1
      ? latest.messages
      : [
          ...new Map(
            pages
              .reverse()
              .flat()
              .map((m) => [m.id, m])
          ).values(),
        ]
  return {
    ...latest,
    older: page.older,
    messages,
    tailIds: new Set(latest.messages.map((m) => m.id)),
  }
}
export type HistoryWindow = Pick<HistoryPage, "messages" | "older">
export function mergeLatest(
  previous: HistoryWindow,
  fresh: HistoryWindow
): HistoryWindow {
  const first = fresh.messages[0]
  const seam =
    first && fresh.older
      ? previous.messages.findIndex((m) => m.id === first.id)
      : -1
  return seam > 0
    ? {
        older: previous.older,
        messages: [...previous.messages.slice(0, seam), ...fresh.messages],
      }
    : { older: fresh.older, messages: fresh.messages }
}
export async function createSession(
  ch: DeviceChannel,
  project?: Project,
  choice?: ComposerChoice,
  selection?: Selection,
  folder = ""
) {
  if (!ch.canWrite) throw new Error("需要会话控制授权。")
  if (project?.missing) throw new Error("项目目录不可用，请选择其他工作区。")
  const value = await ch.request("session/new", {
    cwd: project?.cwd ?? folder,
    mcpServers: [],
    _meta: {
      operationId: crypto.randomUUID(),
      ...(choice
        ? {
            mode: choice.mode,
            ...(choice.expertId ? { profile: choice.expertId } : {}),
          }
        : {}),
      ...selection,
      ...(project ? { projectId: project.id } : {}),
    },
  })
  if (!record(value) || !str(value.sessionId))
    throw new Error("设备未确认新会话，请核对会话列表。")
  return str(value.sessionId)
}
export async function sendMessage(
  ch: DeviceChannel,
  sessionId: string,
  text: string,
  quotes: MessageQuote[] = [],
  attachments: UploadedFile[] = [],
  id: string = crypto.randomUUID()
) {
  if (!ch.canWrite) throw new Error("需要会话控制授权。")
  if (attachments.length && (!ch.fileGrant || !ch.uploads))
    throw new Error("没有附件上传权限。")
  if (
    quotes.length &&
    (!text.trim() ||
      !validQuotes(quotes, sessionId) ||
      quotes.length > (ch.quoteLimit ?? 0))
  )
    throw new Error("当前连接无法发送这些引用，草稿已保留。")
  const result = await ch.request("_monkeyai/session/queue", {
    sessionId,
    id,
    text,
    action: "add",
    ...(attachments.length ? { attachments } : {}),
    ...(quotes.length === 1
      ? { quote: quotes[0] }
      : quotes.length
        ? { quotes }
        : {}),
    sendIfIdle: true,
    _meta: { operationId: id },
  })
  if (!record(result) || result.sessionId !== sessionId)
    throw new Error("设备未确认接收，请先核对会话记录。")
  return typeof result.eventSeq === "number" && Number.isSafeInteger(result.eventSeq) ? result.eventSeq : null
}
export type QueueState =
  | "pending"
  | "accepted"
  | "running"
  | "completed"
  | "failed"
  | "outcome_unknown"
  | "not_found"
export async function queueReceipt(
  ch: DeviceChannel,
  sessionId: string,
  operationId: string,
  user: string,
  machine: string
): Promise<QueueState> {
  let r: unknown
  try {
    r = await ch.request("_monkeyai/operations/get", { operationId })
  } catch (e) {
    if (record(e) && e.code === -32002) return "not_found"
    throw e
  }
  if (
    !record(r) ||
    r.version !== 1 ||
    r.operationId !== operationId ||
    r.method !== "_monkeyai/session/queue" ||
    !record(r.target) ||
    r.target.userId !== user ||
    r.target.machineId !== machine ||
    (r.sessionId !== undefined && r.sessionId !== sessionId) ||
    (r.clientMessageId !== undefined && r.clientMessageId !== operationId)
  )
    throw new Error("设备回执与本次提交不匹配。")
  if (
    r.state === "completed" &&
    record(r.result) &&
    r.sessionId === sessionId &&
    r.clientMessageId === operationId &&
    r.result.sessionId === sessionId &&
    r.result.action === "add" &&
    r.result.clientMessageId === operationId
  )
    return r.state
  if (
    r.state === "accepted" ||
    r.state === "running" ||
    ((r.state === "failed" || r.state === "outcome_unknown") &&
      record(r.error) &&
      typeof r.error.code === "number" &&
      typeof r.error.message === "string")
  )
    return r.state
  throw new Error("设备返回了无效的提交状态。")
}
// 一批连续通知只触发一次读取；读取中又有变化时，完成后再取最新快照。
export function refreshedRead<T>(
  read: () => Promise<T>,
  apply: (value: T) => void,
  error: (e: unknown) => void,
  delay = 300
) {
  let active = true,
    loading = false,
    dirty = false,
    timer: ReturnType<typeof setTimeout> | undefined
  async function run() {
    if (!active || loading) return
    dirty = false
    loading = true
    try {
      const value = await read()
      if (active) apply(value)
    } catch (e) {
      if (active) error(e)
    } finally {
      loading = false
      if (active && dirty) schedule()
    }
  }
  function schedule() {
    dirty = true
    if (active && !loading && !timer)
      timer = setTimeout(() => {
        timer = undefined
        void run()
      }, delay)
  }
  return {
    run,
    schedule,
    stop() {
      active = false
      clearTimeout(timer)
    },
  }
}
