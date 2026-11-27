/**
 * [INPUT]: 依赖成果菜单的草稿追加回调、多段引用卡片与整条引用动作、会话投影、分页状态、共享滚动活动监听、活动行可见条件、交互卡片、连接与会话模式、文件和浏览器打开回调、页面传入的反馈回调、摘要开关与本机 Markdown 展示偏好。
 * [OUTPUT]: 历史浏览时以轻提示引导用户主动回到待回答或审批区，不抢滚动；回复尾部仅显示明确交付，普通改动保留工作区；本机新发送按队列身份跨占位与回执单次弹入，创建页已完成的首条入场不补播，历史不重播；入队而未发送即撤下动画快照，插队等待和正式补充指令均原位显示，不弹入；导出复用的本机用户气泡供创建页显示；展示消息、本地提交与上传进度、交互和运行提示；首条上传与提交占位保留日期分隔，避免创建交接时气泡跳动；切换会话优先显示已有历史，后台刷新不阻塞；初始定位交接两帧，当前视口的正文不再是占位后整块淡入，不展示切换加载提示，首条创建交接无论是否已经提交均直接显示，后续分页和流式更新不重播；按任务停止时间展示用户手动停止分隔提示；提供正文与工具后台历史搜索、选择结果后的目标工具展开、等待目标高度及网格展开过渡结束、工具视口扩高落地后，先揭示工具列表内的命中再按实际选段定位，引用按可见阅读区垂直居中并受滚动边界限制，选段与整条引用定位仅让对应正文的细虚线闪烁两次后恢复常驻划线、避开搜索浮层且起点受限时将浮层停靠底部的按需定位与可随异步正文更新并跨独立节点树的多段文字高亮；消费消息定位或主动发送的贴底请求，发送时按队列身份预留可被回复填满的下方空间，使新气泡靠上但不贴顶；输入区增高或折叠时仅在原本贴底状态下同步最新位置，手动展开详情时退出贴底，结束时间随文档流自然移动；正文滚动条空闲 600ms 后隐藏；用户气泡按偏好排版标题、加粗和代码，目标发起消息在气泡上方显示图标与目标简名，长正文交给 UserMessageBubble 折叠；附件、图片、引用与画布产物在同一等宽网格中显示，模板和设计偏好仍作独立标签；保留历史和状态读取重试入口；普通回到最新仅显示圆形向下箭头，待处理交互显示文字轻提示，保留读屏名称。 活动行只取未结束的助手回复，准备阶段不复用历史正文；收到助手结束时间后默认折叠最终答复之前的过程，补充指令前的分段不冒充整轮结束。
 * [POS]: 会话转录视图；同轮生成图片、视频分别汇总到本轮最后一条已加载的助手消息，分页补页不向上跳动，媒体组换锚点或重挂时分别保留当前选择，且不混入其他轮次；正文与复制共用工具投影以识别最终答复，每条消息将外层过程的展开状态同步给页脚；压缩记录不带气泡和页脚，只有历史兼容提醒的记录不占行，审批仅断线禁用；正文可选择复制，操作与元信息禁选；每行独立订阅消息、当前会话任务与清单任务名称，名称优先取全会话投影并随迟到记录同步，不依赖当前历史页，正文保留文件验证与打开入口。
 * 已确认的模型切换在原位置单独显示前后名称，不生成助手回复或用时。延迟读取步骤的入口沿用历史标题，点击时才加载。限长历史预览在淡入前按角色排版。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useDesignMedia } from './design-resource-media'
import { createContext, Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { observeScrollActivity } from '@/shared/scroll-activity'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { StickToBottom, useStickToBottomContext } from 'use-stick-to-bottom'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowDown02Icon, File01Icon, Layers01Icon } from '@hugeicons/core-free-icons'
import { messageQuotes, isImageFile, type MessageQuote, type DesignCatalogItem, type MessagePart, type SessionFileChange } from '@monkeyai/protocol'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Empty, EmptyDescription, EmptyHeader } from '@monkeyai/ui/components/empty'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import type { SourceSelection } from '@monkeyai/protocol'
import { FileSelectionCard } from './FileSelectionCard'
import { CodeSnippet } from '@/shared/ui/CodeSnippet'
import { splitLegacyFileSelections } from './legacy-file-selections'
import '@/shared/ui/attachment-card.css'
import { BrowserAnnotationAttachment } from '@/entities/image-preview/BrowserAnnotationAttachment'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import type { FileOpenMode } from '@/entities/session-file/ChangedFileList'
import { friendlyError } from '@/shared/errors'
import { formatBytes } from '@/shared/bytes'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import type { ComposerHandle } from './composer-types'
import { ToolRecordReadingContext, ToolSearchContext } from '@/entities/tool-call/ToolSearchContext'
import { sessionTaskSubjects } from './task-subjects'
import { useServerLabels } from '@/entities/tool-call/server-labels'
import { useSessions, type SessionView, type ViewMessage, type ViewToolCall } from './store'
import { AssistantMessage, AssistantTextPreview } from './AssistantMessage'
import { activityViewportSettled } from './ActivityViewport'
import { useMessageFiles } from './useMessageFiles'
import { ConversationSearch } from './ConversationSearch'
import { searchRanges, watchSearchText } from './conversation-search'
import { selectedSearchRanges } from './conversation-search-text'
import { PermissionCard, QuestionCard, type QuestionCardProps, type QuestionDetailsRenderer } from './InteractionCards'
import { ContinuationNotice } from './ContinuationNotice'
import { noticesByMessage, taskStopNotices } from './task-stop-notices'
import { CompactionNotice } from './CompactionNotice'
import { ErrorNotice } from './ErrorNotice'
import { AssistantMessageBoundary } from './AssistantMessageBoundary'
import { MessageQuoteCard, messageQuote } from './MessageQuote'
import { UserMessageBubble } from './UserMessageBubble'
import { animateMessageArrival } from './message-arrival'
import { useSendScrollSpace } from './useSendScrollSpace'
import type { ToolReadingPosition } from './types'
import { GoalIcon } from './GoalPanel'
import { MessageActivity, MessageDateSeparator, MessageFooter, messageDay } from './MessageMetadata'
import { hasReplyActivity, replyActivity } from './reply-activity'
import { DeliverableCards } from './DeliverableCards'
import { messageDeliveries } from './deliverables'
import { isPendingImageGeneration, turnImageGroups } from './generated-image'
import { turnVideoGroups } from './generated-video'
import { localGoesInChat, localSubmission, submissionUpload, submittingMessage, userMessageBody, visibleUserParts } from './transcript'
import { browserDisplay } from './browser-mentions'
import { mentionSegments } from './mention-query'
import { parseUserMarkdown, type UserMarkdownInline } from './user-markdown'
import { usePrefs } from '@/shared/prefs/store'
import { pendingSteers, steerWaitReason } from './steer-wait'
import { hasSessionCreation } from './creation'

// 消息流。每条消息是一个 memo 过的行，只订阅自己的消息对象和用到的工具卡片；
// 流式期间一个 chunk 只让正在生成的那条重渲染，其它行的 props 和订阅结果都不变。
// 历史是一段连续区间：滚到顶部附近自动往前拼一页，滚到底部附近自动往后拼一页，用户看不到分页。
// 往前拼接时以一条新旧都有的消息为锚，把它在视口里的位置补回去；离开最新位置时底部浮出"回到最新"。

const NO_TOOLS: Record<string, ViewToolCall> = {}
const NO_IMAGES: readonly ViewToolCall[] = []
const NO_VIDEOS: readonly ViewToolCall[] = []
const PreviewExpandedContext = createContext<Set<string> | null>(null)
/** 哨兵离视口这么近就开始拼接下一页 */
const PREFETCH_PX = 240
/** 跳转后消息顶部离容器边缘的空隙 */
const JUMP_OFFSET_PX = 12
/** 在底部停满这么久才算读完这一轮；挡住"路过底部"与点开瞬间的自动贴底。 */
const READ_DWELL_MS = 500

/** 只有系统注记的一条记录：展示压缩和错误，不展示气泡和空的复制按钮。历史兼容提醒不展示。 */
const isSystemRecord = (message: ViewMessage) => message.parts.length > 0 && message.parts.every((part) => part.type === 'compaction' || part.type === 'error' || part.type === 'history_notice')
const visibleSystemParts = (message: ViewMessage) => message.parts.filter((part) => part.type === 'compaction' || part.type === 'error')

/** 一条消息用到的工具卡片子集；浅比较后，无关工具的更新不会触发这条消息重渲染 */
export function pickToolCalls(toolCalls: Record<string, ViewToolCall>, parts: ViewMessage['parts']): Record<string, ViewToolCall> {
  let picked: Record<string, ViewToolCall> | null = null
  for (const part of parts) {
    if (part.type !== 'tool_call' || !toolCalls[part.toolCallId]) continue
    picked ??= {}
    picked[part.toolCallId] = toolCalls[part.toolCallId]
  }
  return picked ?? NO_TOOLS
}

const escapeId = (id: string) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id)
const MARKDOWN_PLACEHOLDER = '.markdown > .markstream-react > .node-slot > .node-placeholder'

function viewportHasMarkdownPlaceholder(scroller: HTMLElement) {
  const viewport = scroller.getBoundingClientRect()
  const pending = scroller.querySelectorAll(MARKDOWN_PLACEHOLDER)
  // 默认切到列表底部，从后往前找；隐藏区内和屏外的占位都不阻塞首屏。
  for (let i = pending.length - 1; i >= 0; i--) {
    const rect = pending[i]!.getBoundingClientRect()
    if (rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom) return true
  }
  return false
}
const rowOf = (scroller: HTMLElement, id: string) => scroller.querySelector<HTMLElement>(`[data-message-id="${escapeId(id)}"]`)

