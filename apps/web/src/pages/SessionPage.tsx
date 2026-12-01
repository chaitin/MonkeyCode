/**
 * [INPUT]: 同会话多段引用的独立标签、完整提交与失败备份、原文导航与返回阅读位置、同任务专家切换、窗口设备目标、主/子会话文件和浏览器打开回调、会话投影、按类型统计的后台活动与共享活动行可见条件、设计画布、工作区面板和账号设置；将默认关闭的摘要开关及全局反馈弹窗入口注入主、子会话转录视图。
 * [OUTPUT]: 按提交语言生成合成请求，原样携带所选节点和模式。即时登记受控首次展示，关闭或新输入使异步准备失效；提供 SessionPage，批注修改交回原网页编辑框而不导航；会话标题旁提供带明确归属及当前对话搜索入口的工具菜单，关闭对话在对话栏右上角，所有工具通过 WorkspaceToolsPortal 接入壳层，SessionTools 在启用设计能力时保持普通工具挂载，挂载后回收创建交接以免旧页误回首页；运行中空输入回车按队列顺序逐条插队，已暂停或在途条目不参与；首条消息提交完成前禁用新发送与配置，继续展示上传进度；创建交接沿用实时投影，首条提交快于路由时也不重复读取历史，重开与重连仍刷新；注入交付文件预览回调，设计工作区共用多面板状态，文件入口恢复原文件或目录视图，普通工具开关不改变对话停靠位置，查看更多产物在对话右侧以窄列居中打开同款卡片；页面不再持有分栏和尺寸偏好；组合消息流与独立修订确认卡片、任务、队列和输入；普通任务生成的图片留在对话里，不再自动打开文件预览；文稿流程不改聊天草稿，提供媒体工程及 PPT 排版修复入口，同步浏览器可见状态，并在输入框实时展示将随消息发送的画布内容选区。叉掉某一容器时从选区移除；若它因分组被选中，则改为选中同组其余成员，不删除容器。 目标创建和控制保留在同一会话。
 * 按发送时的语言保存设计偏好文字，资源引用保留目录身份。
 * [POS]: 对话与媒体模型共用分类菜单，上下文用量与压缩也交给它，任务执行中只看不改；输入 /compact 与弹窗里的压缩共用同一动作。会话页面组合层；执行专家切换不卸载任务画布，设计专家实际写画布时每轮只自动展开一次，设计问答门禁仅约束设计执行器；画布输入框直连媒体生成，进度由画布容器呈现，只在失败时补原因且不回放到已切走的会话，聊天输入框交给 Agent。设计专家的风格和设计系统入口不依赖任务类型。设计偏好消息携带原任务说明的绝对位置，切换工作区后仍读取原资源，不按 ID 拼目录。 未协商通过的远程设计仅展示历史、审批与文件并可切回通用；普通执行保留输入，即使任务有画布也不查询本机设计服务；复用附件保留文件身份。
 * 消息复用与方向键召回共用正文、附件转换；显式编辑重发另携带原消息引用。仅最新区间且无待提交输入时提供已加载的输入历史。
 * 偏好入口、系统写回和消息附加共用同一启用条件；未定设计类型仍携带选择，切回普通专家后停止写回及附加。
 * 输入框上方提示已选专家被删除，确认状态按账号和会话隔离；保留原专家菜单，切换仍遵守运行与待确认状态的门禁。
 * 首次读取期间保留 chat-page 和页头，不插入加载文案；运行记录在页头按需展开，不占用正文宽度。
 * 资源总数与菜单共用 useCapabilitySelection。会话就绪且配置锁定时，五类菜单均可查看，提示按当前轮次或配置操作区分。
 * 风格等待由保存选择直接完成，不补发排队或插队消息；没有等待工具时保留正常续发。
 * 原文引用下划线同时跟随草稿、队列与已发送消息；不改原文或选区。
 * 聊天与产物区共用同款卡片和菜单，只向当前输入框追加正文或设备附件，不覆盖草稿或自动发送。
 * 输入框和页头共用任务清单的有效性。补读期间按最新摘要展示后台类型。
 * 专家切换与恢复失败时，按当前设备目录展示必需连接器的名称和设置入口。离开会话即撤下通知并丢弃迟到错误。
 * 空输入补充本轮失败时先刷新队列，再由输入框提示；队列不可读时隐藏此快捷键。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { connect, supportsBrowserAnnotations, supportsFileSelections, supportsMessageQuotes } from '@/services/acp'
import { MessageQuoteCard, MessageQuoteControls, type MessageQuoteControlsHandle } from '@/features/sessions/MessageQuote'
import { QuoteRecovery, type QuoteRecoveryHandle } from '@/features/sessions/QuoteRecovery'
import { FileSelectionAction } from '@/features/workspace/FileSelectionAction'
import { messageQuotes, type MessageQuote, type SourceSelection } from '@monkeyai/protocol'
import { useDesignAvailable } from '@/services/design/availability'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useParams } from 'react-router'
import { queueAttachments } from '@/services/acp/uploads'
import { toast } from 'sonner'
import { Button } from '@monkeyai/ui/components/button'
import { Empty, EmptyDescription, EmptyHeader } from '@monkeyai/ui/components/empty'
import { useSessions, type ViewMessage } from '@/features/sessions/store'
import { sendPptxRepairBatch } from '@/features/sessions/pptx-layout-repair'
import { useSettings, type ModelListing } from '@/features/settings/store'
import { SessionControls } from '@/widgets/session-controls/SessionControls'
import { SessionSkillDrafts } from '@/features/sessions/SessionSkillDrafts'
import { SkillImportDialog } from '@/pages/settings/sections/SkillImportDialog'
import { SessionHeader } from '@/features/sessions/SessionHeader'
import { WorkbenchToolButtons } from '@/features/workspace/WorkbenchPanels'
import { ConversationCapabilities } from '@/widgets/capabilities/ConversationCapabilities'
import { useCapabilitySelection } from '@/widgets/capabilities/useCapabilitySelection'
import { ExpertChip, ExpertDeletedNotice } from '@/widgets/capabilities/ExpertChip'
import { usePrepareSkillCommand } from '@/widgets/capabilities/usePrepareSkillCommand'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { useFeedbackDialog } from '@/features/feedback/dialog-store'
import { ConversationComposer, type ComposerHandle } from '@/features/sessions/ConversationComposer'
import { DeliverableCard } from '@/features/sessions/DeliverableCards'
import { composerMediaKind } from '@/features/sessions/useMediaModels'
import { designResourceCopy, designPreferenceText } from '@/features/sessions/design-resource-copy'
import { DesignResourcePicker, DesignStyleSuggestions, styleContextForPrimary } from '@/features/sessions/DesignResourcePicker'
import { DesignNextStep } from '@/features/sessions/DesignNextStep'
import type { DesignCatalogItem } from '@monkeyai/protocol'
import { sessionDraftKey } from '@/features/sessions/drafts'
import { finishSessionCreation, hasSessionCreation } from '@/features/sessions/creation'
import { ConversationOutline } from '@/features/sessions/ConversationOutline'
import { PendingMessages } from '@/features/sessions/PendingMessages'
import { useSessionSkillCommands } from '@/widgets/capabilities/useSessionSkillCommands'
import { useAuth } from '@/entities/account/store'
import { useProjects } from '@/features/projects/store'
import { PageHeader } from '@/shared/layout/PageHeader'
import { DisconnectedBanner } from '@/features/sessions/DisconnectedBanner'
import { TaskProgress } from '@/shared/ui/TaskProgress'
import { ToolProgressSummary } from '@/features/sessions/ToolProgressSummary'
import { hasReplyActivity } from '@/features/sessions/reply-activity'
import { BackgroundActivity } from '@/features/sessions/BackgroundActivity'
import { SubagentDialog } from '@/features/sessions/SubagentDialog'
import { TranscriptView } from '@/features/sessions/TranscriptView'
import { DesignProductionQuestion } from '@/pages/DesignProductionQuestion'
import { assistantRequestsStyle, styleCardVisible, styleQuestionOf } from '@/features/sessions/style-card'
import { hasPendingStyleChoice, isDesignExecutor, sessionTaskActivity } from '@/features/sessions/session-status'
import { localGoesInChat, localSubmission, submissionUpload, userInputHistory, userMessageDraft } from '@/features/sessions/transcript'
import { designPreferencesKey, designTaskFilePath, saveDesignPreferences, withDesignPreferences } from '@/features/sessions/initial-design-preferences'
import { useContextPanel } from '@/features/workspace/useContextPanel'
import { useDeliverablePresentation } from './useDeliverablePresentation'
import { DesignCanvas } from '@/features/design-canvas/DesignCanvas'
import { canvasSelectedContentNodes, canvasSelectionWithoutContentNode } from '@/features/design-canvas/canvas-groups'
import { previewableArtifacts, supportsBrowserPreview } from '@/features/design-canvas/browser-preview'
import { useDesignCanvas } from '@/entities/design-canvas/store'
import { agentHtmlNodeIds, agentWritesCanvas } from '@/entities/design-canvas/activity'
import { WorkspaceChatClose, WorkspaceToolsPortal } from '@/features/workspace/SessionWorkspace'
import { SessionTools } from '@/pages/SessionTools'
import { notifyError } from '@/shared/notify-error'
import { errorMessage, expertConnectorFailure, friendlyError } from '@/shared/errors'
import { searchWorkspaceFiles } from '@/entities/workspace-search/search'
import { host, windowTarget } from '@/services/host'

// Zustand 的快照必须保持引用稳定，包括配置尚未加载或断线清空后的空列表。
const EMPTY_MODELS: ModelListing[] = []

// 会话页只做组装：消息流是 store 里的投影；发送/停止/审批/答题都经 store 走 ACP。
// 工作区面板由这里接给头部和成果摘要，sessions 与 workspace 两个 feature 互不 import。
// 对话大纲导航轨浮在消息流左侧，在正文容器里找消息行做跳转与跟随。
export function SessionPage({scheduledConversation = false, runHistory}: {scheduledConversation?: boolean; runHistory?: ReactNode} = {}) {
  const { t, i18n } = useTranslation()
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const skillMode = new URLSearchParams(location.search).get('compose')==='skill'
  useEffect(() => { finishSessionCreation(id) }, [id])
  const settingsDialog = useSettingsDialog()
  const connectors = useLocalizedConfig()?.server?.connectors
  const showFeedback = useFeedbackDialog((s) => s.show)
  const accountId = useAuth((s) => s.account?.id)
  // 生成进度由画布容器自己显示；页面只在失败时补一条原因，切走的会话或账号不再收到迟到提示。
  const generationScope = `${accountId}:${id}`
  const visit = useMemo(() => Symbol(generationScope), [generationScope])
  const activeVisit = useRef<symbol | null>(visit)
  const expertToast = useRef<string | number | null>(null)
  useLayoutEffect(() => {
    activeVisit.current = visit
    return () => {
      activeVisit.current = null
      if (expertToast.current !== null) toast.dismiss(expertToast.current)
      expertToast.current = null
    }
  }, [visit])
  const storedView = useSessions((s) => s.views[id])
  const designAvailable = useDesignAvailable()
  const designUnavailable = windowTarget()?.transport === 'relay' && !designAvailable
  const view = useMemo(() => storedView && designUnavailable && !isDesignExecutor(storedView)
    ? { ...storedView, design: undefined, designPending: false }
    : storedView, [storedView, designUnavailable])
  const project = useProjects((s) => s.projects.find((project) => project.id === view?.projectId))
  const summary = useSessions((s) => s.sessions.find((x) => x.id === id))
  const { tasks, tasksDeferred } = view ?? {}
  const { agentsRunning, processesRunning } = summary ?? {}
  const taskActivity = useMemo(() => sessionTaskActivity({ tasks: tasks ?? [], tasksDeferred }, { agentsRunning, processesRunning }),
    [tasks, tasksDeferred, agentsRunning, processesRunning])
  const connected = useSessions((s) => s.ready)
  // 清理前捕获本次交接；首条回执可能早于路由，重连则重新判断。
  const entry = useRef<{ id: string; connected: boolean; creating: boolean } | null>(null)
  if (!entry.current || entry.current.id !== id || entry.current.connected !== connected) {
    entry.current = { id, connected, creating: hasSessionCreation(id) }
  }
  const creationHandoff = entry.current.creating
  const lastOpenedScope = useRef<string | null>(null)
  const ready = connected && !view?.initializing
  const skillCommands = useSessionSkillCommands(id, ready && Boolean(view), view?.expertId)
  const { total: resourceCount } = useCapabilitySelection({ sessionId: id, expertId: view?.expertId, configurationRevision: view?.configurationRevision })
  const canvasSelection = useDesignCanvas((s) => s.selected[id])
  const canvasDocument = useDesignCanvas((s) => s.documents[id])
  const open = useSessions((s) => s.open)
  const acknowledge = useSessions((s) => s.acknowledge)
  const showSubagentList = useSessions((s) => s.showSubagentList)
  const send = useSessions((s) => s.send)
  const designStyleDecision = useSessions((s) => s.designStyleDecision)
  const designSystemSet = useSessions((s) => s.designSystemSet)
  const answerQuestion = useSessions((s) => s.answerQuestion)
  const dismissQuestion = useSessions((s) => s.dismissQuestion)
  const queue = useSessions((s) => s.queue)
  const cancel = useSessions((s) => s.cancel)
  const setExpert = useSessions((s) => s.setExpert)
  const recoverExpert = useSessions((s) => s.recoverExpert)
  const setMode = useSessions((s) => s.setMode)
  const setModel = useSessions((s) => s.setModel)
  const setThinking = useSessions((s) => s.setThinking)
  const compact = useSessions((s) => s.compact)
  const allModels = useSettings((s) => s.config?.models.all ?? EMPTY_MODELS)
  const summariesEnabled = useSettings((s) => s.config?.display.tool_use_summaries ?? false)
  // 目录里还有生图这类模型，交给别的模式用；发消息只能选对话模型。过滤放在 selector 外，快照要稳定
  const loadConfig = useSettings((s) => s.load)
  const hasConfig = useSettings((s) => s.config !== null)
  const prepareSkillCommand = usePrepareSkillCommand({ sessionId: id })
  const workspace = useContextPanel()
  useDeliverablePresentation(id, accountId, workspace.openWorkspaceFile, workspace.openBrowser)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<ComposerHandle>(null)
  const skillEntry = useRef('')
  useEffect(() => {
    if (!skillMode || !ready || !view || !composerRef.current || skillEntry.current === location.key) return
    if (view.ask || view.question || view.pendingExpertSwitch) return
    const scope = typeof location.state?.skillScope === 'string' ? location.state.skillScope : ''
    composerRef.current.insertMessage(scope ? [t('skillDraft.expense', { scope }), t('skillDraft.draftOnly')].join(' ') : t('skillDraft.fromChat'), [])
    skillEntry.current = location.key
    const q = new URLSearchParams(location.search); q.delete('compose')
    void navigate({pathname:location.pathname,search:q.toString()},{replace:true})
    composerRef.current.focus()
  }, [skillMode, ready, view, location, navigate, t])
  const [skillImport,setSkillImport]=useState<{scope:symbol;path:string}|null>(null)
  const quoteRecovery = useRef<QuoteRecoveryHandle>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [style, setStyle] = useState<DesignCatalogItem | null>(null)
  const [designSystem, setDesignSystem] = useState<DesignCatalogItem | null>(null)
  const [styleExplicit, setStyleExplicit] = useState(false)
  const [systemExplicit, setSystemExplicit] = useState(false)
  const [styleSkipped, setStyleSkipped] = useState(false)
  const preferencesKey = designPreferencesKey(accountId, id)
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(preferencesKey) ?? '{}') as { style?: DesignCatalogItem | null; designSystem?: DesignCatalogItem | null; skipped?: boolean }
      setStyle(saved.style ?? null)
      setDesignSystem(saved.designSystem ?? null)
      setStyleExplicit(Object.hasOwn(saved, 'style'))
      setSystemExplicit(Object.hasOwn(saved, 'designSystem'))
      setStyleSkipped(Boolean(saved.skipped))
    } catch { setStyle(null); setDesignSystem(null); setStyleExplicit(false); setSystemExplicit(false); setStyleSkipped(false) }
  }, [preferencesKey])
  const savePreferences = (nextStyle: DesignCatalogItem | null, nextSystem: DesignCatalogItem | null, skipped: boolean, changed: 'style' | 'system') => {
    setStyle(nextStyle)
    setDesignSystem(nextSystem)
    if (changed === 'style') setStyleExplicit(true)
    else setSystemExplicit(true)
    setStyleSkipped(skipped)
    const saved = {
      ...(changed === 'style' || styleExplicit ? { style: nextStyle } : {}),
      ...(changed === 'system' || systemExplicit ? { designSystem: nextSystem } : {}),
      skipped,
    }
    try { saveDesignPreferences(localStorage, accountId, id, saved) } catch { /* Storage may be unavailable. */ }
  }
  useLayoutEffect(() => {
    if (view) workspace.restore(Boolean(view.design))
  }, [id, workspace.restore, Boolean(view), Boolean(view?.design)])
  // 复用保留执行设备文件身份，发送时由原 runtime 复制；画布附件仍跟随画布对象。
  const quoteControls = useRef<MessageQuoteControlsHandle>(null)
  const viewQuoteSource = useCallback((quote: MessageQuote) => quoteControls.current?.viewSource(quote), [])
  const quoteMessage = useCallback((quote: MessageQuote) => { void composerRef.current?.quoteMessage(quote) }, [])
  const quotesAvailable = ready && supportsMessageQuotes()
  const addSelection = useCallback((s: SourceSelection) => composerRef.current?.addFileSelection(s) ?? false, [])
  const addToChat = useCallback((text: string, files: FileAttachment[]) => { composerRef.current?.insertMessage(text, files) }, [])
  const browserAnnotations = ready ? { available: supportsBrowserAnnotations(), find: (id: string) => composerRef.current?.findAnnotation(id), save: (file: FileAttachment) => composerRef.current?.insertAnnotation(file) ?? false, remove: (ids: string[]) => composerRef.current?.removeAnnotations(ids) ?? false, send: (ids: string[]) => composerRef.current?.sendAnnotations(ids) ?? Promise.resolve(false) } : undefined
  const renderDeliverable = useCallback<NonNullable<ComponentProps<typeof SessionTools>['renderDeliverable']>>((item, origin) =>
    <DeliverableCard item={item} sessionId={origin.sessionId} cwd={origin.cwd} onOpenFile={workspace.openWorkspaceFile} onOpenBrowser={workspace.openBrowser} onAddToChat={ready ? addToChat : undefined} />,
  [workspace.openWorkspaceFile, workspace.openBrowser, ready, addToChat])
  const resending = useRef(false)
  const resendMessage = useCallback(async (message: ViewMessage) => {
    if (!id || resending.current || message.origin?.type !== 'steer' || message.origin.state !== 'deferred') return
    const quotes = messageQuotes(message)
    resending.current = true
    try {
      // 只取这条历史输入，不混入用户正在写的草稿或当前画布选区。
      const files = message.parts.flatMap(p => p.type === 'file' && !p.canvasNodeId && !p.fileSelection ? [{ name: p.name, uri: p.uri, fileRef: p.fileRef, browserAnnotation: p.browserAnnotation }] : [])
      const nodes = message.parts.flatMap(p => p.type === 'canvas_node' ? [{ id: p.id, title: p.title, nodeType: p.nodeType }] : [])
      const selections = message.parts.flatMap(p => p.type === 'file' && p.fileSelection ? [p.fileSelection] : [])
      const text = message.parts.flatMap(p => p.type === 'text' ? [p.text] : []).join('\n\n')
      await send(id, text, files, nodes, undefined, [...quotes], selections)
    } catch (error) { toast.error(errorMessage(error)) }
    finally { resending.current = false }
  }, [id, send])
  const reuseMessage = useCallback((message: ViewMessage) => {
    const { text, files } = userMessageDraft(message)
    composerRef.current?.insertMessage(text, files, messageQuotes(message))
  }, [])

  useEffect(() => {
    if (ready && !hasConfig) void loadConfig()
  }, [ready, hasConfig, loadConfig])

  useEffect(() => {
    if (!connected || !id) return
    setLoadError(null)
    // 创建交接已有实时投影；首条提交解锁输入框不等于重新进入会话，不能再插入一次历史加载。
    if (creationHandoff || useSessions.getState().views[id]?.initializing) return
    // 进入会话就算看过：完成、出错、中断的圆点在这里清掉，不依赖窗口焦点；待处理的请求要回答后才清
    const enterLatest = lastOpenedScope.current !== generationScope
    lastOpenedScope.current = generationScope
    open(id, enterLatest).then(() => acknowledge(id)).catch((err: Error) => setLoadError(err.message))
    void queue({ sessionId: id, action: 'get' }).catch(() => {})
  }, [connected, id, generationScope, creationHandoff, open, acknowledge, queue])

  useEffect(() => {
    if (host.platform === 'ohos' || windowTarget()?.transport === 'relay' || view?.design || !workspace.scope.accountId || !workspace.scope.sessionId) return
    const visible = workspace.panels.includes('browser') && workspace.view.browserBackend === 'embedded'
    void host.browser.reportBuiltinVisibility?.(workspace.scope, visible).catch(() => {})
  }, [view?.design, workspace.scope, workspace.panels, workspace.view.browserBackend])
  useEffect(() => {
    if (host.platform === 'ohos' || windowTarget()?.transport === 'relay' || view?.design) return
    return host.browser.onBuiltinVisibility?.(target => {
      if (target.accountId !== workspace.scope.accountId || target.sessionId !== workspace.scope.sessionId) return
      if (target.visible) workspace.showBrowser('embedded')
      else if (workspace.panels.includes('browser') && workspace.view.browserBackend === 'embedded') workspace.closeTool('browser')
    })
  }, [view?.design, workspace.scope, workspace.panels, workspace.view.browserBackend, workspace.showBrowser, workspace.closeTool])

  const agentBusyNodes = useMemo(() => view?.status === 'running' && view.design
    ? agentHtmlNodeIds(canvasDocument?.nodes ?? [], view.toolCalls, view.cwd, view.design.localDesignPath)
    : [], [canvasDocument, view?.toolCalls, view?.status, view?.cwd, view?.design])
  useLayoutEffect(() => {
    useDesignCanvas.getState().setAgentBusyNodes(id, agentBusyNodes)
    return () => useDesignCanvas.getState().setAgentBusyNodes(id, [])
  }, [id, agentBusyNodes])

  const canvasRevealTurns = useRef(new Map<string, { turn: string; revealed: boolean }>())
  const lastUserMessageIndex = view?.messages.reduce((last, message, index) => message.role === 'user' ? index : last, -1) ?? -1
  const canvasTurn = view?.messages[lastUserMessageIndex]?.id ?? view?.executionId
  const writesCanvas = useMemo(() => {
    if (!view?.design || !isDesignExecutor(view) || designUnavailable) return false
    const ids = new Set(view.messages.slice(lastUserMessageIndex + 1).flatMap(message =>
      message.parts.flatMap(part => part.type === 'tool_call' ? [part.toolCallId] : [])))
    const calls = Object.fromEntries(Object.entries(view.toolCalls).filter(([id, call]) => ids.has(id) || Boolean(call.parentToolCallId && ids.has(call.parentToolCallId))))
    return agentWritesCanvas(canvasDocument?.nodes ?? [], calls, view.cwd, view.design.localDesignPath)
  }, [view, designUnavailable, lastUserMessageIndex, canvasDocument])
  useEffect(() => {
    if (!view?.design || !isDesignExecutor(view) || designUnavailable || view.newerCursor !== null || !canvasTurn) return
    let tracked = canvasRevealTurns.current.get(generationScope)
    if (!tracked || tracked.turn !== canvasTurn) {
      if (view.status !== 'running') return
      tracked = { turn: canvasTurn, revealed: false }
      canvasRevealTurns.current.set(generationScope, tracked)
    }
    if (tracked.revealed || !writesCanvas) return
    // 即使画布已打开也消耗本轮机会，之后用户关闭或切换表面时不抢回来。
    tracked.revealed = true
    if (!workspace.panels.includes('canvas')) workspace.showTool('canvas')
  }, [view, designUnavailable, canvasTurn, generationScope, writesCanvas, workspace.panels, workspace.showTool])

  if (!view) {
    return (
      <div className="chat-page flex h-full flex-col">
        <PageHeader title={t('nav.newSession')} sidebarTrigger={false} right={runHistory} />
        <div className="chat-body"><div className="chat-main">{(loadError || (!scheduledConversation && ready && !summary)) && <Empty className="flex-1">
          <EmptyHeader>
            <EmptyDescription>{t('session.notFound')}</EmptyDescription>
          </EmptyHeader>
        </Empty>}</div></div>
      </div>
    )
  }

  const sessionTitle = view.title || (view.isDefaultWorkspace ? '' : view.cwd.split(/[\\/]/).filter(Boolean).pop()) || t('nav.newSession')
  const tools = <WorkbenchToolButtons key={JSON.stringify(workspace.scope)} scope={workspace.scope} sessionTitle={sessionTitle}
    panels={workspace.panels} layout={workspace.layout} onSearch={() => useSessions.getState().openSearch(view.id)} onOpen={workspace.showTool} onClose={workspace.closeTool} onLayoutChange={workspace.setLayout} />
  // 没有运行记录时保持工具菜单本身的引用，不额外包一层 fragment。
  const headerTools = runHistory ? <>{runHistory}{tools}</> : tools
  const creationPreview = Boolean(view.initializing || creationHandoff) && view.olderCursor === null && !view.messages.some(m => m.role === 'user')
  const running = view.status === 'running' || Boolean(view.queue?.submittingId)
  // 空输入回车插队：输入框按队列顺序挑一条，这里只负责转成 store 的 sendNow。
  // 这里在 view 的提前返回之后，不能挂 useCallback 之类的新钩子，否则钩子数量会随会话加载而变。
  const sendQueued = async (queueMessageId: string) => {
    try { await queue({ sessionId: id, action: 'sendNow', id: queueMessageId }) }
    catch (error) {
      // 先取回实际队列。输入框收到失败后才释放这次按键对应的消息。
      await queue({ sessionId: id, action: 'get' }).catch(() => {})
      throw error
    }
  }
  const readOnlyReason = view.status === 'running' ? 'replyInProgress'
    : view.configuring ? 'applyingSettings'
    : view.queue?.submittingId || view.compacting || view.sending || view.submission || view.pendingExpertSwitch || view.ask || view.question ? 'busySettings'
    : undefined
  const expertDisabled = !ready || Boolean(readOnlyReason)
  function reportExpertFailure(error: unknown) {
    if (activeVisit.current !== visit) return
    const connector = expertConnectorFailure(errorMessage(error), t, connectors)
    if (connector) {
      expertToast.current = toast.error(connector.message, {
        id: `expert-switch:${generationScope}`,
        action: { label: connector.action, onClick: () => { if (activeVisit.current === visit) settingsDialog.show(connector.section) } },
      })
    } else {
      toast.error(friendlyError(error, t))
    }
  }
  if (designUnavailable && isDesignExecutor(view)) {
    // 显示副本省略设计目录信息，避免历史组件触发模板或画布能力查询。
    const historyView = { ...view, design: undefined }
    return <div className="chat-page flex h-full flex-col">
      <SessionHeader session={view} taskDetailsPending={!taskActivity.counts} projectName={project?.name} tools={headerTools} closeAction={<WorkspaceChatClose />} sidebarTrigger={false} />
      <DisconnectedBanner />
      <div className="chat-column flex items-center gap-2 px-4 py-3">
        <p role="status" className="text-sm text-muted-foreground">{t(view.pendingExpertSwitch ? 'session.expertSwitchPending' : 'design.remoteHistoryOnly')}</p>
        <Button size="xs" variant="outline" disabled={view.pendingExpertSwitch ? !ready || Boolean(view.configuring) : expertDisabled} onClick={() => void (view.pendingExpertSwitch ? recoverExpert(view.id) : setExpert(view.id, '')).catch(reportExpertFailure)}>{t(view.pendingExpertSwitch ? 'session.retry' : 'capabilities.experts.useGeneral')}</Button>
      </div>
      <div ref={transcriptRef} className="chat-body"><div className="chat-main">
        <TranscriptView view={historyView} summariesEnabled={summariesEnabled} onOpenFile={workspace.openFile} onOpenWorkspaceFile={workspace.openWorkspaceFile} onOpenBrowser={workspace.openBrowser} onOpenFeedback={showFeedback} />
      </div></div>
      <SubagentDialog summariesEnabled={summariesEnabled} onOpenFile={workspace.openFile} onOpenWorkspaceFile={workspace.openWorkspaceFile} onOpenBrowser={workspace.openBrowser} onOpenFeedback={showFeedback} />
      <WorkspaceToolsPortal key="tools">
        <SessionTools key={JSON.stringify(workspace.scope)} sessionId={view.id} scope={workspace.scope} cwd={view.cwd} files={view.files} navigation={workspace.view.navigation} renderDeliverable={renderDeliverable}
          panels={workspace.panels} onOpenPanel={workspace.showTool} onReplacePanel={workspace.replaceTool} onClosePanel={workspace.closeTool} />
      </WorkspaceToolsPortal>
    </div>
  }

  const designExecutor = view.expertId === 'monkeyai-design'
  const designPreferencesEnabled = isDesignExecutor(view) && Boolean(view.design)
  const isPrototype = designExecutor && view.design?.designType === 'prototype'
  // 会话类型决定默认形态，画布上真实的页序决定当前是不是一份演示文稿。
  // 通用工作区里按页序建出来的页面需要同一套分页导航、预览与导出。
  const isDeck = view.design?.designType === 'slide_deck' || (canvasDocument?.nodes.some(node => node.type === 'html' && node.slideIndex !== undefined) ?? false)
  // 浏览器是画布产物的统一预览器：已提交 HTML 和非空图片都可打开，不依赖会话类型。
  const browserPreviewArtifacts = previewableArtifacts(canvasDocument?.nodes)
  const showsBrowserPreview = supportsBrowserPreview(view.design?.designType, browserPreviewArtifacts)
  const usesStyleCard = designExecutor && (view.design?.designType === 'prototype' || view.design?.designType === 'slide_deck')
  const currentTurnMessages = view.messages.slice(lastUserMessageIndex + 1)
  const assistantRequestedStyle = currentTurnMessages.some(message => message.role === 'assistant'
    && message.parts.some(part => part.type === 'text' && assistantRequestsStyle(part.text)))
  // 工具状态和消息挂载可能在重连、分页或实时事件中先后到达；活动门禁必须以全局工具投影为准。
  const selectedEmptyHtml = !style && !styleSkipped && !view.design?.styleRef && !view.design?.styleDecision
    && (canvasSelection?.nodeIds ?? []).some(nodeId => canvasDocument?.nodes.some(node => node.id === nodeId && node.type === 'html' && node.empty))
  const styleGateToolWaiting = hasPendingStyleChoice(view.toolCalls, selectedEmptyHtml)
  const styleChoiceToolWaiting = Object.values(view.toolCalls ?? {}).some(tool => ['pending', 'in_progress'].includes(tool.status)
    && (tool.name?.endsWith('design_await_style_choice') || (selectedEmptyHtml && tool.name?.endsWith('canvas_get_selection'))))
  const styleQuestion = styleQuestionOf(view)
  const showStyleCard = designExecutor && styleCardVisible(view, {
    submitting: Boolean(view.queue?.submittingId),
    styleChosen: Boolean(style),
    styleSkipped,
    hasHtmlNodes: canvasDocument?.nodes.some(node => node.type === 'html' && !node.empty) ?? false,
    assistantRequestedStyle,
    styleGateWaiting: styleGateToolWaiting,
  })
  // 风格卡片是 ask-user-question 的视觉化呈现；出现时当前轮必须等待选择，不能继续发送普通消息。
  const awaitingUserChoice = Boolean(view.ask || view.question || showStyleCard)
  const switchExpert = (expertId: string) => { void setExpert(view.id, expertId).catch(reportExpertFailure) }
  const activity =
    view.ask
      ? 'awaitingApproval'
      : awaitingUserChoice
        ? 'awaitingInput'
        : view.queue?.submittingId
          ? view.queue.preparing ? 'preparing' : 'submitting'
          : view.submission
            ? submissionUpload(view.submission) ? 'uploading' : 'submitting'
            : view.status === 'error'
            ? 'error'
            : running
              ? 'running'
              : view.compacting
                ? 'compacting'
                : view.status === 'interrupted'
                  ? 'interrupted'
                  : undefined
  const initialRequest = view.messages.find(message => message.role === 'user')?.parts.filter(part => part.type === 'text').map(part => part.text).join(' ') ?? ''
  const recordStyleDecision = async (decision: 'selected' | 'skipped', styleRef?: DesignCatalogItem['ref']) => {
    try {
      await designStyleDecision(view.id, decision, styleRef)
      return true
    } catch (error) {
      // 旧运行时只接受网页原型；演示文稿仍要把风格说明发给设计专家，不能停在 Invalid params
      const reason = errorMessage(error)
      if (view.design?.designType !== 'slide_deck' || (reason !== 'not_a_prototype_session' && reason !== 'Invalid params' && reason !== 'RequestError: Invalid params')) throw error
      return false
    }
  }
  const chooseCardStyle = (item: DesignCatalogItem | null) => {
    if (!item) return
    void (async () => {
      const copy = designResourceCopy(item, i18n.language)
      const message = t(view.design?.designType === 'slide_deck' ? 'design.preference.selectedDeck' : 'design.preference.selected', copy)
      const selection = t('design.preference.style', copy)
      const recorded = await recordStyleDecision('selected', item.ref)
      savePreferences(item, designSystem, true, 'style')
      if (styleQuestion) {
        await answerQuestion(view.id, [{ header: styleQuestion.header, question: styleQuestion.question, selected: [selection], custom: true }])
      } else if (!recorded || !styleChoiceToolWaiting) {
        // 保存会先唤醒工具，沿用点击时的等待状态，避免完成通知抢先到达后补发消息。
        await send(view.id, message, [])
      }
    })().catch(notifyError)
  }
  // 输入 /compact 和模型弹窗里的「压缩」共用：压缩记录经 session/update 进入消息流；低于阈值时引擎不改历史，只提示。
  const compactContext = async () => {
    const result = await compact(view.id)
    if (result?.skipped) toast.info(t('session.compaction.skipped'))
  }
  const submitMessage = async (text: string, files: FileAttachment[], quote?: MessageQuote | MessageQuote[], selections?: SourceSelection[]) => {
    const content = withDesignPreferences(text, designPreferencesEnabled, t('design.preference.header'),
      designPreferenceText(style, i18n.language, t), designPreferenceText(designSystem, i18n.language, t),
      view.design ? t('design.preference.location', { path: designTaskFilePath(view.cwd, view.design.localDesignPath), workspace: view.cwd }) : '')
    if (view.design) await useDesignCanvas.getState().syncSelection(view.id)
    const canvas = useDesignCanvas.getState()
    const selected = canvasSelectedContentNodes(canvas.documents[view.id]?.nodes ?? [], canvas.selected[view.id]?.nodeIds ?? []).map(node => ({
      id: node.id, title: node.title?.trim() || (node.type === 'image' ? t('canvasSession.image') : node.type === 'video' ? t('canvasSession.video') : node.type === 'audio' ? t('canvasSession.audio') : t('canvasSession.text')), nodeType: node.type,
    }))
    if (usesStyleCard && style && view.design?.styleRef?.id !== style.ref.id) await designStyleDecision(view.id, 'selected', style.ref)
    else if (usesStyleCard && styleExplicit && !style && view.design?.styleRef) await designStyleDecision(view.id, 'skipped')
    else if (isPrototype && styleSkipped && !view.design?.styleDecision) await designStyleDecision(view.id, 'skipped')
    if (designPreferencesEnabled && systemExplicit && view.design?.designSystemRef?.id !== designSystem?.ref.id) await designSystemSet(view.id, designSystem?.ref)
    const input: Parameters<typeof send> = [view.id, content, files, view.design ? selected : undefined]
    if (quote) input[5] = quote
    if (selections?.length) input[6] = selections
    await send(...input)
  }
  // 普通运行状态交给回复末尾；空槽抑制输入框重复文案，停止按钮独立保留，计划与等待提示优先。
  const activitySlot = !running && taskActivity.status
    ? <BackgroundActivity status={taskActivity.status} counts={taskActivity.counts} onClick={() => showSubagentList(true)} />
    : view.plan.length > 0
      ? <TaskProgress plan={view.plan} running={running} activity={activity} />
      : (activity === 'running' && hasReplyActivity(view)) || (view.newerCursor === null && view.queue?.inputStage)
        ? <></>
        : view.toolProgress
          ? <ToolProgressSummary progress={view.toolProgress} running={running} activity={activity} />
          : undefined
  const conversation = <>
    <DisconnectedBanner />
    {view.pendingExpertSwitch && <div className="chat-column flex items-center gap-2 py-2 text-sm" role="status">
      <span>{t('session.expertSwitchPending')}</span>
      <Button size="xs" variant="outline" disabled={!ready || view.configuring} onClick={() => void recoverExpert(view.id).catch(reportExpertFailure)}>{t('session.retry')}</Button>
    </div>}
    <MessageQuoteControls key={accountId + ":" + view.id} ref={quoteControls} container={transcriptRef} sessionId={view.id} messages={view.messages} draftKey={sessionDraftKey(accountId, view.id)} queuedMessages={view.queue?.messages} onQuote={quotesAvailable ? quoteMessage : undefined} />
    <div ref={transcriptRef} className="chat-body">
      <ConversationOutline sessionId={view.id} transcriptRef={transcriptRef} />
      <div className="chat-main">
        <TranscriptView view={view} summariesEnabled={summariesEnabled} onOpenFile={workspace.openFile} onOpenWorkspaceFile={workspace.openWorkspaceFile} onOpenBrowser={workspace.openBrowser} onOpenFeedback={showFeedback} onReuseMessage={reuseMessage} onResendMessage={ready && !awaitingUserChoice && !view.sending && !view.pendingExpertSwitch && !view.queue?.dispatchingId ? resendMessage : undefined} onAddToChat={ready ? addToChat : undefined} onQuoteMessage={quotesAvailable ? quoteMessage : undefined} onViewQuoteSource={quotesAvailable ? viewQuoteSource : undefined} renderQuestionCard={view.design ? props => <DesignProductionQuestion {...props} sessionId={view.id} designPath={view.design!.localDesignPath} /> : undefined} />
        {showStyleCard && <div className="chat-column shrink-0"><div className="design-style-card" role="group" data-interaction="question" aria-label={t('design.styleCard.ariaLabel')}>
          <strong>{t(view.design?.designType === 'slide_deck' ? 'design.styleCard.deckTitle' : 'design.styleCard.title')}</strong><span>{t(view.design?.designType === 'slide_deck' ? 'design.styleCard.deckHint' : 'design.styleCard.hint')}</span>
          <DesignStyleSuggestions request={initialRequest} designType={view.design?.designType === 'slide_deck' ? 'slide_deck' : 'prototype'} onSelect={chooseCardStyle} />
          <div className="design-style-card-actions">
            <button type="button" onClick={() => { void (async () => {
              const message = t('design.preference.skipped')
              const recorded = await recordStyleDecision('skipped')
              savePreferences(null, designSystem, true, 'style')
              if (styleQuestion) dismissQuestion(view.id)
              else if (!recorded || !styleChoiceToolWaiting) await send(view.id, message, [])
            })().catch(notifyError) }}>{t('design.styleCard.skip')}</button>
          </div>
        </div></div>}

          <div className="chat-column shrink-0 pb-4 pt-2">
            <SessionSkillDrafts key={generationScope} session={view.id} account={accountId??''} cwd={view.cwd} files={view.files} onPrompt={text=>{composerRef.current?.insertMessage(text,[]);composerRef.current?.focus()}} onImport={path=>setSkillImport({scope:visit,path})}/>
            {skillImport?.scope===visit && <SkillImportDialog paths={[skillImport.path]} onCreated={()=>setSkillImport(null)} onClose={()=>setSkillImport(null)}/>}
            {isPrototype && !running && (canvasDocument?.nodes.some(node => node.type === 'html') ?? false) && <DesignNextStep
              disabled={!ready}
              onSelect={prompt => { composerRef.current?.setText(prompt); composerRef.current?.focus() }}
            />}
            <ExpertDeletedNotice key={`${accountId}:${view.id}`} expertId={view.expertId} />
            <QuoteRecovery key={sessionDraftKey(accountId, view.id)} ref={quoteRecovery} draftKey={sessionDraftKey(accountId, view.id)} sessionId={view.id}
              disabled={!quotesAvailable || awaitingUserChoice} onRestore={draft => composerRef.current?.restoreQuoteDraft(draft) ?? false} />
            <ConversationComposer
              ref={composerRef}
              fileSelectionsAvailable={supportsFileSelections()}
              annotationsAvailable={supportsBrowserAnnotations()}
              onAnnotationEdit={workspace.editAnnotation}
              prepareQuoteSend={draft => quoteRecovery.current!.prepare(draft)}
              appearance={view.design ? 'canvas' : 'default'}
              selectedCanvasNodes={view.design && canvasSelection?.nodeIds.length ? canvasSelectedContentNodes(canvasDocument?.nodes ?? [], canvasSelection?.nodeIds ?? []).map(node => ({ id: node.id, title: node.title?.trim() || node.id, ...(node.type === 'text' && node.content.trim() ? { preview: node.content.replace(/\s+/g, ' ').trim().slice(0, 160) } : {}) })) : undefined}
              onDismissCanvasNode={nodeId => {
                const canvas = useDesignCanvas.getState()
                const next = canvasSelectionWithoutContentNode(canvas.documents[id]?.nodes ?? [], canvas.selected[id], nodeId)
                canvas.select(id, next.nodeIds, next.focusedNodeId)
              }}
              queueEditingIds={view.queue?.editingIds}
              queueEventSeq={view.queueSeq}
              designControls={designPreferencesEnabled && view.design ? <>
                <DesignResourcePicker resource="style" compact context={styleContextForPrimary(view.design.designType)} selected={styleExplicit ? style : style ?? (view.design.styleRef ? { ref: view.design.styleRef, name: view.design.styleRef.id, description: '' } : null)} disabled={!ready || running || awaitingUserChoice} onSelect={item => { void (async () => { await recordStyleDecision(item ? 'selected' : 'skipped', item?.ref); savePreferences(item, designSystem, !item, 'style') })().catch(notifyError) }} />
                <DesignResourcePicker resource="design-system" compact selected={systemExplicit ? designSystem : designSystem ?? (view.design.designSystemRef ? { ref: view.design.designSystemRef, name: view.design.designSystemRef.id, description: '' } : null)} disabled={!ready || running || awaitingUserChoice} onSelect={item => { void (async () => { await designSystemSet(view.id, item?.ref); savePreferences(style, item, styleSkipped, 'system') })().catch(notifyError) }} />
              </> : undefined}
              pendingSlot={<PendingMessages key={view.id} sessionId={view.id} queue={view.queue} creationPreview={creationPreview} directId={view.pendingArrival?.id} local={localGoesInChat(view, creationPreview) ? undefined : localSubmission(view)} error={view.queueError} disabled={!ready} running={running} onAction={queue} onOpenWorkspaceFile={workspace.openWorkspaceFile} onEdit={message => composerRef.current?.editQueuedMessage(message)} onViewQuoteSource={quotesAvailable ? viewQuoteSource : undefined} />}
              queue={view.queue}
              onSendQueued={view.queueError ? undefined : sendQueued}
              draftKey={sessionDraftKey(accountId, view.id)}
              sessionId={view.id}
              goalControl={{ available: Boolean(view.goalModeAvailable) && view.mode !== 'plan', executing: Boolean(view.goal?.is_current && view.goal.status === 'active' && view.goal.current_execution_id && view.goal.current_execution_id === view.executionId), goal: view.goal, onAction: (action, objective) => useSessions.getState().goalAction(view.id, action, objective) }}
              inputHistory={userInputHistory(view)}
              quotesAvailable={quotesAvailable}
              multipleQuotesAvailable={ready && supportsMessageQuotes(2)}
              quoteFilesAvailable={ready && supportsMessageQuotes(1, true)}
              checkQuoteVersions={async quotes => {
                const agent = await connect()
                const { issues } = await agent.request<{ issues: {messageId:string; index:number; name:string; status:'changed'|'unverified'; sha256:string}[] }>('_monkeyai/session/quote-files/check', {sessionId:view.id, quotes})
                return issues
              }}
              quoteControl={(quote, remove, removeFile) => <MessageQuoteCard compact quote={quote} onRemove={remove} onRemoveFile={removeFile} onViewSource={quotesAvailable ? viewQuoteSource : undefined} />}
              running={running}
              activity={activity}
              activitySlot={activitySlot}
              disabled={!ready || awaitingUserChoice || Boolean(view.pendingExpertSwitch)}
              controlsDisabled={!ready || Boolean(view.pendingExpertSwitch)}
              configuring={view.configuring}
              mode={view.mode}
              onModeChange={(mode) => setMode(view.id, mode)}
              searchFiles={(query, signal) => searchWorkspaceFiles({ sessionId: view.id }, query, signal)}
              onAnnotationsChange={annotations => { void host.browser.syncAnnotations?.(workspace.view.annotationBrowser?.target ?? (workspace.view.navigation?.file?.origin ? { ...workspace.scope, sessionId: workspace.view.navigation.file.origin.sessionId } : workspace.scope), annotations).catch(() => {}) }}
              onSubmit={(text, files, options) => options?.goal ? useSessions.getState().goalAction(view.id, 'create', text) : submitMessage(text, files, options?.quotes ?? options?.quote, options?.fileSelections)}
              onBeginQueuedEdit={async (id, editId) => {
                if (useAuth.getState().account?.id !== accountId) throw new Error('Account changed')


                await queue({ sessionId: view.id, action: 'beginEdit', id, editId })
                const current = useSessions.getState().views[view.id]?.queue?.messages.find(message => message.id === id)
                if (!current) throw new Error(t('session.queue.editUnavailable'))
                return current
              }}
              onCancelQueuedEdit={async (id, editId) => {
                if (useAuth.getState().account?.id !== accountId) return
                await queue({ sessionId: view.id, action: 'endEdit', id, editId })
              }}
              onSaveQueuedMessage={async (id, text, files, keepAttachments, editId, quote) => {
                if (useAuth.getState().account?.id !== accountId) throw new Error('Account changed')
                try {
                  await queue({ sessionId: view.id, action: 'beginEdit', id, editId })
                  await queue({ sessionId: view.id, action: 'update', id, editId, text, keepAttachments, attachments: queueAttachments(files), ...(quote !== undefined ? Array.isArray(quote) ? { quotes: quote } : { quote } : {}) })
                }
                catch (error) { void queue({ sessionId: view.id, action: 'get' }).catch(() => {}); throw error }
              }}
              onCancel={() => cancel(view.id)}
              onCompact={compactContext}
              skillCommands={skillCommands}
              onPrepareSkill={prepareSkillCommand}
              skillsLoading={!hasConfig}
              resourceCount={resourceCount}
              capabilityControl={(closeMenu, useSkill) => <ConversationCapabilities key={view.id} sessionId={view.id} expertId={view.expertId} configurationRevision={view.configurationRevision} disabled={!ready} readOnlyReason={readOnlyReason} onCloseMenu={closeMenu} onUseSkill={useSkill}
                onManage={settingsDialog.show} onExpertChange={switchExpert} />}
              expertControl={<ExpertChip sessionId={view.id} expertId={view.expertId} configurationRevision={view.configurationRevision} disabled={expertDisabled} onSelect={switchExpert} onManage={settingsDialog.show} />}
              modelControl={
                <SessionControls
                  key={view.id}
                  models={allModels}
                  media={{ sessionId: view.id, kind: composerMediaKind(view.design?.designType) }}
                  modelId={view.model}
                  thinking={view.thinking}
                  disabled={!ready}
                  viewOnly={running || view.configuring}
                  context={view.context}
                  onCompact={compactContext}
                  onModelChange={(model, thinking) => setModel(view.id, model, thinking)}
                  onThinkingChange={(thinking) => setThinking(view.id, thinking)}
                />
              }
            />
          </div>
      </div>
      <SubagentDialog summariesEnabled={summariesEnabled} onOpenFile={workspace.openFile} onOpenWorkspaceFile={workspace.openWorkspaceFile} onOpenBrowser={workspace.openBrowser} onOpenFeedback={showFeedback} />
    </div>
  </>

  const sessionHeader = <SessionHeader session={view} taskDetailsPending={!taskActivity.counts} awaitingInput={showStyleCard} projectName={project?.name ?? (view.projectId ? t('projects.title') : undefined)}
    tools={headerTools} closeAction={<WorkspaceChatClose />} sidebarTrigger={false} />

  return (
    <div className="chat-page flex h-full flex-col">
      {sessionHeader}{conversation}
      <WorkspaceToolsPortal key="tools">
        <FileSelectionAction.Provider value={ready && supportsFileSelections() && !awaitingUserChoice && !view.pendingExpertSwitch ? addSelection : undefined}>
        <SessionTools annotation={browserAnnotations} key={JSON.stringify(workspace.scope)} design={Boolean(view.design)} cwd={view.cwd} files={view.files} canvasDisabled={expertDisabled} onEnableCanvas={async () => { try { await setExpert(view.id, 'monkeyai-design') } catch (error) { throw new Error(errorMessage(error)) } }} sessionId={view.id} scope={workspace.scope} navigation={workspace.view.navigation} renderDeliverable={renderDeliverable}
          deck={isDeck} panels={workspace.panels} onOpenPanel={workspace.showTool} onReplacePanel={workspace.replaceTool} onClosePanel={workspace.closeTool}
          preview={view.design && showsBrowserPreview ? {
            designPath: view.design.localDesignPath,
            nodes: browserPreviewArtifacts,
            focusedNodeId: canvasSelection?.focusedNodeId,
            revision: canvasDocument?.updatedAt,
            deck: isDeck,
          } : undefined}>
          {view.design && <DesignCanvas sessionId={view.id} onOpenDeliveryPreview={path => workspace.openWorkspaceFile(path, { mode: 'preview', label: t('canvasSession.preview') })} onOpenMediaProject={nodeId => { void navigate(`/sessions/${encodeURIComponent(view.id)}/media-projects/${encodeURIComponent(nodeId)}`) }} cwd={view.cwd} designPath={view.design.localDesignPath} models={allModels} designType={view.design.designType} agentRunning={running} onOpenSettings={settingsDialog.show} onOpenFeedback={showFeedback} textWorkflowDisabled={!ready || awaitingUserChoice || running || Boolean(view.sending)} productionRequestDisabled={!ready || Boolean(view.sending) || Boolean(view.queue?.submittingId)} onSendProductionRequest={async prompt => {
            const current = useSessions.getState(), session = current.views[view.id]
            if (!current.ready || !session || session.sending || session.queue?.submittingId) throw new Error(t('canvasSession.notReady'))
            if (session.queue?.messages.some(message => message.text === prompt)) return
            const id = crypto.randomUUID()
            await current.queue({ sessionId: view.id, action: 'add', id, text: prompt })
            try { await useSessions.getState().queue({ sessionId: view.id, action: 'sendNow', id }) }
            catch (error) { throw new Error(t('canvasSession.queued', { reason: errorMessage(error) }), { cause: error }) }
          }} onPptxRepairBatch={(prompt, signal) => sendPptxRepairBatch(view.id, prompt, signal)} onSendTextPrompt={async prompt => {
            const current = useSessions.getState()
            const session = current.views[view.id]
            if (!current.ready || !session || session.status === 'running' || session.sending || session.queue?.submittingId || session.ask || session.question || awaitingUserChoice) throw new Error(t('canvasSession.busy'))
            await submitMessage(prompt, [])
          }} allowComposition={view.design.designType !== 'prototype' && view.design.designType !== 'slide_deck'} onComposeSelection={view.design.designType === 'prototype' || view.design.designType === 'slide_deck' ? undefined : async ({ nodeIds, primaryNodeId, compositeMode }) => {
            const args = { node_id: primaryNodeId, include_node_ids: nodeIds.filter(id => id !== primaryNodeId), layout_mode: compositeMode }
            const instruction = t('canvasAssets.composite.request', { capture: 'canvas_capture_preview', update: 'canvas_update_node' })
            await send(view.id, `${instruction}\n${JSON.stringify(args)}`, [])
          }} onRegenerateImage={async (node, prompt, parameters) => {
            try {
              await useDesignCanvas.getState().generate(view.id, { kind: 'image', nodeId: node.id, prompt, ...(parameters.model ? { model: parameters.model } : {}), parameters: { aspect_ratio: parameters.aspectRatio, quality: parameters.quality, count: 1 } })
            } catch (error) {
              if (activeVisit.current === visit) toast.error(errorMessage(error))
              throw error
            }
          }} onRegenerateVideo={async (node, prompt, parameters, generation) => {
            try {
              if (!parameters.model || !generation) throw new Error(t('canvasSession.videoSetup'))
              await useDesignCanvas.getState().generate(view.id, {
                kind: 'video', nodeId: node.id, prompt, model: parameters.model, mode: generation.mode,
                references: generation.references.map(reference => ({ role: reference.role, source_path: reference.sourcePath, ...(reference.startSeconds === undefined ? {} : { start_seconds: reference.startSeconds }), ...(reference.requireAudio === undefined ? {} : { require_audio: reference.requireAudio }) })),
                parameters: { ...(parameters.aspectRatio === undefined ? {} : { aspect_ratio: parameters.aspectRatio }), ...(parameters.resolution === undefined ? {} : { resolution: parameters.resolution }), ...(parameters.durationSeconds === undefined ? {} : { duration_seconds: parameters.durationSeconds }), ...(parameters.generateAudio === undefined ? {} : { generate_audio: parameters.generateAudio }), ...(parameters.seed === undefined ? {} : { seed: parameters.seed }) },
              })
            } catch (error) {
              if (activeVisit.current === visit) toast.error(errorMessage(error))
              throw error
            }
          }} />}
        </SessionTools>
        </FileSelectionAction.Provider>
      </WorkspaceToolsPortal>
    </div>
  )
}
