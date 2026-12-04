import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { QueueRecovery } from "./queue-recovery"
import { MessageSquare } from "lucide-react"
import { HugeiconsIcon } from "@hugeicons/react"
import { Folder01Icon, SidebarLeftIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import {
  connectWorkspaceDevice,
  type ConnectionStatus,
  type DeviceChannel,
} from "@/lib/device-connection"
import {
  createDeviceProject,
  createSession,
  readHistory,
  directory,
  refreshedRead,
  sendMessage,
  type SessionSnapshot,
} from "@/lib/device-workspace"
import {
  beginDeviceAuthorization,
  restoreDeviceGrant,
  validMachineId,
} from "@/lib/workspace-oauth"
import { DeviceConversation } from "./device-conversation"
import { DeviceFilesPanel } from "./device-files-panel"
import { resolveChatFile, saveDeviceBlob, type ChatFile, type FilePanelRequest } from "@/lib/device-chat-files"
import type { ChatFileActions } from "./device-chat-files"
import { DeviceNavigation } from "./device-navigation"
import {
  SidebarRemoteConnection,
  type DeviceDirectorySnapshot,
} from "./device-sidebar-remote"
import { sidebarCompletions } from "@/lib/device-sidebar-completions"
import {
  applySidebarAction,
  createDeviceFolder,
  readSidebarFolder,
  type SidebarAction,
} from "@/lib/device-sidebar-actions"
import { DeviceComposer, type ComposerTranscript } from "./device-composer"
import { DeviceBackgroundMenu } from "./device-task-plan"
import { backgroundActivity, type SubmissionPhase } from "@/lib/device-composer-state"
import type { QueueDispatch } from "./device-queue"
import { readQueueRow, reconcileChatArrival, type ChatArrival } from "./device-queue-row"
import { WorkspaceControl } from "./composer-controls"
import { DeviceProjectDialog } from "./device-project-dialog"
import {
  configureComposer,
  type ComposerChoice,
} from "@/lib/device-composer-options"
import { composerDrafts, draftKey } from "./composer-drafts"
import { validateFile, type UploadedFile } from "@/lib/device-uploads"
import { appendQuote, type MessageQuote } from "@/lib/device-message-quotes"
import { BrandLogo } from "@/components/brand-logo"
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetTitle,
} from "@/components/ui/sheet"
import { useBranding } from "@/hooks/use-branding"
import { useIsMobile } from "@/hooks/use-mobile"
import "./device-workspace.css"

const starting: ConnectionStatus = {
  phase: "connecting",
  detail: "正在连接设备…",
}
const reason = (e: unknown) =>
  e instanceof Error ? e.message : "操作未完成，请重试。"

type SidebarIndex = Awaited<ReturnType<typeof directory>>
const sidebarCacheKey = "monkeyai.web.sidebar-index.v1"

function cachedSidebar(
  user: string,
  machine: string
): SidebarIndex | undefined {
  try {
    const grant = restoreDeviceGrant(user)
    if (!grant?.canReadSessions) return
    const saved = JSON.parse(sessionStorage.getItem(sidebarCacheKey) || "null")
    if (
      saved?.user === user &&
      saved.machine === machine &&
      saved.expiresAt === grant.expiresAt &&
      Array.isArray(saved.index?.projects) &&
      Array.isArray(saved.index.sessions)
    )
      return saved.index
  } catch {
    /* 缓存不可用时等待设备返回目录。 */
  }
}