function toolReadingPosition(scroller: HTMLElement, lastRead?: string): ToolReadingPosition | undefined {
  const bounds = scroller.getBoundingClientRect()
  const openByMessage = new Map<string, string[]>()
  let anchor: ToolReadingPosition['anchor']
  let bestTop = Infinity
  for (const tool of scroller.querySelectorAll<HTMLElement>('[data-reading-tool][data-viewport-expanded]')) {
    const viewport = tool.closest<HTMLElement>('.execution-viewport')
    const messageId = tool.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
    if (!viewport || !messageId || tool.closest('[hidden], .completed-reply-history[data-closed]')) continue
    const ids = openByMessage.get(messageId) ?? []
    for (let node: HTMLElement | null = tool; node; node = node.parentElement?.closest('[data-reading-tool]') ?? null) {
      if (!ids.includes(node.dataset.readingTool!)) ids.push(node.dataset.readingTool!)
    }
    openByMessage.set(messageId, ids)
    const inner = viewport.getBoundingClientRect(), rect = tool.getBoundingClientRect()
    const visibleTop = Math.max(rect.top, inner.top, bounds.top)
    if (visibleTop >= Math.min(rect.bottom, inner.bottom, bounds.bottom)) continue
    // 先选最近操作过且仍可见的调用；没有明确操作时，按屏幕上最先可读的位置选。
    const priority = tool.dataset.readingTool === lastRead ? -Infinity : visibleTop
    if (priority > bestTop) continue
    bestTop = priority
    anchor = { messageId, callId: tool.dataset.readingTool!, offset: rect.top - bounds.top, innerScroll: viewport.scrollTop }
  }
  return openByMessage.size ? { openByMessage, anchor } : undefined
}

type ReuseMessage = (message: ViewMessage) => void
type FilePart = Extract<MessagePart, { type: 'file' }>

/** 正文里 @ 引用的工作区文件：点 chip 在右栏预览 */
export type { OpenWorkspaceFile } from '@/shared/workspace-reference'

type QuestionCardRenderer = (props: QuestionCardProps) => ReactNode

type TranscriptViewProps = { renderQuestionDetails?: QuestionDetailsRenderer; renderQuestionCard?: QuestionCardRenderer; summariesEnabled?: boolean; view: SessionView; onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void; onOpenWorkspaceFile?: OpenWorkspaceFile; onOpenBrowser?: (url: string) => void; onAddToChat?: ComposerHandle['insertMessage']; onReuseMessage?: ReuseMessage; onResendMessage?: ReuseMessage; onQuoteMessage?: (quote: MessageQuote) => void; onViewQuoteSource?: (quote: MessageQuote) => void; onOpenFeedback?: () => void; /** 页面正以别的形式（设计会话的风格卡片）显示这个提问，这里就不再出问题卡 */ questionShownElsewhere?: boolean }

export function TranscriptView(props: TranscriptViewProps) {
  return <SessionTranscript key={props.view.id} {...props} />
}

function SessionTranscript({ view, onOpenFile, onOpenWorkspaceFile, onOpenBrowser, onAddToChat, onReuseMessage, onResendMessage, onQuoteMessage, onViewQuoteSource, onOpenFeedback, summariesEnabled = true, questionShownElsewhere = false, renderQuestionDetails, renderQuestionCard }: TranscriptViewProps) {
  // 按会话重挂滚动容器：库里 initial 只对容器第一次长高生效，复用容器会让之后每次打开都走 resize 的弹簧动画，从顶部滑到底。
  // 初始定位始终 instant，历史可见后才允许流式输出平滑跟随。
  // 创建中页面已经显示首条输入，交接时不能再次隐藏它。
  const [revealed, setRevealed] = useState(() => Boolean(view.initializing) || hasSessionCreation(view.id))
  const reveal = useCallback(() => setRevealed(true), [])
  const streaming = view.newerCursor === null && view.status === 'running'
  const files = useMessageFiles(view.id, view.cwd, view.files, view.status === 'running', onOpenWorkspaceFile)
  const toolSelection = useMemo(() => view.searchMatch?.tool ? { target: view.searchMatch.tool, query: view.searchMatch.query, start: view.searchMatch.start, end: view.searchMatch.end } : undefined, [view.searchMatch])
  return (
    <StickToBottom key={view.id} className="conversation-transcript relative min-h-0 flex-1" resize={revealed && streaming ? 'smooth' : 'instant'} initial="instant">
      <ToolSearchContext.Provider value={toolSelection}>
      <ToolRecordReadingContext.Provider value={view.readingMemory?.sessionId === view.id ? view.readingMemory : undefined}>
      <TranscriptContent view={view} revealed={revealed} onReveal={reveal} summariesEnabled={summariesEnabled} onOpenFile={onOpenFile} onOpenWorkspaceFile={onOpenWorkspaceFile} onOpenBrowser={onOpenBrowser} onAddToChat={onAddToChat} onReuseMessage={onReuseMessage} onResendMessage={onResendMessage} onQuoteMessage={onQuoteMessage} onViewQuoteSource={onViewQuoteSource} onOpenFeedback={onOpenFeedback} questionShownElsewhere={questionShownElsewhere} renderQuestionDetails={renderQuestionDetails} renderQuestionCard={renderQuestionCard} />
      <ConversationSearch sessionId={view.id} files={files} streamingId={streaming ? view.messages.at(-1)?.id : undefined} />
      <LatestPill view={view} questionShownElsewhere={questionShownElsewhere} />
      <MarkReadOnEnd view={view} />
      </ToolRecordReadingContext.Provider>
      </ToolSearchContext.Provider>
    </StickToBottom>
  )
}

function TranscriptContent({ view, revealed, onReveal, onOpenFile, onOpenWorkspaceFile, onOpenBrowser, onAddToChat, onReuseMessage, onResendMessage, onQuoteMessage, onViewQuoteSource, onOpenFeedback, summariesEnabled = true, questionShownElsewhere, renderQuestionDetails, renderQuestionCard }: { revealed: boolean; onReveal: () => void; renderQuestionDetails?: QuestionDetailsRenderer; renderQuestionCard?: QuestionCardRenderer; summariesEnabled?: boolean; view: SessionView; onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void; onOpenWorkspaceFile?: OpenWorkspaceFile; onOpenBrowser?: (url: string) => void; onAddToChat?: ComposerHandle['insertMessage']; onReuseMessage?: ReuseMessage; onResendMessage?: ReuseMessage; onQuoteMessage?: (quote: MessageQuote) => void; onViewQuoteSource?: (quote: MessageQuote) => void; onOpenFeedback?: () => void; questionShownElsewhere: boolean }) {
  const { t } = useTranslation()
  const { scrollRef, escapedFromLock, stopScroll, scrollToBottom, state: scrollState } = useStickToBottomContext()
  useSendScrollSpace(view)
  const memory = view.readingMemory?.sessionId === view.id ? view.readingMemory : undefined
  const [restoreTool, setRestoreTool] = useState(() => !view.scrollTarget && view.newerCursor === null ? memory?.tool : undefined)
  const lastRead = useRef(restoreTool?.anchor?.callId)
  const rememberInteraction = (event: { target: EventTarget | null }) => {
    const id = event.target instanceof Element && event.target.closest<HTMLElement>('[data-reading-tool]')?.dataset.readingTool
    if (id) lastRead.current = id
  }
  const latestRange = useRef(false)
  latestRange.current = view.newerCursor === null && !view.scrollTarget && revealed
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!memory || !scroller) return
    return () => {
      if (latestRange.current && scroller.clientHeight) memory.tool = toolReadingPosition(scroller, lastRead.current)
    }
  }, [memory, scrollRef])
  useEffect(() => { if (scrollRef.current) return observeScrollActivity(scrollRef.current) }, [scrollRef])
  const hadPreview = useRef(false)
  const expandedPreviewUsers = useRef(new Set<string>())
  const fullRows = useRef<HTMLDivElement>(null)
  const [heldPreview, setHeldPreview] = useState<SessionView['readingPreview']>()
  const staging = Boolean(heldPreview?.length && !view.readingPreview && view.messages.length && !view.scrollTarget && !view.messageArrival && !view.ask && !view.question)
  const visiblePreview = view.readingPreview ?? (staging ? heldPreview : undefined)
  useLayoutEffect(() => {
    if (view.readingPreview) { setHeldPreview(view.readingPreview); return }
    if (!heldPreview) return
    const full = fullRows.current, scroller = scrollRef.current
    if (!staging || !full || !scroller) { setHeldPreview(undefined); return }
    // 正式消息在隐藏区分批排版。屏外消息不阻塞交接；贴底时还需检查最新回复。
    const ready = () => {
      const bounds = scroller.getBoundingClientRect()
      const targets = new Set<Element>()
      for (const el of scroller.querySelectorAll<HTMLElement>('[data-preview-id]')) {
        const rect = el.getBoundingClientRect()
        if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue
        const row = rowOf(full, el.dataset.previewId!)
        if (row) targets.add(row)
      }
      if (scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4 || !targets.size) {
        const replies = full.querySelectorAll('[data-message-id][data-role="assistant"]')
        if (replies.length) targets.add(replies[replies.length - 1]!)
      }
      if (![...targets].some(el => el.querySelector(MARKDOWN_PLACEHOLDER))) setHeldPreview(undefined)
    }
    const observer = new MutationObserver(ready)
    observer.observe(full, { childList: true, subtree: true })
    scroller.addEventListener('scroll', ready, { passive: true })
    ready()
    return () => { observer.disconnect(); scroller.removeEventListener('scroll', ready) }
  }, [view.readingPreview, heldPreview, staging, scrollRef])
  const previewAnchor = useRef<{ id: string; offset: number } | undefined>(undefined)
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    if (visiblePreview) {
      hadPreview.current = true
      const remember = () => {
        const top = scroller.getBoundingClientRect().top
        const row = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 4 && Array.from(scroller.querySelectorAll<HTMLElement>('[data-preview-id]')).find(el => el.getBoundingClientRect().bottom > top)
        previewAnchor.current = row && row.dataset.previewId ? { id: row.dataset.previewId, offset: row.getBoundingClientRect().top - top } : undefined
      }
      scroller.addEventListener('scroll', remember, { passive: true })
      return () => scroller.removeEventListener('scroll', remember)
    }
    if (!hadPreview.current) return
    hadPreview.current = false
    expandedPreviewUsers.current.clear()
    const anchor = previewAnchor.current
    previewAnchor.current = undefined
    if (view.scrollTarget || view.newerCursor !== null) return
    const row = anchor && rowOf(scroller, anchor.id)
    if (row && anchor) { stopScroll(); scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset }
    else if (!anchor) { scroller.scrollTop = scroller.scrollHeight; void scrollToBottom('instant') }
  }, [visiblePreview, view.scrollTarget, view.newerCursor, scrollRef, stopScroll, scrollToBottom])
  const waitingForHistory = view.messages.length === 0 && !view.readingPreview && Boolean(view.loading)
  useLayoutEffect(() => {
    if (revealed || waitingForHistory || view.scrollTarget) return
    const scroller = scrollRef.current
    if (!scroller) return
    // 已有消息不等后台刷新；两帧定位后，只等当前视口的 Markdown 批次。
    const align = () => {
      const anchor = restoreTool?.anchor
      const tool = anchor && rowOf(scroller, anchor.messageId)?.querySelector<HTMLElement>(`[data-reading-tool="${escapeId(anchor.callId)}"][data-viewport-expanded]`)
      if (!tool || !anchor) { scroller.scrollTop = scroller.scrollHeight; return }
      const viewport = tool.closest<HTMLElement>('.execution-viewport[data-active]')
      if (viewport) viewport.scrollTop = anchor.innerScroll
      stopScroll()
      scroller.scrollTop += tool.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset
    }
    let frame = 0
    let observer: MutationObserver | undefined
    const revealIfReady = () => {
      frame = 0
      align()
      if (!viewportHasMarkdownPlaceholder(scroller)) { observer?.disconnect(); onReveal(); return }
      if (!observer) {
        observer = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(revealIfReady) })
        observer.observe(scroller, { childList: true, subtree: true })
      }
    }
    align()
    frame = requestAnimationFrame(() => {
      align()
      frame = requestAnimationFrame(revealIfReady)
    })
    return () => { cancelAnimationFrame(frame); observer?.disconnect() }
  }, [revealed, waitingForHistory, view.scrollTarget, scrollRef, onReveal, restoreTool, stopScroll])
  const answer = useSessions((s) => s.answer)
  const setMode = useSessions((s) => s.setMode)
  const connected = useSessions((s) => s.ready)
  const loadOlder = useSessions((s) => s.loadOlder)
  const loadNewer = useSessions((s) => s.loadNewer)
  const showLatest = useSessions((s) => s.showLatest)
  const clearScrollTarget = useSessions((s) => s.clearScrollTarget)
  const answerQuestion = useSessions((s) => s.answerQuestion)
  const dismissQuestion = useSessions((s) => s.dismissQuestion)
  const loadTemplate = useSessions((s) => s.designCatalogDetail)
  const templateId = view.design?.templateRef?.id
  const [templateDetail, setTemplateDetail] = useState<DesignCatalogItem | null>(null)
  useEffect(() => {
    if (!templateId) return
    let active = true
    void loadTemplate(templateId).then(detail => { if (active) setTemplateDetail(detail) }).catch(() => {})
    return () => { active = false }
  }, [templateId, loadTemplate])
  const template = templateId ? {
    name: templateDetail?.ref.id === templateId ? templateDetail.name : templateId,
    previewUrl: templateDetail?.ref.id === templateId ? templateDetail.previewUrl : undefined,
  } : undefined
  const firstUserId = view.olderCursor === null ? view.messages.find(message => message.role === 'user')?.id : undefined
  const topRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const last = view.messages.length - 1
  const atLatest = view.newerCursor === null
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    let height = scroller.clientHeight
    let frame = 0, timer = 0, difference = 0
    // 库只观察正文；视口增高会夹回 scrollTop，不能误判成用户上翻并退出贴底。
    // 主动发送恢复 isAtBottom 后，旧的 escapedFromLock 可能还没清除，应以当前跟随状态为准。
    const observer = new ResizeObserver(() => {
      const next = scroller.clientHeight
      if (next === height) return
      difference = height - next
      height = next
      scrollState.resizeDifference = difference
      if (atLatest && scrollState.isAtBottom) void scrollToBottom({ animation: 'instant', preserveScrollPosition: true })
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      frame = requestAnimationFrame(() => {
        timer = window.setTimeout(() => {
          if (scrollState.resizeDifference === difference) scrollState.resizeDifference = 0
        }, 1)
      })
    })
    observer.observe(scroller)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      if (difference && scrollState.resizeDifference === difference) scrollState.resizeDifference = 0
    }
  }, [scrollRef, atLatest, scrollState, scrollToBottom])
  const [creationHandoff] = useState(() => hasSessionCreation(view.id))
  const creationPreview = Boolean(view.initializing || creationHandoff) && !firstUserId && view.olderCursor === null
  const directId = view.pendingArrival?.id
  const submission = atLatest ? submittingMessage(view.queue, [], creationPreview, directId) : undefined
  const submitting = atLatest ? submittingMessage(view.queue, view.messages, creationPreview, directId) : undefined
  // 还没拿到入队确认的消息：远程目标先上传附件再入队，上传期间就用它占位并显示进度，不让消息流一片空白
  const local = localGoesInChat(view, creationPreview) ? localSubmission(view) : undefined
  const upload = local && submissionUpload(local)
  const arrival = view.messageArrival
  // 快照独立于原气泡；入队或失败让气泡消失时一并撤下，正常占位交接则不中断。
  const arrivalHasBubble = Boolean(arrival && (local?.id === arrival.id || submitting?.id === arrival.id || view.messages.some(m => m.role === 'user' && m.origin?.type !== 'steer' && m.queueMessageId === arrival.id)))
  const clearMessageArrival = useSessions(state => state.clearMessageArrival)
  useLayoutEffect(() => {
    if (!arrival) return
    const finish = () => clearMessageArrival(view.id, arrival.id)
    if (!arrivalHasBubble || (creationHandoff && arrival.first) || !revealed || !atLatest) {
      finish()
      return
    }
    const scroller = scrollRef.current
    const row = Array.from(scroller?.querySelectorAll<HTMLElement>('[data-message-arrival]') ?? []).find(node => node.dataset.messageArrival === arrival.id)
    if (!row) { finish(); return }
    if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1) scroller.scrollTop = scroller.scrollHeight
    const cancel = animateMessageArrival(row, { first: arrival.first, originTop: scroller?.getBoundingClientRect().bottom, onComplete: finish })
    return () => { cancel(); finish() }
  }, [arrival, arrivalHasBubble, view.id, revealed, atLatest, scrollRef, clearMessageArrival, creationHandoff])
  const localFooter = upload
    ? t(upload.count > 1 ? 'session.queue.uploadingMany' : 'session.queue.uploading', { index: upload.index, count: upload.count, sent: formatBytes(upload.sent), total: formatBytes(upload.total) })
    : t('session.queue.submitting')
  const running = atLatest && view.status === 'running'
  const [selectedImages, setSelectedImages] = useState<Record<string, string>>({})
  const imageGroups = useMemo(() => turnImageGroups(view.messages, view.toolCalls), [view.messages, view.toolCalls])
  const [selectedVideos, setSelectedVideos] = useState<Record<string, string>>({})
  const videosByMessage = useMemo(() => new Map(turnVideoGroups(view.messages, view.toolCalls).map(group => [group.messageId, group])), [view.messages, view.toolCalls])
  const selectVideo = useCallback((key: string, videoId: string) => {
    setSelectedVideos(current => current[key] === videoId ? current : { ...current, [key]: videoId })
  }, [])
  const inlineGeneratedImages = !view.design
  const imagesByMessage = useMemo(() => {
    const groups = new Map<string, { key: string; calls: readonly ViewToolCall[] }>()
    for (const group of imageGroups) {
      const calls = inlineGeneratedImages ? group.calls : group.calls.filter(call => isPendingImageGeneration(call, running))
      if (calls.length) groups.set(group.messageId, { key: group.key, calls })
    }
    return groups
  }, [imageGroups, inlineGeneratedImages, running])
  const selectImage = useCallback((key: string, imageId: string) => {
    setSelectedImages(current => current[key] === imageId ? current : { ...current, [key]: imageId })
  }, [])
  // 在等用户授权或回答时，活动行说清楚在等谁，不算在等模型
  const attention = view.ask ? 'awaitingApproval' as const : view.question ? 'awaitingInput' as const : undefined
  // 补充消息先于下一段助手正文到达时，任务仍在运行；不能用最后一条消息的角色判断是否结束。
  const replyActivityVisible = hasReplyActivity(view)
  // 准备步骤只在还没进入回复时占用活动行；交出去之后的空等仍由回复阶段自己说。
  const inputStage = atLatest && !replyActivityVisible ? view.queue?.inputStage : undefined
  const showActivity = replyActivityVisible || Boolean(inputStage)
  const lastMessage = view.messages[last]
  const activityMessage = !inputStage && lastMessage?.role === 'assistant' && lastMessage.endedAt === undefined ? lastMessage : undefined
  const stops = taskStopNotices(view)
  const switches = noticesByMessage(view, view.modelSwitches ?? [])
  const switchNotices = (index: number) => switches.get(index)?.map(({ at, from, to }, i) => (
    <div key={at + ':' + i} className="message-origin" role="note"><span>{t('session.modelSwitched', { from, to })}</span></div>
  ))
  const stopNotices = (index: number) => stops.get(index)?.map(({ task, at }) => (
    <ContinuationNotice key={task.type + ':' + task.id + ':' + at} stoppedByUser tasks={[{ type: task.type, subject: task.subject, status: 'stopped' }]} />
  ))

  // 往前拼接或从前端丢页时，区间的第一条会变：渲染前找一条新旧都有的消息记下它的位置，提交后把位移补回去，视口里的内容不动。
  const firstId = view.messages[0]?.id
  const previousFirst = useRef<string | undefined>(undefined)
  const anchor = useRef<{ id: string; top: number } | null>(null)
  if (previousFirst.current !== firstId) {
    const scroller = scrollRef.current
    const candidate = previousFirst.current && view.messages.some(message => message.id === previousFirst.current) ? previousFirst.current : firstId
    const row = scroller && candidate ? rowOf(scroller, candidate) : null
    anchor.current = row && candidate ? { id: candidate, top: row.getBoundingClientRect().top } : null
  }
  useLayoutEffect(() => {
    previousFirst.current = firstId
    const pending = anchor.current
    anchor.current = null
    const scroller = scrollRef.current
    if (!scroller || !pending) return
    const row = rowOf(scroller, pending.id)
    if (!row) return
    const delta = row.getBoundingClientRect().top - pending.top
    if (delta) scroller.scrollTop += delta
  }, [firstId, scrollRef])

  // 哨兵露出来就拼下一页；IntersectionObserver 只在进出时触发，内容或加载状态变化后再看一眼，哨兵一直露着也能接着拼。
  // 区间在最新时只有用户主动往上滚过（脱离贴底锁）才往前拼：打开会话时内容先落在顶部、再平滑滚到底，这期间顶部哨兵是露着的。
  // 内容不够一屏时没法滚，也允许拼。
  const check = useCallback(() => {
    const scroller = scrollRef.current
    if (!scroller || view.loading) return
    const bounds = scroller.getBoundingClientRect()
    // 没有布局（隐藏或尚未挂到页面）时哨兵位置没有意义，不拼页
    if (!bounds.height) return
    const near = (node: HTMLElement | null) => {
      if (!node) return false
      const rect = node.getBoundingClientRect()
      return rect.bottom >= bounds.top - PREFETCH_PX && rect.top <= bounds.bottom + PREFETCH_PX
    }
    const mayLoadOlder = escapedFromLock || view.newerCursor !== null || scroller.scrollHeight <= scroller.clientHeight
    if (view.olderCursor !== null && mayLoadOlder && near(topRef.current)) void loadOlder(view.id)
    else if (view.newerCursor !== null && near(bottomRef.current)) void loadNewer(view.id)
  }, [scrollRef, escapedFromLock, view.id, view.loading, view.olderCursor, view.newerCursor, loadOlder, loadNewer])
  const checkRef = useRef(check)
  checkRef.current = check
  useEffect(() => {
    check()
  }, [check, view.messages.length])

  // 发送请求在 DOM 提交后恢复贴底；请求由视图消费，快速入队也不会漏掉，后续输出仍允许用户上翻。
  // 大纲定位到顶部留一点空隙；引用按实际选段居中并限制在有效滚动区间；目标不在区间里就等换页，换页后仍找不到就放弃。
  // 换区间后内容可能变短，浏览器把滚动位置夹到新的底部，贴底库会在下一帧的 ResizeObserver 回调里判定"在底部"重新上锁；
  // 解锁和滚动推迟两帧，等它处理完这次尺寸变化再做，否则后面每拼一页都会被拉回底部。
  // 目标要等滚完再清：清掉会触发重渲染并执行这个 effect 的清理，把还没跑的那两帧一起取消掉。
  const searchCleanup = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => {
    searchCleanup.current?.()
    searchCleanup.current = undefined
  }, [view.searchMatch])
  const target = view.scrollTarget
  useEffect(() => {
    const scroller = scrollRef.current
    if (!target || !scroller || view.loading) return
    const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const messageId = target.messageId
    const searchPanel = view.searchMatch?.messageId === messageId ? scroller.closest('.conversation-transcript')?.querySelector<HTMLElement>('.conversation-search') : undefined
    const jumpTop = (bounds: DOMRect) => {
      const viewport = scroller.getBoundingClientRect()
      if (view.searchMatch?.messageId === messageId && view.searchMatch.source === 'quote' && target.offset === undefined) {
        const top = scroller.scrollTop + bounds.top - viewport.top - (viewport.height - bounds.height) / 2
        return Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight))
      }
      searchPanel?.removeAttribute('data-docked')
      const panel = searchPanel?.getBoundingClientRect()
      const overlaps = panel && bounds.right > panel.left && bounds.left < panel.right
      const offset = target.offset !== undefined ? target.offset : overlaps ? Math.max(JUMP_OFFSET_PX, panel.bottom - viewport.top + 12) : JUMP_OFFSET_PX
      const top = scroller.scrollTop + bounds.top - viewport.top - offset
      if (overlaps && top < 0 && target.offset === undefined) {
        // 对话起点不能再往上滚，改让浮层停在底部，避免盖住当前文字。
        searchPanel?.setAttribute('data-docked', 'bottom')
        return scroller.scrollTop + bounds.top - viewport.top - JUMP_OFFSET_PX
      }
      return top
    }
    if (messageId === null) {
      void scrollToBottom(reduceMotion ? 'instant' : 'smooth')
      clearScrollTarget(view.id)
      return
    }
    if (!rowOf(scroller, messageId)) {
      clearScrollTarget(view.id)
      return
    }
    let cancelled = false
    let frame = 0
    const jump = () => {
      const row = rowOf(scroller, messageId)
      // 执行过程展开会推移正文；起始样式尚未撤下时，浏览器可能还没创建高度过渡。
      if (row?.querySelector('.completed-reply-history-panel[data-starting-style], [data-execution-starting]')) {
        frame = requestAnimationFrame(jump)
        return
      }
      const resizing = row?.getAnimations?.({ subtree: true }).filter(animation => 'transitionProperty' in animation && (animation.transitionProperty === 'height' || animation.transitionProperty === 'grid-template-rows') && animation.playState === 'running')
      if (resizing?.length) {
        void Promise.all(resizing.map(animation => animation.finished.catch(() => undefined))).then(() => {
          if (!cancelled) frame = requestAnimationFrame(jump)
        })
        return
      }
      // ResizeObserver 驱动的扩高可能晚于展开动画；此时内层滚动仍会被旧高度夹住。
      if (row && [...row.querySelectorAll<HTMLElement>('.execution-viewport[data-active]')].some(viewport => !activityViewportSettled(viewport))) {
        frame = requestAnimationFrame(jump)
        return
      }
      if (row) {
        stopScroll()
        let bounds = row.getBoundingClientRect()
        const match = view.searchMatch
        if (match?.messageId === messageId) {
          searchCleanup.current?.()
          row.setAttribute('data-search-match', '')
          const highlightName = match.source === 'quote' ? 'message-quote-navigation' : 'conversation-search'
          if (match.source === 'quote') {
            row.dataset.quoteNavigationStart = String(match.query ? match.start : 0)
            row.dataset.quoteNavigationEnd = String(match.query ? match.end : Infinity)
          }
          let highlight: Highlight | undefined
          let located = false
          let flashPhase = 0
          let flashStarted = false
          let flashTimer: ReturnType<typeof setTimeout> | undefined
          const hideHighlight = () => {
            if (highlight && CSS.highlights.get(highlightName) === highlight) CSS.highlights.delete(highlightName)
          }
          const finishFlash = () => {
            hideHighlight()
            const state = useSessions.getState()
            if (state.views[view.id]?.searchMatch === match) state.clearSearchMatch(view.id)
          }
          const flash = () => {
            flashPhase++
            if (flashPhase === 4) { finishFlash(); return }
            if (flashPhase % 2) hideHighlight()
            else updateHighlight()
            flashTimer = setTimeout(flash, 300)
          }
          const startFlash = () => {
            if (match.source !== 'quote' || flashStarted) return
            flashStarted = true
            flashTimer = setTimeout(reduceMotion ? finishFlash : flash, reduceMotion ? 900 : 300)
          }
          const updateHighlight = (deferred = false) => {
            const ranges = match.source === 'quote'
              ? !match.query ? selectedSearchRanges(row, { start: 0, end: Infinity }) : searchRanges(row, match).length ? selectedSearchRanges(row, match) : []
              : searchRanges(row, match)
            if (!ranges.length) {
              hideHighlight()
              highlight = undefined
              return
            }
            // 自定义高亮不拆写正文节点；异步代码高亮和流式重建节点后重新映射。
            if (typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function') {
              highlight = new Highlight(...ranges)
              if (flashPhase % 2 === 0) CSS.highlights.set(highlightName, highlight)
            }
            startFlash()
            const range = ranges[0]!
            if (typeof range.getBoundingClientRect === 'function' && !located && (match.source !== 'quote' || match.query)) {
              // 外层滚动无法揭示被运行中工具列表裁掉的文字，先滚动内层再测量实际位置。
              for (let node = range.startContainer.parentElement; node && node !== scroller; node = node.parentElement) {
                if (!node.matches('.execution-viewport[data-active]')) continue
                const viewport = node.getBoundingClientRect()
                const rect = range.getBoundingClientRect()
                if (rect.top < viewport.top || rect.bottom > viewport.bottom) node.scrollTop += rect.top - viewport.top
              }
              bounds = range.getBoundingClientRect()
              if (deferred) {
                stopScroll()
                const top = jumpTop(bounds)
                scroller.scrollTo({ top: Math.max(0, top), behavior: reduceMotion || view.searchMatch?.source === 'quote' || target.offset !== undefined ? 'auto' : 'smooth' })
              }
              located = true
            }
          }
          updateHighlight()
          if (!match.query) startFlash()
          const unwatch = watchSearchText(row, () => updateHighlight(true))
          searchCleanup.current = () => {
            if (flashTimer !== undefined) clearTimeout(flashTimer)
            unwatch()
            row.removeAttribute('data-search-match')
            delete row.dataset.quoteNavigationStart
            delete row.dataset.quoteNavigationEnd
            searchPanel?.removeAttribute('data-docked')
            hideHighlight()
          }
        }
        const top = jumpTop(bounds)
        scroller.scrollTo({ top: Math.max(0, top), behavior: reduceMotion || view.searchMatch?.source === 'quote' || target.offset !== undefined ? 'auto' : 'smooth' })
      }
      clearScrollTarget(view.id)
    }
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(jump) })
    return () => { cancelled = true; cancelAnimationFrame(frame) }
  }, [target, view.loading, view.id, view.searchMatch, scrollRef, stopScroll, scrollToBottom, clearScrollTarget])
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || typeof IntersectionObserver !== 'function') return
    const observer = new IntersectionObserver(() => checkRef.current(), { root: scroller, rootMargin: `${PREFETCH_PX}px 0px` })
    if (topRef.current) observer.observe(topRef.current)
    if (bottomRef.current) observer.observe(bottomRef.current)
    return () => observer.disconnect()
  }, [scrollRef])

  const questionProps: QuestionCardProps | undefined = view.question ? { ask: view.question, renderQuestionDetails, onSubmit: answers => answerQuestion(view.id, answers), onSkip: () => dismissQuestion(view.id) } : undefined
  return (
    <PreviewExpandedContext.Provider value={expandedPreviewUsers.current}>
    <StickToBottom.Content scrollClassName="chat-scroll auto-hide-scrollbar" className="chat-history-reveal chat-column flex flex-col gap-4 py-6" data-transcript-revealed={revealed} data-restoring-call={!revealed && Boolean(restoreTool) || undefined} aria-busy={!revealed || undefined} onPointerDownCapture={rememberInteraction} onFocusCapture={rememberInteraction} onWheelCapture={rememberInteraction} onClickCapture={event => {
      // 展开前退出贴底，让新内容向下延伸，保留眼前这一行的位置。
      if ((event.target as Element).closest('[data-slot="collapsible-trigger"], summary, [data-slot="code-block-footer"] button[aria-expanded="false"]')) {
        stopScroll()
        if (restoreTool) { setRestoreTool(undefined); if (memory) memory.tool = undefined }
      }
    }}>
      <div ref={topRef} className="chat-sentinel" aria-hidden="true" />
      {revealed && (view.loading === 'older' || view.loading === 'latest' || view.loading === 'jump') && (
        <div className="chat-history-status flex justify-center" role="status" aria-label={t('session.loading')}>
          {view.readingPreview?.length === 0 ? t('session.restoringHistory') : <Spinner />}
        </div>
      )}
      {view.quoteSourceError && <p role="status" className="chat-column text-sm text-muted-foreground">{view.quoteSourceError}</p>}
      {(view.historyError || view.stateError) && (
        <p role="alert" className="flex items-center justify-center gap-2 text-sm text-destructive">
          {friendlyError(view.historyError || view.stateError!, t)}
          <Button variant="link" size="xs" onClick={() => void showLatest(view.id)}>
            {t('session.retry')}
          </Button>
        </p>
      )}

      {visiblePreview?.map((line, i) => line.role === 'user'
        ? <UserMessage key={line.id ?? i} sessionId={view.id} id={line.id ?? ''} preview parts={[{ type: 'text', text: line.text }]} onBeforeToggle={stopScroll}>{null}</UserMessage>
        : <HistoryPreviewRow key={line.id ?? i} line={line} />)}
      {view.messages.length === 0 && !view.readingPreview?.length && stops.size === 0 && switches.size === 0 && !submitting && !local && !view.loading && (
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{t('session.empty')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <div ref={fullRows} className={staging ? 'hidden' : 'contents'}>
      {stopNotices(-1)}
      {switchNotices(-1)}
      {view.messages.map((m, i) => {
        if (staging && m.role === 'user') return null // 保留预览中最后一次展收，正式气泡在交接时挂载。
        const images = imagesByMessage.get(m.id)
        const videos = videosByMessage.get(m.id)
        return <Fragment key={m.id}>
          <MessageRow
            sessionId={view.id}
            index={i}
            messageId={m.id}
            arrivalId={arrival?.id}
            restoreCalls={restoreTool?.openByMessage.get(m.id)}
            template={m.id === firstUserId ? template : undefined}
            previousAt={view.messages[i - 1]?.at}
            continued={view.messages[i + 1]?.origin?.type === 'steer'}
            streaming={running && !submission && i === last}
            submitting={Boolean(submission && m.id === view.queue?.submittingMessageId)}
            running={running}
            cwd={view.cwd}
            onOpenFile={onOpenFile}
            onOpenWorkspaceFile={onOpenWorkspaceFile}
            onOpenBrowser={onOpenBrowser}
            onAddToChat={onAddToChat}
            inlineGeneratedImages={inlineGeneratedImages}
            imageCalls={images?.calls ?? NO_IMAGES}
            imageGroupKey={images?.key}
            selectedImageId={images ? selectedImages[images.key] : undefined}
            onSelectImage={selectImage}
            videoCalls={videos?.calls ?? NO_VIDEOS}
            videoGroupKey={videos?.key}
            selectedVideoId={videos ? selectedVideos[videos.key] : undefined}
            onSelectVideo={selectVideo}
            summariesEnabled={summariesEnabled}
            onReuseMessage={onReuseMessage}
            onResendMessage={onResendMessage}
            onQuoteMessage={onQuoteMessage}
            onViewQuoteSource={onViewQuoteSource}
            onOpenFeedback={onOpenFeedback}
            onBeforeToggle={stopScroll}
          />
          {stopNotices(i)}
          {switchNotices(i)}
        </Fragment>
      })}
      {/* 首条消息回显前也保留日期行，避免创建页交接后先上跳、落入历史时再下跳。 */}
      {view.messages.length === 0 && (submitting || local) && <MessageDateSeparator at={Date.now()} />}
      {submitting && <UserMessage
        sessionId={view.id}
        id={`submitting:${submitting.id}`}
        quote={submitting.quote} quotes={submitting.quotes}
        onViewQuoteSource={onViewQuoteSource}
        arrivalId={arrival?.id === submitting.id ? arrival.id : undefined}
        onBeforeToggle={stopScroll}
        onOpenWorkspaceFile={onOpenWorkspaceFile}
        template={view.messages.length === 0 && view.olderCursor === null ? template : undefined}
        parts={[
          ...(submitting.text ? [{ type: 'text' as const, text: submitting.text }] : []),
          ...submitting.attachments.map(file => ({ type: 'file' as const, name: file.name, uri: file.path, fileRef: file.fileRef, fileSelection: file.fileSelection, ...(file.browserAnnotation ? { browserAnnotation: file.browserAnnotation } : {}) })),
        ]}
      >
        {!inputStage && <div className="message-footer" data-role="user" role="status"><Spinner className="size-3" />{t(view.queue?.preparing ? 'composer.activity.preparing' : 'session.queue.submitting')}</div>}
      </UserMessage>}
      {atLatest && view.ask && <PermissionCard key={view.ask.id} ask={view.ask} cwd={view.cwd} disabled={!connected} onAnswer={(optionId) => answer(view.id, optionId)} permissions={{ mode: view.mode, onChange: mode => setMode(view.id, mode) }} />}
      {atLatest && questionProps && (!questionShownElsewhere || questionProps.ask.loading || questionProps.ask.error) && <Fragment key={questionProps.ask.version ?? questionProps.ask.requestId}>{renderQuestionCard ? renderQuestionCard(questionProps) : <QuestionCard {...questionProps} />}</Fragment>}
      {/* 这一轮的页脚：在卡片之后，始终是这一轮的最后一样东西。整个视图只挂这一个，卡片出现消失时不重挂，用时不会跳回去；
          紧跟回复时由样式贴回回复下方，和结束后的页脚同一个位置 */}
      {showActivity && !arrival && <div className="message-activity-slot"><MessageActivity message={activityMessage} activity={replyActivity(activityMessage?.role === 'assistant' ? activityMessage.parts : [], view.toolCalls)} attention={attention} stage={inputStage} /></div>}
      {atLatest && <PendingSteers view={view} onOpenWorkspaceFile={onOpenWorkspaceFile} onViewQuoteSource={onViewQuoteSource} />}
      {/* 本机空闲直发和创建页首条预览都在对话里交接。真正排队的输入只在待发送区显示。
          附件还在本机，图片按草稿里的宿主预览显示，文件不可点开 */}
      {local && <UserMessage
        sessionId={view.id}
        id={`submission:${local.id}`}
        quote={local.quote} quotes={local.quotes} fileSelections={local.fileSelections}
        onViewQuoteSource={onViewQuoteSource}
        arrivalId={arrival?.id === local.id ? arrival.id : undefined}
        onBeforeToggle={stopScroll}
        local
        template={view.messages.length === 0 && view.olderCursor === null ? template : undefined}
        parts={[
          ...(local.text ? [{ type: 'text' as const, text: local.text }] : []),
          ...local.attachments.map(file => ({ type: 'file' as const, name: file.name, uri: file.uri, ...(file.fileRef ? { fileRef: file.fileRef } : {}), ...(file.browserAnnotation ? { browserAnnotation: file.browserAnnotation } : {}) })),
        ]}
      >
        {!inputStage && <div className="message-footer" data-role="user" role="status"><Spinner className="size-3" />{localFooter}</div>}
      </UserMessage>}
      {/* 转录里已有这条错误（ErrorPart）就不再重复；横幅只留给发送失败、子代理失败这类看不见的 */}
      {atLatest && view.error && !view.errorInTranscript && (
        <Alert variant="destructive" className="mr-12">
          <HugeiconsIcon icon={Alert02Icon} size={16} />
          {/* lastError 存的是原因码，直接显示只会给出 Invalid params 这类信封 */}
          <AlertDescription className="break-all">{friendlyError(view.error, t)}</AlertDescription>
        </Alert>
      )}
      {view.loading === 'newer' && (
        <div className="chat-history-status flex justify-center" role="status" aria-label={t('session.loading')}>
          <Spinner />
        </div>
      )}
      </div>
      <div ref={bottomRef} className="chat-sentinel" aria-hidden="true" />
    </StickToBottom.Content>
    </PreviewExpandedContext.Provider>
  )
}

/**
 * 用户自己把正文滚到过底部没有。
 *
 * 贴底库会自动跟随，光看 isAtBottom 分不清「用户在看」和「程序把它拽下来」：
 * 任务在后台跑完时贴底库会跟着不断变高的内容一路滚到底，用户可能早就不在
 * 这个标签页了。所以只有出现过真实滚动输入（滚轮、触摸、键盘、拖滚动条）
 * 并把视口带到接近底部，才承认用户看过。
 *
 * 一旦承认过就一直算数：之后每轮结束时只要仍停在底部，就说明用户是在这一页
 * 看着它结束的，不必每轮都再滚一次。
 */
const USER_SCROLLED_BOTTOM_PX = 4
/** 滚动输入之后多久内的 scroll 事件算用户滚动；程序滚动不会伴随输入事件。 */
const USER_SCROLL_WINDOW_MS = 400

function useUserReachedBottom(): boolean {
  const { scrollRef } = useStickToBottomContext()
  const [reached, setReached] = useState(false)
  useEffect(() => {
    const element = scrollRef.current
    if (!element || reached) return
    if (typeof element.addEventListener !== 'function') return
    let lastInputAt = 0
    const input = () => {
      lastInputAt = Date.now()
    }
    const scroll = () => {
      if (Date.now() - lastInputAt > USER_SCROLL_WINDOW_MS) return
      const distance =
        element.scrollHeight - element.scrollTop - element.clientHeight
      if (distance <= USER_SCROLLED_BOTTOM_PX) setReached(true)
    }
    // pointerdown 覆盖拖动滚动条：拖动本身不产生 wheel / touch 事件
    for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown'])
      element.addEventListener(type, input, { passive: true })
    element.addEventListener('scroll', scroll, { passive: true })
    return () => {
      for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown'])
        element.removeEventListener(type, input)
      element.removeEventListener('scroll', scroll)
    }
  }, [reached, scrollRef])
  return reached
}

/**
 * 读完这一轮才把「看过了」报给运行时，让别的端不再标未读。
 *
 * 四个条件缺一不可：
 *   1. 区间在最新一页——停在上翻的历史里，说明还没看到这一轮的结尾；
 *   2. 真的停在底部——用户还在往上翻，就不算看完；
 *   3. 这一轮已经结束——运行中 updatedAt 还在变，这时上报会把后面才产生的
 *      内容也一并算作已读，别的端就再也收不到这一轮的完成提醒；
 *   4. 底部是用户自己滚到的——程序自动跟随不算（见 useUserReachedBottom）。
 *
 * 因此「打开会话就自动落到底」和「看着它跑完、贴底库一路跟到底」都不上报；
 * 用户手动滚到末尾后才算读过这一轮。
 */
function MarkReadOnEnd({ view }: { view: SessionView }) {
  const { isAtBottom } = useStickToBottomContext()
  const userReachedBottom = useUserReachedBottom()
  const markRead = useSessions((s) => s.markRead)
  /*
    活动时刻既是「哪一轮」的标识，也决定现在能不能报：列表还没刷到这条时
    不知道用户读到的是哪一轮，报上去只会白白推进别人的已读时刻。
    它在列表到达后会变，effect 随之补报一次。
  */
  const revision = useSessions(
    (s) => s.sessions?.find((item) => item.id === view.id)?.updatedAt,
  )
  // 与「有新动态」同一套结束态：刚建出来（created）没有结果可读，不算看过
  const settled =
    view.newerCursor === null &&
    !view.loading &&
    (view.status === 'idle' ||
      view.status === 'interrupted' ||
      view.status === 'error')
  useEffect(() => {
    // 测试替身可能只有 views，没有 markRead
    if (!settled || !isAtBottom || !revision) return
    if (typeof markRead !== 'function') return
    /*
      必须是用户自己滚到的底部。贴底库在挂载瞬间就会落到底、流式输出时也会
      一路跟随，这两种"到底"都不代表有人在看。
    */
    if (!userReachedBottom) return
    /*
      在底部停满 500ms 才算读完：滚过头再回弹、快速滑过一遍都不算。

      停留期间离开底部（isAtBottom 变化）会取消计时。
    */
    const timer = setTimeout(() => markRead(view.id), READ_DWELL_MS)
    return () => clearTimeout(timer)
  }, [settled, isAtBottom, markRead, revision, userReachedBottom, view.id])
  return null
}

/** 离开最新位置时浮出的入口：待处理交互显示文字提示，只在用户点击后回到回答区。 */
function LatestPill({ view, questionShownElsewhere }: { view: SessionView; questionShownElsewhere?: boolean }) {
  const { t } = useTranslation()
  const { isAtBottom, scrollToBottom } = useStickToBottomContext()
  const showLatest = useSessions((s) => s.showLatest)
  const away = view.newerCursor !== null || view.newMessages
  if (!away && isAtBottom) return null
  const pending = view.ask ? 'session.pendingApproval' : view.question && !questionShownElsewhere ? 'session.pendingQuestion' : undefined
  const label = t(pending ?? (view.newMessages ? 'session.newMessages' : 'session.latest'))
  return (
    <div className="chat-latest">
      <Button
        type="button"
        variant="ghost"
        size={pending ? 'sm' : 'icon-lg'}
        className={'chat-latest-button' + (pending ? ' chat-latest-request' : '')}
        aria-label={label}
        onClick={() => {
          const ready = away ? showLatest(view.id) : Promise.resolve()
          const animation = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
          void ready.then(() => scrollToBottom(animation))
        }}
      >
        <HugeiconsIcon icon={ArrowDown02Icon} size={16} aria-hidden="true" />
        {pending && label}
      </Button>
    </div>
  )
}

interface MessageRowProps {
  restoreCalls?: readonly string[]
  sessionId: string
  index: number
  messageId: string
  arrivalId?: string
  template?: { name: string; previewUrl?: string }
  previousAt: number | undefined
  continued: boolean
  streaming: boolean
  submitting: boolean
  running: boolean
  cwd: string
  onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void
  onOpenWorkspaceFile?: OpenWorkspaceFile
  onOpenBrowser?: (url: string) => void
  onAddToChat?: ComposerHandle['insertMessage']
  /** 设计任务的图只出现在画布，不在对话里再贴一张。 */
  inlineGeneratedImages?: boolean
  imageCalls: readonly ViewToolCall[]
  imageGroupKey?: string
  selectedImageId?: string
  onSelectImage: (groupKey: string, imageId: string) => void
  videoCalls: readonly ViewToolCall[]
  videoGroupKey?: string
  selectedVideoId?: string
  onSelectVideo: (groupKey: string, videoId: string) => void
  summariesEnabled?: boolean
  /** 稳定引用：行是 memo 的，每次渲染换一个函数会让所有行重画 */
  onReuseMessage?: ReuseMessage
  onResendMessage?: ReuseMessage
  onQuoteMessage?: (quote: MessageQuote) => void
  onViewQuoteSource?: (quote: MessageQuote) => void
  onOpenFeedback?: () => void
  onBeforeToggle?: () => void
}

const contextChipClass = 'message-context-chip flex min-w-0 max-w-full items-center gap-2 rounded-md border border-border bg-muted px-2 py-1 text-xs leading-4 text-foreground'
/** 附件里可点开工作区预览的类型（与 FileViewer 的 office 分支一致） */
const OFFICE_ATTACHMENT = /\.(docx|pptx|xlsx|pdf)$/i

function splitDesignPreference(text: string) {
  const body = userMessageBody(text)
  return { body, preference: text.slice(body.length).replace(/^\n\n(?:本次设计偏好：|设计偏好：|Design preferences: )/, '').trim() }
}

/** 视觉风格和设计系统是两个独立选择，分别渲染成标签，避免第二项被单个长标签截断。 */
function splitDesignPreferenceTags(preference: string) {
  const tags = preference.split(/(?=设计系统「|Design system [“"])/).map(tag => tag.trim()).filter(Boolean)
  return tags.length > 0 ? tags : [preference]
}

function TemplateChipPreview({ previewUrl }: { previewUrl?: string }) {
  const media = useDesignMedia(previewUrl)
  if (!media.src || media.failed) return null
  return <img src={media.src} alt="" className="h-6 w-5 shrink-0 rounded object-cover" onError={media.retry} />
}

/** local：parts 来自本机草稿，没有设备引用的图片走宿主附件预览；目标输入沿用运行时的 u-goal- 消息标识，标签不依赖当前目标是否仍在执行。 */
export function UserMessage({ sessionId, id, preview = false, arrivalId, parts, fileSelections = [], quote, quotes, onViewQuoteSource, template, pending, local, goal = id.startsWith('u-goal-'), onOpenWorkspaceFile, onBeforeToggle, children }: { sessionId: string; id: string; preview?: boolean; arrivalId?: string; parts: ViewMessage['parts']; fileSelections?: SourceSelection[]; quote?: MessageQuote; quotes?: MessageQuote[]; onViewQuoteSource?: (quote: MessageQuote) => void; goal?: boolean; template?: { name: string; previewUrl?: string }; pending?: boolean; local?: boolean; onOpenWorkspaceFile?: OpenWorkspaceFile; onBeforeToggle?: () => void; children: ReactNode }) {
  const { t } = useTranslation()
  const renderMarkdown = usePrefs(s => s.renderUserMarkdown)
  const previewExpanded = useContext(PreviewExpandedContext)
  const searchMatch = useSessions(state => { const match = state.views[sessionId]?.searchMatch; return match?.messageId === id ? match : undefined })
  const visible = visibleUserParts(parts)
  const fileParts = visible.filter((part): part is FilePart => part.type === 'file')
  const bodies = visible.flatMap(part => part.type === 'text' ? [part.text] : [])
  const legacy = !local && !fileSelections.length && !fileParts.some(part => part.fileSelection) && bodies.length === 1
    ? splitLegacyFileSelections(bodies[0]!, fileParts) : undefined
  const display = (legacy ? [legacy.body] : bodies).map(splitDesignPreference)
  const preference = display.map(part => part.preference).filter(Boolean).join('\n')
  const preferenceTags = preference ? splitDesignPreferenceTags(preference) : []
  const nodes = visible.filter(part => part.type === 'canvas_node')
  const attachedQuotes = messageQuotes({ quote, quotes })
  const selections = legacy ? legacy.entries.filter(entry => !entry.file).map(entry => entry.selection) : fileSelections
  const hasAttachments = Boolean(nodes.length || fileParts.length || selections.length || attachedQuotes.length)
  const text = display.map(part => browserDisplay(part.body)).filter(Boolean)
  const hasChips = Boolean(template || preferenceTags.length)
  return <div className={`chat-message ml-12 flex min-w-0 max-w-[calc(100%_-_3rem)] flex-col items-end gap-1 self-end${pending ? ' opacity-70' : ''}${hasAttachments ? ' w-full' : ''}`} data-message-id={preview ? undefined : id} data-preview-id={preview ? id || undefined : undefined} data-role="user" data-message-arrival={arrivalId}>
    {hasChips && <div className="flex max-w-full flex-col items-end gap-1">
      {hasChips && <div className="flex max-w-full flex-wrap justify-end gap-1">
        {template && <div className={contextChipClass} role="group" aria-label={t('design.template')}>
          <TemplateChipPreview previewUrl={template.previewUrl} />
          <span className="min-w-0 truncate">{template.name}</span>
        </div>}
        {preferenceTags.map((tag, index) => <div className={contextChipClass} role="note" aria-label={`${t('design.preference.header')} ${index + 1}`} title={tag} key={`${tag}-${index}`}>
          <span className="min-w-0 truncate">{tag}</span>
        </div>)}
      </div>}
    </div>}
    {hasAttachments && <div className="message-attachments attachment-grid">
      {nodes.map(part => <div className="attachment-card" data-attachment-kind="canvas" role="note" title={part.title} aria-label={part.title} key={'canvas:' + part.id}>
        <span className="attachment-card-preview"><HugeiconsIcon icon={Layers01Icon} size={20} /></span>
        <span className="attachment-card-title">{part.title}</span>
      </div>)}
      {selections.map((s, i) => <FileSelectionCard key={i} selection={s} />)}
      {fileParts.map((part, index) => {
        const selection = part.fileSelection ?? legacy?.entries.find(entry => entry.file === part)?.selection
        if (selection) return <FileSelectionCard key={part.uri} selection={selection} onOpenSnapshot={onOpenWorkspaceFile && (() => onOpenWorkspaceFile(part.uri, { label: part.name, fileRef: part.fileRef, mode: 'content' }))} />
        const image = isImageFile(part.name)
        if (part.browserAnnotation) return <div className="attachment-card" data-attachment-kind="annotation" key={'annotation:' + part.uri}><BrowserAnnotationAttachment annotation={part.browserAnnotation}
          source={local && !part.fileRef ? { kind: 'host', uri: part.uri } : { kind: 'workspace', sessionId, path: part.uri, fileRef: part.fileRef }} /></div>
        const content = <>
          <span className="attachment-card-preview">{image
            ? <AttachmentImage source={local && !part.fileRef ? { kind: 'host', uri: part.uri } : { kind: 'workspace', sessionId, path: part.uri, fileRef: part.fileRef }} name={part.name} />
            : <FileTypeIcon path={part.name} size={20} />}</span>
          <span className="attachment-card-title">{part.name}</span>
        </>
        // 保留 Office/PDF 的来源预览门禁；图片只由自身缩略图打开放大。
        return !image && onOpenWorkspaceFile && OFFICE_ATTACHMENT.test(part.name)
          ? <button type="button" className="attachment-card" data-attachment-kind="file" title={part.name} aria-label={part.name} key={`file:${part.uri}-${index}`} onClick={() => onOpenWorkspaceFile(part.uri, { label: part.name, fileRef: part.fileRef })}>{content}</button>
          : <div className="attachment-card" data-attachment-kind={image ? 'image' : 'file'} role="note" title={part.name} aria-label={part.name} key={`file:${part.uri}-${index}`}>{content}</div>
      })}
      {attachedQuotes.map((item, index) => <MessageQuoteCard compact key={'quote:' + index} quote={item} onViewSource={onViewQuoteSource} />)}
    </div>}
    {goal && text.length > 0 && <div className="user-message-goal" role="note" aria-label={t('goal.label')}><GoalIcon /><span>{t('goal.label')}</span></div>}
    {text.length > 0 && <UserMessageBubble key={`${sessionId}:${id}`} text={text.join('\n\n')} markdown={renderMarkdown} initiallyExpanded={previewExpanded?.has(id)} onExpandedChange={preview && id ? open => { if (open) previewExpanded?.add(id); else previewExpanded?.delete(id) } : undefined} onBeforeToggle={onBeforeToggle} revealKey={searchMatch}>
      {text.map((body, index) => renderMarkdown
        ? <UserMarkdownBody key={index} text={body} onOpen={onOpenWorkspaceFile} />
        : <span key={index}><MentionText text={body} onOpen={onOpenWorkspaceFile} /></span>)}
    </UserMessageBubble>}
    {children}
  </div>
}

const HistoryPreviewRow = memo(function HistoryPreviewRow({ line }: { line: NonNullable<SessionView['readingPreview']>[number] }) {
  if (line.role !== 'assistant') return <p data-preview-id={line.id} className="whitespace-pre-wrap wrap-break-word">{line.text}</p>
  return <div data-preview-id={line.id} className="min-w-0">
    <AssistantTextPreview id={line.id} text={line.text} />
  </div>
})

/** 偏好开启时的气泡正文。代码块里的 @路径 保持代码，不画成文件标记。 */
function UserMarkdownBody({ text, onOpen }: { text: string; onOpen?: OpenWorkspaceFile }) {
  return parseUserMarkdown(text).map((block, index) => {
    if (block.type === 'code') return <CodeSnippet key={index} language={block.language} code={block.text} compact />
    if (block.type === 'heading') return <div key={index} role="heading" aria-level={block.level} data-heading={block.level} className="user-markdown-heading">{block.children.map((inline, inlineIndex) => <MarkdownInline key={inlineIndex} inline={inline} onOpen={onOpen} />)}</div>
    return <div key={index} className="whitespace-pre-wrap wrap-break-word">{block.lines.map((line, lineIndex) => <Fragment key={lineIndex}>
      {lineIndex > 0 && '\n'}
      {line.map((inline, inlineIndex) => <MarkdownInline key={inlineIndex} inline={inline} onOpen={onOpen} />)}
    </Fragment>)}</div>
  })
}

function MarkdownInline({ inline, onOpen }: { inline: UserMarkdownInline; onOpen?: OpenWorkspaceFile }) {
  if (inline.type === 'code') return <code className="user-markdown-inline-code">{inline.text}</code>
  if (inline.type === 'strong') return <strong>{inline.children.map((child, index) => <MarkdownInline key={index} inline={child} onOpen={onOpen} />)}</strong>
  return <MentionText text={inline.text} onOpen={onOpen} />
}

function MentionText({ text, onOpen }: { text: string; onOpen?: OpenWorkspaceFile }) {
  return mentionSegments(text).map((segment, index) => segment.type === 'text'
    ? <Fragment key={index}>{segment.text}</Fragment>
    : <MentionChip key={index} path={segment.path} raw={segment.raw} onOpen={onOpen} />)
}

/** 正文里的 @路径 画成 chip：工作区文件可点开右栏预览；目录和没有打开入口的地方只是标记。复制和复用仍用原文 */
function MentionChip({ path, raw, onOpen }: { path: string; raw: string; onOpen?: OpenWorkspaceFile }) {
  const className = 'mx-0.5 inline-flex max-w-full items-baseline rounded-md border px-1.5 py-0.5 align-baseline text-[0.9em] leading-tight'
  if (!onOpen || path.endsWith('/')) return <span className={className} data-mention={path}>{raw}</span>
  return <button type="button" className={className + ' cursor-pointer select-text'} data-mention={path} title={path} onClick={() => onOpen(path)}>{raw}</button>
}

const STEER_WAIT_KEYS = { approval: 'session.steer.waitApproval', question: 'session.steer.waitQuestion', compact: 'session.steer.waitCompact', model: 'session.steer.waitModel' } as const

/** 已送达引擎、等待插入本轮的消息：固定在消息流末尾，说明在等什么；审批和提问可以直接跳过去处理 */
function PendingSteers({ view, onOpenWorkspaceFile, onViewQuoteSource }: { view: SessionView; onOpenWorkspaceFile?: OpenWorkspaceFile; onViewQuoteSource?: (quote: MessageQuote) => void }) {
  const { t } = useTranslation()
  const { stopScroll } = useStickToBottomContext()
  const serverLabels = useServerLabels()
  const steers = pendingSteers(view)
  const count = steers.length
  if (!count) return null
  const reason = steerWaitReason(view, serverLabels)
  const detail = reason.kind === 'tool' ? t('session.steer.waitTool', { tool: [t('tools.actions.' + reason.action), reason.summary].filter(Boolean).join(' ') })
    : reason.kind === 'agent' ? t('session.steer.waitAgent', { task: reason.summary || t('tools.actions.agent') })
    : t(STEER_WAIT_KEYS[reason.kind])
  const target = reason.kind === 'approval' || reason.kind === 'question' ? reason.kind : undefined
  const reveal = () => document.querySelector<HTMLElement>(target === 'question' ? '[data-interaction="question"], [data-interaction="production-revision"]' : `[data-interaction="${target}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  return steers.map((message, index) => <UserMessage
    key={message.id}
    sessionId={view.id}
    id={`steer:${message.id}`}
    quote={message.quote} quotes={message.quotes}
    onViewQuoteSource={onViewQuoteSource}
    onBeforeToggle={stopScroll}
    pending
    onOpenWorkspaceFile={onOpenWorkspaceFile}
    parts={[
      ...(message.canvasNodes ?? []).map(node => ({ type: 'canvas_node' as const, ...node })),
      ...(message.text ? [{ type: 'text' as const, text: message.text }] : []),
      ...message.attachments.map(file => ({ type: 'file' as const, name: file.name, uri: file.path, fileRef: file.fileRef, fileSelection: file.fileSelection, ...(file.browserAnnotation ? { browserAnnotation: file.browserAnnotation } : {}) })),
    ]}
  >
    {index === count - 1 && <div className="message-footer max-w-full" data-role="user" role="status">
      <Spinner className="size-3 shrink-0" />
      <span className="min-w-0 truncate" title={detail}>{t('session.steer.queued')} · {detail}</span>
      {target && <Button variant="link" size="xs" className="h-auto shrink-0 p-0" onClick={reveal}>{t(target === 'approval' ? 'session.steer.goApproval' : 'session.steer.goQuestion')}</Button>}
    </div>}
  </UserMessage>)
}

const MessageRow = memo(function MessageRow({ restoreCalls, sessionId, index, messageId, arrivalId, template, previousAt, continued, streaming, submitting, running, cwd, onOpenFile, onOpenWorkspaceFile, onOpenBrowser, onAddToChat, inlineGeneratedImages, imageCalls, imageGroupKey, selectedImageId, onSelectImage, videoCalls, videoGroupKey, selectedVideoId, onSelectVideo, summariesEnabled, onReuseMessage, onResendMessage, onQuoteMessage, onViewQuoteSource, onOpenFeedback, onBeforeToggle }: MessageRowProps) {
  const { t } = useTranslation()
  const memory = useSessions(s => { const m = s.views[sessionId]?.readingMemory; return m?.sessionId === sessionId ? m : undefined })
  const [historyOpen, setHistoryOpen] = useState(false)
  const rememberHistory = useCallback((open: boolean) => {
    setHistoryOpen(open)
    if (open) memory?.expanded.add(messageId)
    else memory?.expanded.delete(messageId)
  }, [memory, messageId])
  const readSteps = useSessions(s => s.readSteps)
  const loadSteps = useCallback(() => readSteps(sessionId, messageId), [readSteps, sessionId, messageId])
  // 按位置取消息并核对 id：分页替换整页时位置会变，但那时行本身也会被重建
  const message = useSessions((s) => {
    const m = s.views[sessionId]?.messages[index]
    return m && m.id === messageId ? m : undefined
  })
  const deliveries = useSessions(useShallow(s => { const view = s.views[sessionId]; return view ? messageDeliveries(view.messages, view.deliveries, messageId) : [] }))
  const sessionFiles = useSessions(s => s.views[sessionId]?.files)
  const tasks = useSessions(s => s.views[sessionId]?.tasks)
  const taskSubjects = useSessions(useShallow(s => sessionTaskSubjects(s.views[sessionId])))
  const searchSelection = useSessions(s => s.views[sessionId]?.searchMatch?.messageId === messageId ? s.views[sessionId]?.searchMatch : undefined)
  const toolCalls = useSessions(
    useShallow((s) => {
      const v = s.views[sessionId]
      const m = v?.messages[index]
      return v && m && m.id === messageId ? pickToolCalls(v.toolCalls, m.parts) : NO_TOOLS
    }),
  )
  useEffect(() => {
    if (message?.endedAt === undefined) { memory?.expanded.delete(messageId); setHistoryOpen(false) }
  }, [message?.endedAt, memory, messageId])
  if (!message) return null
  if (message.role === 'assistant' && !message.deferredSteps && !message.files?.length && !deliveries.length && message.parts.length > 0 && message.parts.every(part => part.type === 'history_notice')) return null
  const day = messageDay(message.at)
  const quote = messageQuote(sessionId, message)
  const onQuote = onQuoteMessage && quote ? () => onQuoteMessage(quote) : undefined
  return (
    <Fragment>
      {day && day !== messageDay(previousAt) && <MessageDateSeparator at={message.at} />}
      {message.role === 'user' ? (
        <UserMessage sessionId={sessionId} id={message.id} arrivalId={message.origin?.type !== 'steer' && arrivalId === message.queueMessageId ? arrivalId : undefined} parts={message.parts} quote={message.quote} quotes={message.quotes} onViewQuoteSource={onViewQuoteSource} template={template} onOpenWorkspaceFile={onOpenWorkspaceFile} onBeforeToggle={onBeforeToggle}>
          {submitting ? <div className="message-footer" data-role="user" role="status"><Spinner className="size-3" />{t('session.queue.submitting')}</div> : <MessageFooter message={message} onReuse={onReuseMessage} onResend={onResendMessage} onQuote={onQuote} />}
        </UserMessage>
      ) : isSystemRecord(message) && visibleSystemParts(message).length > 0 ? (
        // 独立压缩记录只显示简短信息行，不附带时间和复制按钮。只有历史兼容提醒时不占行。
        <div className="chat-message flex min-w-0 flex-col" data-message-id={message.id} data-role="system">
          {visibleSystemParts(message).map((part, partIndex) =>
            part.type === 'compaction' ? <CompactionNotice key={partIndex} part={part} /> : <ErrorNotice key={partIndex} part={part} />,
          )}

        </div>
      ) : (
        <div className="chat-message flex min-w-0 flex-col gap-0.5" data-message-id={message.id} data-role="assistant">
          {/* 这一轮不是用户发起的：标出是哪个后台任务唤醒了它 */}
          {message.origin?.type === 'notification' && <ContinuationNotice tasks={message.origin.tasks} />}
          <div className="flex min-w-0 flex-col gap-2">
            <AssistantMessageBoundary messageId={message.id} parts={message.parts} streaming={streaming}>
              <AssistantMessage restoreCalls={restoreCalls} initiallyOpen={Boolean(restoreCalls || memory?.expanded.has(messageId))} loadSteps={message.deferredSteps ? loadSteps : undefined} sessionId={sessionId} parts={message.parts} toolCalls={toolCalls} tasks={tasks} taskSubjects={taskSubjects} streaming={streaming} running={running} completed={!streaming && message.endedAt !== undefined && !continued} searchSelection={searchSelection} onHistoryOpenChange={rememberHistory} cwd={cwd} files={sessionFiles?.length ? sessionFiles : message.files} onOpenWorkspaceFile={onOpenWorkspaceFile} onOpenBrowser={onOpenBrowser} inlineGeneratedImages={inlineGeneratedImages} imageCalls={imageCalls} selectedImageId={selectedImageId} onSelectImage={imageGroupKey ? imageId => onSelectImage(imageGroupKey, imageId) : undefined} videoCalls={videoCalls} selectedVideoId={selectedVideoId} onSelectVideo={videoGroupKey ? videoId => onSelectVideo(videoGroupKey, videoId) : undefined} summariesEnabled={summariesEnabled} />
              {deliveries.length > 0 && <DeliverableCards deliveries={deliveries} sessionId={sessionId} cwd={cwd} onOpenFile={onOpenWorkspaceFile} onOpenBrowser={onOpenBrowser} onAddToChat={onAddToChat} />}
            </AssistantMessageBoundary>
          </div>
          {/* 页脚位固定在回复底部：结束后是时间、用时、复制和反馈；运行中的活动行由转录在卡片之后统一挂，这里不放 */}
          {!streaming && (message.parts.length > 0 || message.files?.length) ? <MessageFooter message={message} toolCalls={toolCalls} historyOpen={historyOpen} continued={continued} onQuote={onQuote} onFeedback={onOpenFeedback} /> : null}
        </div>
      )}
    </Fragment>
  )
})