export function DeviceConnectionPage({
  user,
  machine,
}: {
  user: string
  machine: string
}) {
  const { state, search, pathname } = useLocation(),
    navigate = useNavigate()
  const session = new URLSearchParams(search).get("session") || ""
  const name =
    typeof state?.name === "string" && state.name ? state.name : machine
  const [status, setStatus] = useState<ConnectionStatus>(starting)
  const [channel, setChannel] = useState<DeviceChannel>()
  const notices = useMemo(
    () => ({ ch: channel, turns: sidebarCompletions() }),
    [channel]
  )
  const [badges, setBadges] = useState<{
    ch: DeviceChannel
    ids: Set<string>
  }>()
  const current = useRef<DeviceChannel | undefined>(undefined)
  const [queueDispatch, setQueueDispatch] = useState<QueueDispatch>()
  const [arrivals, setArrivals] = useState<(ChatArrival & { channel: DeviceChannel; session: string })[]>([])
  const localArrivals = useMemo(() => arrivals.filter(a => a.channel === channel && a.session === session), [arrivals, channel, session])
  const settleArrivals = useCallback((ch: DeviceChannel, sid: string, ids: readonly string[]) => {
    setArrivals(prev => {
      const next = prev.filter(a => a.channel !== ch || a.session !== sid || !ids.includes(a.id))
      return next.length === prev.length ? prev : next
    })
  }, [])
  const updateQueue = useCallback((value: QueueDispatch | undefined) => {
    setQueueDispatch(value)
    if (!value) return
    setArrivals(prev => {
      let changed = false
      const next = prev.flatMap(a => {
        if (a.channel !== value.channel || a.session !== value.session) return [a]
        const updated = reconcileChatArrival(a, value)
        if (updated !== a) changed = true
        return updated ? [updated] : []
      })
      return changed ? next : prev
    })
  }, [])
  const [ready, setReady] = useState<
    SessionSnapshot & {
      ch: DeviceChannel
      id: string
    }
  >()
  const onReady = useCallback(
    (
      ch: DeviceChannel,
      id: string,
      { turn, config, plan, runningTasks }: SessionSnapshot,
      updatedAt: string
    ) => {
      if (ch !== notices.ch) return
      if (
        turn.status === "idle" &&
        document.visibilityState === "visible" &&
        notices.turns.read(id, updatedAt)
      ) {
        setBadges((prev) => {
          if (prev?.ch !== ch || !prev.ids.has(id)) return prev
          const ids = new Set(prev.ids)
          ids.delete(id)
          return { ch, ids }
        })
      }
      setReady((prior) => ({
        ch,
        id,
        turn:
          prior?.ch === ch &&
          prior.id === id &&
          (prior.turn.modelState?.revision ?? -1) >
            (turn.modelState?.revision ?? -1)
            ? { ...turn, modelState: prior.turn.modelState }
            : turn,
        plan,
        runningTasks,
        config:
          prior?.ch === ch &&
          prior.id === id &&
          (prior.config.revision ?? -1) > (config.revision ?? -1)
            ? prior.config
            : config,
      }))
    },
    [notices]
  )
  const [attempt, retry] = useState(0),
    [authorizing, setAuthorizing] = useState(false)
  const [index, setIndex] = useState<SidebarIndex | undefined>(() =>
    cachedSidebar(user, machine)
  )
  const [listError, setListError] = useState(""),
    [revision, refresh] = useState(0)
  const project = typeof state?.projectId === "string" ? state.projectId : ""
  const key = draftKey(user, machine, session, project)
  const [drafts] = useState(composerDrafts)
  const [, redraw] = useState(0)
  const {
    text: draft,
    quotes = [],
    files = [],
    pending,
    destination = project,
    folder = "",
  } = drafts.read(key)
  const editor = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  function update(change: Parameters<typeof drafts.update>[1]) {
    drafts.update(key, change)
    redraw((n) => n + 1)
  }
  const [menu, setMenu] = useState(false)
  const [submission, setSubmission] = useState<{
    key: string; session: string; phase: SubmissionPhase | "compacting"; detail?: string
  }>()
  const sending = !!submission
  const localAction = submission?.key === key ? submission : undefined
  const lock = useRef(false)
  const menuRequest = useRef<DeviceChannel | null>(null)
  const [menuBusy, setMenuBusy] = useState(false)
  const [menuError, setMenuError] = useState("")
  const [menuNotice, setMenuNotice] = useState("")
  const [projectDialog, setProjectDialog] = useState<{
    source: "sidebar" | "composer" | "folder"
    channel: DeviceChannel
    key: string
  } | null>(null)
  const activePage = useRef({ session, project })
  useEffect(() => {
    activePage.current = { session, project }
  }, [session, project])
  const readFolder = useCallback(
    async (path: string, offset?: number, revision?: string) => {
      if (!channel || current.current !== channel)
        throw new Error("设备未连接。")
      const page = await readSidebarFolder(
        channel,
        user,
        machine,
        path,
        offset,
        revision
      )
      if (current.current !== channel)
        throw new Error("设备连接已更换，请重新打开目录。")
      return page
    },
    [channel, user, machine]
  )
  async function act(op: SidebarAction) {
    const ch = current.current
    if (!ch?.canWrite || ch !== channel)
      throw new Error("当前连接不能修改设备数据。")
    if (menuRequest.current === ch || lock.current)
      throw new Error("另一个操作尚未完成。")
    if (
      op.kind === "delete" &&
      op.ids.some(
        (id) =>
          !index?.sessions.some((s) => s.id === id && s.status !== "running")
      )
    )
      throw new Error("所选会话已变化或正在运行，请重新选择。")
    menuRequest.current = ch
    setMenuBusy(true)
    setMenuError("")
    setMenuNotice("")
    try {
      const result = await applySidebarAction(ch, op)
      if (current.current !== ch)
        throw new Error("设备连接已更换，请刷新核对结果。")
      const active = activePage.current
      if (
        (op.kind === "delete" && result.succeeded.includes(active.session)) ||
        (op.kind === "removeProject" &&
          !active.session &&
          active.project === op.id)
      )
        select("")
      if (op.kind === "flag" || op.kind === "delete") {
        const verb =
          op.kind === "delete"
            ? "删除"
            : (op.value ? "" : "取消") +
              (op.field === "pinned" ? "置顶" : "归档")
        const summary = verb + "成功 " + result.succeeded.length + " 个"
        if (result.failures.length) {
          setMenuError(
            summary +
              "，失败 " +
              result.failures.length +
              " 个：" +
              result.failures[0].reason
          )
        } else if (op.ids.length > 1) setMenuNotice(summary)
      }
      return result
    } finally {
      if (current.current === ch) refresh((n) => n + 1)
      if (menuRequest.current === ch) {
        menuRequest.current = null
        setMenuBusy(false)
      }
    }
  }
  const [feedback, setFeedback] = useState<{ key: string; text: string }>()
  const notice = feedback?.key === key ? feedback.text : ""
  function setNotice(text: string, forKey = key) {
    setFeedback({ key: forKey, text })
  }
  const selectedProject = index?.projects.find((p) => p.id === destination)
  const [newOptions, setNewOptions] = useState<{
    key: string
    value: ComposerChoice
  }>()
  const newChoice =
    newOptions?.key === key ? newOptions.value : { mode: "auto", expertId: "" }
  const [configuring, setConfiguring] = useState(false)
  const configRequest = useRef<symbol | null>(null)
  // 路由或通道已变更时，旧会话的设置回执不能改写新会话的就绪状态。
  useLayoutEffect(
    () => () => {
      if (configRequest.current !== null) {
        configRequest.current = null
        setConfiguring(false)
      }
    },
    [session, channel]
  )
  const liveReady =
    channel && ready?.ch === channel && ready.id === session ? ready : undefined
  const config = liveReady?.config
  const quoteLimit = liveReady?.ch.quoteLimit ?? 0
  function addQuote(quote: MessageQuote) {
    if (
      !liveReady ||
      !channel?.canWrite ||
      current.current !== channel ||
      !quoteLimit ||
      lock.current ||
      pending !== undefined ||
      session !== quote.sessionId
    )
      return
    try {
      update({
        quotes: appendQuote(
          drafts.read(key).quotes ?? [],
          quote,
          session,
          quoteLimit
        ),
      })
      setNotice("")
      editor.current?.focus({ preventScroll: true })
    } catch (e) {
      setNotice(reason(e))
    }
  }
  function viewSource(quote: MessageQuote) {
    if (quote.sessionId !== session) return
    const row = transcript.current?.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(quote.messageId)}"]`
    )
    if (!row) {
      setNotice("原文不在当前已加载的消息中，请先加载更早的消息。")
      return
    }
    row.scrollIntoView({ block: "center" })
    row.focus({ preventScroll: true })
  }
  const selectedSession = index?.sessions.find((s) => s.id === session)
  const revisionSeen =
    config?.revision ??
    (selectedSession?.revision === 0
      ? 0
      : undefined)
  async function changeOption(change: { mode: string } | { expertId: string }, fromApproval = false) {
    if (
      lock.current ||
      configRequest.current ||
      !channel?.canWrite ||
      current.current !== channel
    ) {
      if (fromApproval) throw new Error("当前无法更改会话设置。")
      return
    }
    if (!session) {
      setNewOptions({ key, value: { ...newChoice, ...change } })
      return
    }
    if (!liveReady || revisionSeen === undefined) {
      if (fromApproval) throw new Error("尚未同步会话设置。")
      return
    }
    const request = Symbol()
    configRequest.current = request
    const isCurrent = () =>
      configRequest.current === request && current.current === channel
    setConfiguring(true)
    setNotice("")
    try {
      await configureComposer(channel, session, revisionSeen, change)
    } catch (e) {
      if (fromApproval) throw e
      if (isCurrent()) setNotice(reason(e))
    } finally {
      try {
        if (isCurrent()) {
          const page = await readHistory(channel, session)
          if (isCurrent())
            setReady((prior) =>
              prior?.ch === channel &&
              prior.id === session &&
              (prior.config.revision ?? -1) <= (page.config.revision ?? -1)
                ? {
                    ...prior,
                    config: page.config,
                    turn: { ...prior.turn, modelState: page.turn.modelState },
                  }
                : prior
            )
        }
      } catch {
        if (isCurrent()) {
          setReady(undefined)
          setNotice("未确认会话设置，请刷新后核对。")
        }
      }
      if (configRequest.current === request) {
        configRequest.current = null
        setConfiguring(false)
      }
    }
  }
  function select(id: string, p = "") {
    setMenu(false)
    if (id && id === session) return
    if (!id) drafts.openProject(draftKey(user, machine, "", p))
    configRequest.current = null
    setConfiguring(false)
    // 新建页的执行权限只针对本次任务，不带到下一个项目或下一次新建。
    setNewOptions(undefined)
    setReady(undefined)
    setNotice("")
    navigate(
      {
        pathname,
        search: id ? "?" + new URLSearchParams({ session: id }) : "",
      },
      {
        state: { name, platform: state?.platform, projectId: p },
        replace: true,
      }
    )
  }
  useEffect(() => {
    let active = true
    const grant = restoreDeviceGrant(user)
    if (!validMachineId(machine) || !grant?.canReadSessions) {
      queueMicrotask(() => {
        if (active)
          setStatus(
            !validMachineId(machine)
              ? { phase: "failed", detail: "设备地址无效，请返回设备列表。" }
              : {
                  phase: "failed",
                  detail: "请授权工作台连接设备并访问会话。",
                  needsAuthorization: true,
                }
          )
      })
      return () => {
        active = false
      }
    }
    const stop = connectWorkspaceDevice(user, machine, grant, (s, ch) => {
      if (s.needsAuthorization) {
        setIndex(undefined)
        try {
          sessionStorage.removeItem(sidebarCacheKey)
        } catch {
          /* 存储不可用。 */
        }
      }
      if (current.current !== ch) setArrivals([])
      current.current = ch
      setChannel(ch)
      setStatus(s)
    })
    return () => {
      current.current = undefined
      stop()
    }
  }, [user, machine, attempt])
  useEffect(() => {
    if (!channel) return
    const listing = refreshedRead(
      async () => {
        const started = notices.turns.version
        const reportsAt = channel.interactions.revision
        return { started, reportsAt, value: await directory(channel) }
      },
      ({ value, started, reportsAt }) => {
        channel.interactions.applyList(value.sessions, reportsAt)
        setIndex(value)
        try {
          const grant = restoreDeviceGrant(user)
          if (grant?.canReadSessions)
            sessionStorage.setItem(
              sidebarCacheKey,
              JSON.stringify({
                user,
                machine,
                expiresAt: grant.expiresAt,
                index: value,
              })
            )
        } catch {
          /* 写入失败不影响当前列表。 */
        }
        setBadges({
          ch: channel,
          ids: notices.turns.list(value.sessions, started),
        })
        setListError("")
      },
      (e) => setListError(reason(e)),
      1500
    )
    const off = channel.listen((method, id, params) => {
      if (method === "_monkeyai/session/state") {
        notices.turns.observe(id, params)
      }
      if (method === "_monkeyai/session/state" || method === "_monkeyai/session/request_cancelled") {
        listing.schedule()
      }
    })
    void listing.run()
    return () => {
      listing.stop()
      off()
    }
  }, [channel, revision, notices, user, machine])
  async function authorize() {
    setAuthorizing(true)
    try {
      location.assign(
        await beginDeviceAuthorization(user, {
          machineId: machine,
          name,
          sessionId: session || undefined,
          projectId: !session && project ? project : undefined,
        })
      )
    } catch (e) {
      setNotice(reason(e))
      setAuthorizing(false)
    }
  }
  const usable =
    !!channel?.canWrite &&
    !config?.pendingExpertSwitch &&
    (session || !destination || !!selectedProject) &&
    (!session || (ready?.ch === channel && ready.id === session))
  const attachmentIssue = !channel?.canWrite
    ? "需要会话控制授权。"
    : !channel.fileGrant
      ? "请通过「添加附件」授权上传文件。"
      : !channel.uploads
        ? "当前设备不支持附件上传。"
        : ""
  function addFiles(incoming: File[]) {
    if (lock.current || pending !== undefined) return
    if (attachmentIssue || !channel?.uploads) {
      setNotice(attachmentIssue)
      return
    }
    try {
      const next = [...(drafts.read(key).files || [])]
      for (const file of incoming) {
        validateFile(file, channel.uploads)
        const missing = next.findIndex(
          (f) => !f.file && f.name === file.name && f.size === file.size
        )
        if (missing >= 0) next[missing] = { ...next[missing], file }
        else
          next.push({
            id: crypto.randomUUID(),
            name: file.name,
            size: file.size,
            file,
          })
      }
      update({ files: next })
      setNotice("")
    } catch (e) {
      setNotice(reason(e))
    }
  }
  const validInput =
    (draft.trim() || (files.length && !quotes.length)) &&
    (!files.length || (!attachmentIssue && files.every((f) => f.file)))
  function awaitingChoice(ch: DeviceChannel, id: string) {
    return id && (ch.interactions.current(id) || ch.interactions.reported(id))
  }
  async function compact(fromDraft = false) {
    if (!channel || current.current !== channel || !liveReady || !usable || !session ||
        pending !== undefined || awaitingChoice(channel, session) || lock.current || configRequest.current) return
    if (liveReady.turn.status === "running" || (queueDispatch?.channel === channel && queueDispatch.session === session && queueDispatch.submitting)) {
      setNotice("任务执行中不能压缩上下文，请先停止。")
      return
    }
    lock.current = true
    setSubmission({ key, session, phase: "compacting" })
    setNotice("")
    try {
      const reply = await channel.request("_monkeyai/session/compact", { sessionId: session })
      if (current.current !== channel || !reply || typeof reply !== "object" || !("skipped" in reply) || typeof reply.skipped !== "boolean")
        throw new Error("未确认压缩结果，请核对会话记录。")
      if (fromDraft && drafts.read(key).text === draft) update({ text: "" })
      if (reply.skipped) setNotice("上下文未达到压缩阈值，无需压缩。")
      if ("context" in reply && reply.context && typeof reply.context === "object" && "used" in reply.context && "window" in reply.context) {
        const { used, window: size } = reply.context
        if (typeof used === "number" && typeof size === "number" && Number.isFinite(used) && Number.isFinite(size))
          setReady(prev => prev?.ch === channel && prev.id === session && prev.turn.modelState
            ? { ...prev, turn: { ...prev.turn, modelState: { ...prev.turn.modelState, context: { used, size } } } } : prev)
      }
    } catch (e) {
      setNotice(reason(e))
    } finally {
      lock.current = false
      setSubmission(undefined)
    }
  }
  async function send(selection?: import("@/lib/device-models").Selection) {
    if (
      !channel ||
      current.current !== channel ||
      awaitingChoice(channel, session) ||
      pending !== undefined ||
      quotes.length > quoteLimit ||
      !usable ||
      lock.current ||
      configRequest.current ||
      !validInput ||
      (!session && selectedProject?.missing)
    )
      return
    if (session && draft.trim() === "/compact" && !files.length) {
      if (quotes.length) setNotice("引用消息不能与内置命令一起发送。")
      else await compact(true)
      return
    }
    lock.current = true
    setSubmission({ key, session, phase: session ? "submitting" : "creating" })
    setNotice("")
    let id = session
    let target = key
    let queueAttempted = false
    let operationId: string | undefined
    const uploaded: UploadedFile[] = []
    try {
      if (!id) {
        id = await createSession(channel, selectedProject, newChoice, selection, folder)
        target = draftKey(user, machine, id, "")
        drafts.update(target, { text: draft, files })
        drafts.update(key, {
          text: "",
          files: undefined,
          destination: undefined,
          folder: undefined,
        })
        // 离开设备页后，迟到的建会话回执不能把用户导航回来。
        if (current.current === channel) select(id)
        refresh((n) => n + 1)
      }
      if (current.current !== channel) throw new Error("连接已变更。")
      operationId = crypto.randomUUID()
      const queue = queueDispatch?.channel === channel && queueDispatch.session === id ? queueDispatch : undefined
      const arrival = {
        channel, session: id, id: operationId, at: Date.now(),
        optimistic: !session || (liveReady?.turn.status !== "running" && !queue?.submitting && !queue?.hasMessages && !queue?.needsReview),
        preview: readQueueRow({ id: operationId, text: draft.trim(), quotes, attachments: files.map(({ name }) => ({ name })) }, {}),
      }
      setArrivals(prev => [...prev, arrival])
      for (const [i, entry] of files.entries()) {
        if (!channel.upload || !entry.file || current.current !== channel)
          throw new Error("附件来源或连接已变更。")
        const progress = (n: number) =>
          setSubmission({
            key: target,
            session: id,
            phase: i + 1 < files.length || n < entry.size ? "uploading" : "submitting",
            detail: `正在上传附件 ${i + 1}/${files.length} · ${entry.name} · ${entry.size ? Math.floor((n * 100) / entry.size) : 100}%`,
          })
        progress(0)
        uploaded.push(await channel.upload(id, entry.file, progress))
      }
      if (current.current !== channel) throw new Error("连接已变更。")
      if (awaitingChoice(channel, id)) throw new Error("请先处理会话中的授权或提问。")
      drafts.begin(target, draft, quotes, files, operationId)
      redraw((n) => n + 1)
      if (current.current !== channel) throw new Error("连接已变更。")
      queueAttempted = true
      setSubmission({ key: target, session: id, phase: "submitting" })
      const receiptSeq = await sendMessage(
        channel,
        id,
        draft.trim(),
        quotes,
        uploaded,
        operationId
      )
      if (current.current !== channel) throw new Error("连接已变更。")
      setArrivals(prev => prev.map(a => a.id === operationId ? { ...a, receiptSeq } : a))
      drafts.settle(target, true)
      for (const { uploadId } of uploaded)
        void channel
          .request("_monkeyai/uploads/cancel", { sessionId: id, uploadId })
          .catch(() => {})
      refresh((n) => n + 1)
    } catch (e) {
      if (operationId) setArrivals(prev => prev.filter(a => a.id !== operationId))
      if (queueAttempted) drafts.settle(target, false)
      else
        for (const { uploadId } of uploaded)
          void channel
            .request("_monkeyai/uploads/cancel", { sessionId: id, uploadId })
            .catch(() => {})
      setNotice(
        reason(e) +
          (files.length && id && !queueAttempted
            ? " 消息未发送，附件和草稿已保留。"
            : id
              ? " 请核对会话记录；不会自动重发。"
              : " 未确认会话是否创建，原文已保留。"), target
      )
    } finally {
      lock.current = false
      setSubmission(undefined)
    }
  }
  const title =
    selectedSession?.title ||
    (session ? "当前会话" : "新会话")
  const isMobile = useIsMobile()
  const focusAfterDrawer = useRef(false)
  const [focusRequest, focusComposer] = useState(0)
  const directoryCache = useRef<DeviceDirectorySnapshot | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [filesView, setFilesView] = useState<{ key: string; open: boolean; target?: FilePanelRequest }>({ key: "", open: false })
  const fileNavigation = useRef(0)
  const filesMounted = !!session && filesView.key === key && !!channel?.download
  const filesOpen = filesMounted && filesView.open
  const filesTrigger = useRef<HTMLButtonElement>(null)
  const taskMenu = useRef<{ open(): void }>(null)
  const background = liveReady && backgroundActivity(liveReady.runningTasks, selectedSession)
  function showFiles(target?: FilePanelRequest) {
    fileNavigation.current++
    setFilesView({ key, open: true, target })
  }
  function requireSource() {
    if (!channel || current.current !== channel || activePage.current.session !== session) throw new Error("会话已切换，请重新选择文件。")
  }
  const thumbnail = useCallback(async (file: ChatFile) => {
    if (!channel || current.current !== channel || activePage.current.session !== session) return
    const path = await resolveChatFile(channel, session, file)
    if (current.current !== channel || activePage.current.session !== session) return
    const image = await channel.request("_monkeyai/workspace/read", { sessionId: session, path })
    if (current.current === channel && activePage.current.session === session && image && typeof image === "object" && "kind" in image && image.kind === "image" && "imageUrl" in image && typeof image.imageUrl === "string" && /^data:image\/(?:png|jpeg|gif|webp|bmp|avif);base64,/i.test(image.imageUrl)) return image.imageUrl
  }, [channel, session])
  const fileActions: ChatFileActions | undefined = channel?.download ? {
    thumbnail,
    async open(file: ChatFile) {
      requireSource()
      const navigation = ++fileNavigation.current
      const path = await resolveChatFile(channel, session, file)
      requireSource()
      if (navigation === fileNavigation.current) showFiles({ path })
    },
    async download(file: ChatFile) {
      requireSource()
      const path = await resolveChatFile(channel, session, file)
      requireSource()
      const blob = await channel.download!(session, path)
      requireSource()
      saveDeviceBlob(blob, path)
    },
    showAll(files) { requireSource(); showFiles({ files }) },
  } : undefined
  function returnToChat() {
    fileNavigation.current++
    setFilesView(view => ({ ...view, open: false }))
    requestAnimationFrame(() => filesTrigger.current?.focus({ preventScroll: true }))
  }
  const { branding } = useBranding()
  function openProjectDialog(source: "sidebar" | "composer" | "folder") {
    if (!channel?.canWrite || current.current !== channel || sending || menuBusy) return
    setProjectDialog({ source, channel, key })
  }
  function startProjectDraft(id?: string) {
    focusAfterDrawer.current = isMobile
    select("", id)
    focusComposer((n) => n + 1)
  }
  const nav = (
    <DeviceNavigation
      remoteConnection={
        <SidebarRemoteConnection
          cache={directoryCache}
          user={user}
          machine={machine}
          name={name}
          platform={typeof state?.platform === "string" ? state.platform : ""}
          compact={!isMobile && collapsed}
          busy={sending || menuBusy}
        />
      }
      onNewSession={startProjectDraft}
      onCreateProject={() => openProjectDialog("sidebar")}
      compact={!isMobile && collapsed}
      onToggle={() => (isMobile ? setMenu(false) : setCollapsed((v) => !v))}
      completed={badges && badges.ch === channel ? badges.ids : undefined}
      projects={index?.projects || []}
      sessions={index?.sessions || []}
      loaded={!!index}
      connected={!!channel}
      writable={!!channel?.canWrite}
      canBrowseFolders={!!channel?.canBrowseFolders}
      menuBusy={menuBusy}
      onAction={act}
      onReadFolder={readFolder}
      onMenuError={setMenuError}
      busy={sending}
      session={session}
      project={project}
      error={[menuError, listError].filter(Boolean).join(" ")}
      notice={menuNotice}
      onRefresh={() => refresh((n) => n + 1)}
      onSelect={(id, p) => {
        if (id && id === session) {
          setMenu(false)
          return
        }
        select(id, p)
      }}
    />
  )
  const composer = (context?: ComposerTranscript) => (
    <DeviceComposer
      {...context}
      focusRequest={focusRequest}
      key={session}
      queueChannel={liveReady?.ch}
      arrivals={localArrivals}
      dispatch={queueDispatch}
      onDispatch={updateQueue}
      fileActions={fileActions}
      turn={liveReady?.turn}
      plan={liveReady?.plan}
      background={background && <button type="button" className="dc-composer-activity dc-background-trigger" aria-haspopup="dialog"
        aria-live="polite" title="查看正在跑的子代理与后台命令" onClick={() => taskMenu.current?.open()}>
        <span className="dc-activity-verb">{background.label}</span>
      </button>}
      session={session}
      project={destination}
      projectUnavailable={!!destination && (!selectedProject || selectedProject.missing)}
      workspaceControl={!session && <WorkspaceControl
        project={destination}
        folder={folder}
        projects={index?.projects ?? []}
        loading={!index && !listError}
        error={listError}
        disabled={sending}
        onProject={(id) => update({ destination: id, folder: undefined })}
        onCreate={channel?.canWrite && !menuBusy ? () => openProjectDialog("composer") : undefined}
        onPickFolder={channel?.canBrowseFolders && !menuBusy ? () => openProjectDialog("folder") : undefined}
      />}
      controlsChannel={session ? liveReady?.ch : channel}
      choice={session ? config : newChoice}
      knownExperts={Array.from(
        new Set(
          (index?.sessions ?? [])
            .map((s) => s.expertId)
            .filter((id) => id && id !== "monkeyai-design")
        )
      )}
      optionsDisabled={
        !channel?.canWrite || !!config?.pendingExpertSwitch ||
        sending ||
        (!!session && (!liveReady || revisionSeen === undefined))
      }
      configuring={configuring}
      onOption={(change) => void changeOption(change)}
      onModelConfirmed={(next) =>
        setReady((prior) =>
          prior &&
          prior.ch === channel &&
          prior.id === session &&
          (prior.config.revision ?? -1) <= next.revision
            ? {
                ...prior,
                config: { ...prior.config, revision: next.revision },
                turn: { ...prior.turn, modelState: next },
              }
            : prior
        )
      }
      sending={sending}
      submission={localAction?.phase !== "compacting" ? localAction?.phase : undefined}
      uploadDetail={localAction?.phase === "uploading" ? localAction.detail : undefined}
      compacting={localAction?.phase === "compacting"}
      onCompact={() => void compact()}
      expertSwitchPending={!!config?.pendingExpertSwitch}
      notice={notice}
      draft={draft}
      files={files}
      onFiles={addFiles}
      onRemoveFile={(id) => update({ files: files.filter((f) => f.id !== id) })}
      onAuthorizeFiles={
        channel?.canWrite && !channel.fileGrant && !authorizing
          ? () => void authorize()
          : undefined
      }
      attachmentIssue={attachmentIssue}
      editor={editor}
      quotes={quotes}
      quoteLimit={quoteLimit}
      onViewSource={viewSource}
      onRemoveQuote={(id) =>
        update({ quotes: quotes.filter((q) => q.messageId !== id) })
      }
      pending={sending ? undefined : pending}
      onDraft={(text) => update({ text })}
      onSend={(selection) => void send(selection)}
      disabled={
        configuring ||
        quotes.length > quoteLimit ||
        !validInput ||
        sending ||
        pending !== undefined ||
        !usable ||
        (!session && !!selectedProject?.missing)
      }
    />
  )
  return (
    <main className="dw-shell">
      {projectDialog && channel === projectDialog.channel && key === projectDialog.key && (
        <DeviceProjectDialog
          device={name}
          pickOnly={projectDialog.source === "folder"}
          initialFolder={selectedProject?.cwd ?? folder}
          read={readFolder}
          canBrowse={!!channel.canBrowseFolders}
          createFolder={channel.canCreateFolders ? async (path, folderName) => {
            if (current.current !== channel) throw new Error("设备连接已更换。")
            const created = await createDeviceFolder(channel, user, machine, path, folderName)
            if (current.current !== channel) throw new Error("设备连接已更换，请重新核对目录。")
            return created
          } : undefined}
          onClose={() => setProjectDialog(null)}
          onPick={(cwd) => {
            const match = index?.projects.find((p) => p.cwd === cwd)
            update({ destination: match?.id ?? "", folder: match ? undefined : cwd })
          }}
          onCreate={async (name, cwd) => {
            if (current.current !== channel || !channel.canWrite) throw new Error("设备连接已更换。")
            const created = await createDeviceProject(channel, name, cwd)
            if (current.current !== channel) throw new Error("设备连接已更换，请重新核对项目列表。")
            setIndex((prev) => ({
              projects: [...(prev?.projects ?? []).filter((p) => p.id !== created.id), created],
              sessions: prev?.sessions ?? [],
            }))
            refresh((n) => n + 1)
            return created.id
          }}
          onCreated={(id) => {
            if (activePage.current.session !== session || activePage.current.project !== project) return
            if (projectDialog.source === "sidebar") startProjectDraft(id)
            else update({ destination: id, folder: undefined })
          }}
        />
      )}
      <div className="dw-body" data-files-open={filesOpen || undefined}>
        {!isMobile && (
          <aside className="dw-rail" data-compact={collapsed || undefined}>
            {nav}
          </aside>
        )}
        {isMobile && (
          <Sheet
            open={menu}
            onOpenChange={(open) => {
              if (open) focusAfterDrawer.current = false
              setMenu(open)
            }}
          >
            <SheetTrigger
              render={
                <Button variant="ghost" size="icon" aria-label="项目和会话" />
              }
            >
              <HugeiconsIcon
                icon={SidebarLeftIcon}
                size={16}
                strokeWidth={2}
                aria-hidden="true"
              />
            </SheetTrigger>
            <SheetContent
              side="left"
              className="gap-0"
              showCloseButton={false}
              finalFocus={() =>
                focusAfterDrawer.current ? (editor.current ?? true) : true
              }
            >
              <SheetTitle className="sr-only">项目和会话</SheetTitle>
              {nav}
            </SheetContent>
          </Sheet>
        )}
        <section className="dw-main" aria-label="会话工作区">
          <QueueRecovery
            drafts={drafts}
            user={user}
            machine={machine}
            channel={channel}
            open={select}
            changed={() => redraw((n) => n + 1)}
            submitting={submission?.phase !== "compacting" ? submission?.session : undefined}
          />
          {(status.phase === "failed" || (channel && !channel.canWrite)) && (
            <div className="dw-banner" role="status">
              <span>
                {channel
                  ? "当前为只读访问。你可以阅读会话，授权后可发送任务。"
                  : status.detail}
              </span>
              {status.needsAuthorization || (channel && !channel.canWrite) ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={authorizing || sending}
                  onClick={() => void authorize()}
                >
                  授权访问会话
                </Button>
              ) : (
                status.phase === "failed" &&
                validMachineId(machine) && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setStatus(starting)
                      retry((n) => n + 1)
                    }}
                  >
                    重新连接
                  </Button>
                )
              )}
            </div>
          )}
          {session ? (
            <>
              <header className="dw-chat-header">
                <MessageSquare size={16} />
                <h2 title={title}>{title}</h2>
                {background && <DeviceBackgroundMenu key={session} ref={taskMenu} activity={background} />}
                {channel?.download && (
                  <Button ref={filesTrigger} variant="ghost" size="sm" className={background ? undefined : "ml-auto"} aria-expanded={filesOpen}
                    title="工作区文件" onClick={() => showFiles(filesView.key === key ? filesView.target : undefined)}>
                    <HugeiconsIcon icon={Folder01Icon} size={15} aria-hidden="true" />文件
                  </Button>
                )}
              </header>
              <DeviceConversation
                arrivals={localArrivals}
                onSettled={settleArrivals}
                uploadDetail={localAction?.phase === "uploading" ? localAction.detail : undefined}
                queueDispatch={queueDispatch}
                onViewSource={viewSource}
                fileActions={fileActions}
                renderComposer={composer}
                cwd={selectedSession?.cwd}
                onTrust={config?.mode && config.mode !== "bypassPermissions" ? () => changeOption({ mode: "bypassPermissions" }, true) : undefined}
                trustDisabled={configuring || sending || revisionSeen === undefined}
                transcript={transcript}
                onQuote={
                  channel?.canWrite &&
                  quoteLimit > 0 &&
                  pending === undefined &&
                  !sending
                    ? addQuote
                    : undefined
                }
                key={session}
                session={session}
                channel={channel}
                onReady={onReady}
                onReuse={
                  channel?.canWrite && !sending && pending === undefined
                    ? (text) => {
                        if (lock.current) return
                        update({
                          text: draft.trim()
                            ? draft.trimEnd() + "\n" + text
                            : text,
                        })
                        const input = editor.current
                        input?.focus({ preventScroll: true })
                        requestAnimationFrame(() => {
                          if (input && document.activeElement === input)
                            input.setSelectionRange(
                              input.value.length,
                              input.value.length
                            )
                        })
                      }
                    : undefined
                }
              />
            </>
          ) : (
            <div className="dw-home">
              <div className="dw-home-inner">
                <h2>
                  <BrandLogo alt="" />
                  <span>{branding.product_name}</span>
                </h2>
                <p>
                  {selectedProject
                    ? "工作区：" + selectedProject.name
                    : "有什么任务要交给这台设备？"}
                </p>
                {composer()}
              </div>
            </div>
          )}
        </section>
        {filesMounted && channel?.download && (
          <DeviceFilesPanel key={key} session={session} channel={channel}
            target={filesView.target} onTarget={showFiles} fileActions={fileActions}
            open={filesOpen} download={channel.download} onReturnToChat={returnToChat} />
        )}
      </div>
    </main>
  )
}
