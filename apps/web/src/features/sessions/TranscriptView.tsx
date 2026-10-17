/**
 * [INPUT]: 依赖会话 store 的消息与工具状态、transcript 派生逻辑及共享消息组件。
 * [OUTPUT]: 导出 TranscriptView、pickToolCalls 与 OpenWorkspaceFile。
 * [POS]: 会话消息流组合层；维护历史区间与滚动锚点，按消息隔离流式订阅。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { StickToBottom, useStickToBottomContext } from 'use-stick-to-bottom'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowDown01Icon, File01Icon, Layers01Icon } from '@hugeicons/core-free-icons'
import { isImageFile, type DesignCatalogItem, type MessagePart, type SessionFileChange } from '@monkeyai/protocol'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Empty, EmptyDescription, EmptyHeader } from '@monkeyai/ui/components/empty'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { RadioGroup, RadioGroupItem } from '@monkeyai/ui/components/radio-group'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { Answer, Question } from '@/services/acp'
import { describeTool } from '@/entities/tool-call/presentation'
import { useServerLabels } from '@/entities/tool-call/server-labels'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import type { FileOpenMode } from '@/entities/session-file/ChangedFileList'
import { friendlyError } from '@/shared/errors'
import { useSessions, type PermissionAsk, type QuestionAsk, type SessionView, type ViewMessage, type ViewToolCall } from './store'
import { AssistantMessage } from './AssistantMessage'
import { CompactionNotice } from './CompactionNotice'
import { ContinuationNotice } from './ContinuationNotice'
import { ErrorNotice } from './ErrorNotice'
import { AssistantMessageBoundary } from './AssistantMessageBoundary'
import { MessageDateSeparator, MessageFooter, messageDay } from './MessageMetadata'
import { ReplyFiles } from './ReplyFiles'
import { submittingMessage, userMessageBody, visibleUserParts } from './transcript'
import { mentionSegments } from './mention-query'
import { pendingSteers, steerWaitReason } from './steer-wait'

// 消息流。每条消息是一个 memo 过的行，只订阅自己的消息对象和用到的工具卡片；
// 流式期间一个 chunk 只让正在生成的那条重渲染，其它行的 props 和订阅结果都不变。
// 历史是一段连续区间：滚到顶部附近自动往前拼一页，滚到底部附近自动往后拼一页，用户看不到分页。
// 往前拼接时以一条新旧都有的消息为锚，把它在视口里的位置补回去；离开最新位置时底部浮出"回到最新"。

const NO_TOOLS: Record<string, ViewToolCall> = {}
/** 哨兵离视口这么近就开始拼接下一页 */
const PREFETCH_PX = 240
/** 跳转后消息顶部离容器边缘的空隙 */
const JUMP_OFFSET_PX = 12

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
const rowOf = (scroller: HTMLElement, id: string) => scroller.querySelector<HTMLElement>(`[data-message-id="${escapeId(id)}"]`)

type ReuseMessage = (message: ViewMessage) => void
type FilePart = Extract<MessagePart, { type: 'file' }>

/** 正文里 @ 引用的工作区文件：点 chip 在右栏预览 */
export type OpenWorkspaceFile = (path: string, options?: { label?: string }) => void

export function TranscriptView({ view, onOpenFile, onOpenWorkspaceFile, onReuseMessage, questionShownElsewhere = false }: { view: SessionView; onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void; onOpenWorkspaceFile?: OpenWorkspaceFile; onReuseMessage?: ReuseMessage; /** 页面正以别的形式（设计会话的风格卡片）显示这个提问，这里就不再出问题卡 */ questionShownElsewhere?: boolean }) {
  // 按会话重挂滚动容器：库里 initial 只对容器第一次长高生效，复用容器会让之后每次打开都走 resize 的弹簧动画，从顶部滑到底。
  // 历史内容挂载后不应再变高（代码块高亮前后同高），只有流式输出才持续增长：流式用 smooth 滑着跟，其它情况 instant，
  // 这样挂载后若还有什么在长高会直接以跳动暴露出来，而不是被动画盖住。
  const streaming = view.newerCursor === null && view.status === 'running'
  return (
    <StickToBottom key={view.id} className="relative min-h-0 flex-1" resize={streaming ? 'smooth' : 'instant'} initial="instant">
      <TranscriptContent view={view} onOpenFile={onOpenFile} onOpenWorkspaceFile={onOpenWorkspaceFile} onReuseMessage={onReuseMessage} questionShownElsewhere={questionShownElsewhere} />
      <LatestPill view={view} />
    </StickToBottom>
  )
}

function TranscriptContent({ view, onOpenFile, onOpenWorkspaceFile, onReuseMessage, questionShownElsewhere }: { view: SessionView; onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void; onOpenWorkspaceFile?: OpenWorkspaceFile; onReuseMessage?: ReuseMessage; questionShownElsewhere: boolean }) {
  const { t } = useTranslation()
  const { scrollRef, escapedFromLock, stopScroll } = useStickToBottomContext()
  const answer = useSessions((s) => s.answer)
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
  const submission = atLatest ? submittingMessage(view.queue) : undefined
  const submitting = atLatest ? submittingMessage(view.queue, view.messages) : undefined
  const running = atLatest && view.status === 'running'
  const waiting = running && !submission && !view.ask && !view.question

  // 往前拼接或从前端丢页时，区间的第一条会变：渲染前找一条新旧都有的消息记下它的位置，提交后把位移补回去，视口里的内容不动。
  const firstId = view.messages[0]?.id
  const previousFirst = useRef<string | undefined>(undefined)
  const anchor = useRef<{ id: string; top: number } | null>(null)
  if (previousFirst.current !== firstId) {
    const scroller = scrollRef.current
    const candidate = previousFirst.current && view.messages.some((m) => m.id === previousFirst.current) ? previousFirst.current : firstId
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

  // 大纲要求滚到某条消息：先解除贴底锁，再把它滚到顶部留一点空隙；目标不在区间里就等换页，换页后仍找不到就放弃。
  // 换区间后内容可能变短，浏览器把滚动位置夹到新的底部，贴底库会在下一帧的 ResizeObserver 回调里判定"在底部"重新上锁；
  // 解锁和滚动推迟两帧，等它处理完这次尺寸变化再做，否则后面每拼一页都会被拉回底部。
  // 目标要等滚完再清：清掉会触发重渲染并执行这个 effect 的清理，把还没跑的那两帧一起取消掉。
  const target = view.scrollTarget
  useEffect(() => {
    const scroller = scrollRef.current
    if (!target || !scroller || view.loading) return
    if (!rowOf(scroller, target.messageId)) {
      clearScrollTarget(view.id)
      return
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const row = rowOf(scroller, target.messageId)
        if (row) {
          stopScroll()
          const reduceMotion = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
          const top = scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - JUMP_OFFSET_PX
          scroller.scrollTo({ top: Math.max(0, top), behavior: reduceMotion ? 'auto' : 'smooth' })
        }
        clearScrollTarget(view.id)
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [target, view.loading, view.id, scrollRef, stopScroll, clearScrollTarget])
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || typeof IntersectionObserver !== 'function') return
    const observer = new IntersectionObserver(() => checkRef.current(), { root: scroller, rootMargin: `${PREFETCH_PX}px 0px` })
    if (topRef.current) observer.observe(topRef.current)
    if (bottomRef.current) observer.observe(bottomRef.current)
    return () => observer.disconnect()
  }, [scrollRef])

  return (
    <StickToBottom.Content scrollClassName="chat-scroll" className="chat-column flex flex-col gap-4 py-6">
      <div ref={topRef} className="chat-sentinel" aria-hidden="true" />
      {(view.loading === 'older' || view.loading === 'latest' || view.loading === 'jump') && (
        <div className="chat-history-status flex justify-center" role="status" aria-label={t('session.loading')}>
          <Spinner />
        </div>
      )}
      {view.historyError && (
        <p role="alert" className="flex items-center justify-center gap-2 text-sm text-destructive">
          {friendlyError(view.historyError, t)}
          <Button variant="link" size="xs" onClick={() => void showLatest(view.id)}>
            {t('session.retry')}
          </Button>
        </p>
      )}

      {view.messages.length === 0 && !submitting && !view.loading && (
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{t('session.empty')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {view.messages.map((m, i) => (
        <MessageRow
          key={m.id}
          sessionId={view.id}
          index={i}
          messageId={m.id}
          template={m.id === firstUserId ? template : undefined}
          previousAt={view.messages[i - 1]?.at}
          streaming={running && !submission && i === last}
          submitting={Boolean(submission && m.id === view.queue?.submittingMessageId)}
          waiting={waiting && i === last}
          running={running}
          cwd={view.cwd}
          onOpenFile={onOpenFile}
          onOpenWorkspaceFile={onOpenWorkspaceFile}
          onReuseMessage={onReuseMessage}
        />
      ))}
      {submitting && <UserMessage
        sessionId={view.id}
        id={`submitting:${submitting.id}`}
        onOpenWorkspaceFile={onOpenWorkspaceFile}
        template={view.messages.length === 0 && view.olderCursor === null ? template : undefined}
        parts={[
          ...(submitting.text ? [{ type: 'text' as const, text: submitting.text }] : []),
          ...submitting.attachments.map(file => ({ type: 'file' as const, name: file.name, uri: file.path })),
        ]}
      >
        <div className="message-footer" data-role="user" role="status"><Spinner className="size-3" />{t(view.queue?.preparing ? 'composer.activity.preparing' : 'session.queue.submitting')}</div>
      </UserMessage>}
      {atLatest && view.ask && <PermissionCard ask={view.ask} cwd={view.cwd} onAnswer={(optionId) => answer(view.id, optionId)} />}
      {atLatest && view.question && !questionShownElsewhere && <QuestionCard ask={view.question} onSubmit={(answers) => answerQuestion(view.id, answers)} onSkip={() => dismissQuestion(view.id)} />}
      {atLatest && <PendingSteers view={view} onOpenWorkspaceFile={onOpenWorkspaceFile} />}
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
      <div ref={bottomRef} className="chat-sentinel" aria-hidden="true" />
    </StickToBottom.Content>
  )
}

/** 离开最新位置时浮出的入口：滚上去了就滚回底部，区间不在最新或有新消息就先回到最新页 */
function LatestPill({ view }: { view: SessionView }) {
  const { t } = useTranslation()
  const { isAtBottom, scrollToBottom } = useStickToBottomContext()
  const showLatest = useSessions((s) => s.showLatest)
  const away = view.newerCursor !== null || view.newMessages
  if (!away && isAtBottom) return null
  return (
    <div className="chat-latest">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="chat-latest-button"
        onClick={() => {
          const ready = away ? showLatest(view.id) : Promise.resolve()
          void ready.then(() => scrollToBottom('smooth'))
        }}
      >
        <HugeiconsIcon icon={ArrowDown01Icon} size={14} />
        {t(view.newMessages ? 'session.newMessages' : 'session.latest')}
      </Button>
    </div>
  )
}

interface MessageRowProps {
  sessionId: string
  index: number
  messageId: string
  template?: { name: string; previewUrl?: string }
  previousAt: number | undefined
  streaming: boolean
  submitting: boolean
  waiting: boolean
  running: boolean
  cwd: string
  onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void
  onOpenWorkspaceFile?: OpenWorkspaceFile
  /** 稳定引用：行是 memo 的，每次渲染换一个函数会让所有行重画 */
  onReuseMessage?: ReuseMessage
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

function UserMessage({ sessionId, id, parts, template, pending, onOpenWorkspaceFile, children }: { sessionId: string; id: string; parts: ViewMessage['parts']; template?: { name: string; previewUrl?: string }; pending?: boolean; onOpenWorkspaceFile?: OpenWorkspaceFile; children: ReactNode }) {
  const { t } = useTranslation()
  const visible = visibleUserParts(parts)
  const preference = visible.flatMap(part => part.type === 'text' ? [splitDesignPreference(part.text).preference] : []).filter(Boolean).join('\n')
  const preferenceTags = preference ? splitDesignPreferenceTags(preference) : []
  const nodes = visible.filter(part => part.type === 'canvas_node')
  // filter 里带上 isImageFile 的条件后 TypeScript 推不出类型谓词，先按类型分出文件段再按扩展名分组
  const fileParts = visible.filter((part): part is FilePart => part.type === 'file')
  const files = fileParts.filter(part => !isImageFile(part.name))
  const images = fileParts.filter(part => isImageFile(part.name))
  const text = visible.flatMap(part => part.type === 'text' ? [splitDesignPreference(part.text).body] : []).filter(Boolean)
  const hasChips = Boolean(template || preferenceTags.length || nodes.length || files.length)
  return <div className={`chat-message ml-12 flex min-w-0 max-w-[calc(100%_-_3rem)] flex-col items-end gap-1 self-end${pending ? ' opacity-70' : ''}`} data-message-id={id} data-role="user">
    {(hasChips || images.length > 0) && <div className="flex max-w-full flex-col items-end gap-1">
      {hasChips && <div className="flex max-w-full flex-wrap justify-end gap-1">
        {template && <div className={contextChipClass} role="group" aria-label={t('design.template')}>
          {template.previewUrl && <img src={template.previewUrl} alt="" className="h-6 w-5 shrink-0 rounded object-cover" />}
          <span className="min-w-0 truncate">{template.name}</span>
        </div>}
        {preferenceTags.map((tag, index) => <div className={contextChipClass} role="note" aria-label={`${t('design.preference.header')} ${index + 1}`} title={tag} key={`${tag}-${index}`}>
          <span className="min-w-0 truncate">{tag}</span>
        </div>)}
        {nodes.map(part => <div className={contextChipClass} role="note" title={part.title} aria-label={part.title} key={part.id}>
          <HugeiconsIcon icon={Layers01Icon} size={14} className="shrink-0" />
          <span className="min-w-0 truncate">{part.title}</span>
        </div>)}
        {files.map((part, index) => {
          const content = <>
            <HugeiconsIcon icon={File01Icon} size={14} className="shrink-0" />
            <span className="min-w-0 truncate">{part.name}</span>
          </>
          // 只有 office/PDF 附件可点开右栏工作区预览；其余保持纯标记
          return onOpenWorkspaceFile && OFFICE_ATTACHMENT.test(part.name)
            ? <button type="button" className={contextChipClass + ' cursor-pointer appearance-none hover:bg-accent/40'} title={part.name} aria-label={part.name} key={`${part.uri}-${index}`} onClick={() => onOpenWorkspaceFile(part.uri, { label: part.name })}>{content}</button>
            : <div className={contextChipClass} role="note" title={part.name} aria-label={part.name} key={`${part.uri}-${index}`}>{content}</div>
        })}
      </div>}
      {images.length > 0 && <div className="flex max-w-full flex-wrap justify-end gap-1">
        {images.map((part, index) => (
          // 附件在会话工作区里，经运行时按 file: URI 读成 data URL；进入视口才加载
          <AttachmentImage key={`${part.uri}-${index}`} source={{ kind: 'workspace', sessionId, path: part.uri }} name={part.name} />
        ))}
      </div>}
    </div>}
    {text.length > 0 && <div className="flex min-w-0 max-w-full flex-col gap-2 rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-base whitespace-pre-wrap wrap-break-word text-primary-foreground">
      {text.map((body, index) => <span key={index}>{mentionSegments(body).map((segment, segmentIndex) => segment.type === 'text'
        ? <Fragment key={segmentIndex}>{segment.text}</Fragment>
        : <MentionChip key={segmentIndex} path={segment.path} raw={segment.raw} onOpen={onOpenWorkspaceFile} />)}</span>)}
    </div>}
    {children}
  </div>
}

/** 正文里的 @路径 画成 chip：工作区文件可点开右栏预览；目录和没有打开入口的地方只是标记。复制和复用仍用原文 */
function MentionChip({ path, raw, onOpen }: { path: string; raw: string; onOpen?: OpenWorkspaceFile }) {
  const className = 'mx-0.5 inline-flex max-w-full items-baseline rounded-md border border-primary-foreground/20 bg-background/10 px-1.5 py-0.5 align-baseline text-[0.9em] leading-tight'
  if (!onOpen || path.endsWith('/')) return <span className={className} data-mention={path}>{raw}</span>
  return <button type="button" className={className + ' cursor-pointer hover:bg-background/20'} data-mention={path} title={path} onClick={() => onOpen(path)}>{raw}</button>
}

const STEER_WAIT_KEYS = { approval: 'session.steer.waitApproval', question: 'session.steer.waitQuestion', compact: 'session.steer.waitCompact', model: 'session.steer.waitModel' } as const

/** 已送达引擎、等待插入本轮的消息：固定在消息流末尾，说明在等什么；审批和提问可以直接跳过去处理 */
function PendingSteers({ view, onOpenWorkspaceFile }: { view: SessionView; onOpenWorkspaceFile?: OpenWorkspaceFile }) {
  const { t } = useTranslation()
  const { scrollToBottom } = useStickToBottomContext()
  const serverLabels = useServerLabels()
  const steers = pendingSteers(view)
  const count = steers.length
  const seen = useRef(count)
  // 新送达一条时滚到底，让用户看到它去了哪里
  useEffect(() => {
    if (count > seen.current) void scrollToBottom('smooth')
    seen.current = count
  }, [count, scrollToBottom])
  if (!count) return null
  const reason = steerWaitReason(view, serverLabels)
  const detail = reason.kind === 'tool' ? t('session.steer.waitTool', { tool: [t('tools.actions.' + reason.action), reason.summary].filter(Boolean).join(' ') })
    : reason.kind === 'agent' ? t('session.steer.waitAgent', { task: reason.summary || t('tools.actions.agent') })
    : t(STEER_WAIT_KEYS[reason.kind])
  const target = reason.kind === 'approval' || reason.kind === 'question' ? reason.kind : undefined
  const reveal = () => document.querySelector<HTMLElement>(`[data-interaction="${target}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  return steers.map((message, index) => <UserMessage
    key={message.id}
    sessionId={view.id}
    id={`steer:${message.id}`}
    pending
    onOpenWorkspaceFile={onOpenWorkspaceFile}
    parts={[
      ...(message.canvasNodes ?? []).map(node => ({ type: 'canvas_node' as const, ...node })),
      ...(message.text ? [{ type: 'text' as const, text: message.text }] : []),
      ...message.attachments.map(file => ({ type: 'file' as const, name: file.name, uri: file.path })),
    ]}
  >
    {index === count - 1 && <div className="message-footer max-w-full" data-role="user" role="status">
      <Spinner className="size-3 shrink-0" />
      <span className="min-w-0 truncate" title={detail}>{t('session.steer.queued')} · {detail}</span>
      {target && <Button variant="link" size="xs" className="h-auto shrink-0 p-0" onClick={reveal}>{t(target === 'approval' ? 'session.steer.goApproval' : 'session.steer.goQuestion')}</Button>}
    </div>}
  </UserMessage>)
}

const MessageRow = memo(function MessageRow({ sessionId, index, messageId, template, previousAt, streaming, submitting, waiting, running, cwd, onOpenFile, onOpenWorkspaceFile, onReuseMessage }: MessageRowProps) {
  const { t } = useTranslation()
  // 按位置取消息并核对 id：分页替换整页时位置会变，但那时行本身也会被重建
  const message = useSessions((s) => {
    const m = s.views[sessionId]?.messages[index]
    return m && m.id === messageId ? m : undefined
  })
  const toolCalls = useSessions(
    useShallow((s) => {
      const v = s.views[sessionId]
      const m = v?.messages[index]
      return v && m && m.id === messageId ? pickToolCalls(v.toolCalls, m.parts) : NO_TOOLS
    }),
  )
  if (!message) return null
  const day = messageDay(message.at)
  return (
    <Fragment>
      {day && day !== messageDay(previousAt) && <MessageDateSeparator at={message.at} />}
      {message.role === 'user' ? (
        <UserMessage sessionId={sessionId} id={message.id} parts={message.parts} template={template} onOpenWorkspaceFile={onOpenWorkspaceFile}>
          {submitting ? <div className="message-footer" data-role="user" role="status"><Spinner className="size-3" />{t('session.queue.submitting')}</div> : <MessageFooter message={message} onReuse={onReuseMessage} />}
        </UserMessage>
      ) : message.parts.length > 0 && message.parts.every((part) => part.type === 'compaction' || part.type === 'error') ? (
        // 只有系统注记的一条记录（空闲时的手动压缩，或一轮还没说话就失败）：只有分隔线，没有气泡和页脚。
        // 页脚的复制按钮只收正文，留着它就是个复制空串的按钮
        <div className="chat-message flex min-w-0 flex-col" data-message-id={message.id} data-role="system">
          {message.parts.map((part, partIndex) =>
            part.type === 'compaction' ? <CompactionNotice key={partIndex} part={part} /> : part.type === 'error' ? <ErrorNotice key={partIndex} part={part} /> : null,
          )}

        </div>
      ) : (
        <div className="chat-message flex min-w-0 flex-col gap-0.5" data-message-id={message.id} data-role="assistant">
          {/* 这一轮不是用户发起的：标出是哪个后台任务唤醒了它 */}
          {message.origin?.type === 'notification' && <ContinuationNotice tasks={message.origin.tasks} />}
          <div className="flex min-w-0 flex-col gap-2">
            <AssistantMessageBoundary messageId={message.id} parts={message.parts} streaming={streaming}>
              <AssistantMessage sessionId={sessionId} parts={message.parts} toolCalls={toolCalls} streaming={streaming} running={running} cwd={cwd} />
              {!streaming && message.files?.length ? <ReplyFiles files={message.files} cwd={cwd} onOpenFile={onOpenFile} /> : null}
            </AssistantMessageBoundary>
            {waiting && message.parts.length === 0 && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner />
                {t('session.thinking')}
              </div>
            )}
          </div>
          {!streaming && (message.parts.length > 0 || message.files?.length) ? <MessageFooter message={message} /> : null}
        </div>
      )}
    </Fragment>
  )
})

function PermissionCard({ ask, cwd, onAnswer }: { ask: PermissionAsk; cwd: string; onAnswer: (optionId: string) => void }) {
  const { t } = useTranslation()
  const tc = ask.toolCall
  const call: ViewToolCall = { id: tc.toolCallId, name: tc.name ?? '', title: tc.title ?? '', kind: tc.kind ?? 'other', status: 'pending', input: tc.rawInput }
  const labels = useServerLabels()
  const { action, summary, fullSummary } = describeTool(call, cwd, labels)
  const optionLabels: Record<string, string> = { allow_once: 'session.allow', allow_always: 'session.allowAlways', reject_once: 'session.reject' }
  return (
    <div className="mr-12 flex flex-col gap-3 rounded-lg border border-primary-text/40 bg-primary-text/5 p-3" data-interaction="approval">
      <div className="text-sm font-medium">{t('session.permissionTitle')}</div>
      <div className="flex items-center gap-2 text-xs">
        <span className="shrink-0 font-medium">{t('tools.actions.' + action)}</span>
        {summary && <span className="truncate text-muted-foreground" title={fullSummary}>{summary}</span>}
      </div>
      <ToolDetails call={call} cwd={cwd} approval />
      <div className="flex flex-wrap gap-2">
        {ask.options.map((o) => (
          <Button
            key={o.optionId}
            size="sm"
            variant={o.kind.startsWith('reject') ? 'outline' : o.kind === 'allow_always' ? 'secondary' : 'default'}
            onClick={() => onAnswer(o.optionId)}
          >
            {optionLabels[o.kind] ? t(optionLabels[o.kind]) : o.name}
          </Button>
        ))}
      </div>
    </div>
  )
}

const OTHER = '__other__'

/** 引擎的提问：单选用 RadioGroup，多选用 Checkbox，都带一个"其他"自由输入 */
function QuestionCard({ ask, onSubmit, onSkip }: { ask: QuestionAsk; onSubmit: (answers: Answer[]) => void; onSkip: () => void }) {
  const { t } = useTranslation()
  const [picked, setPicked] = useState<Record<number, string[]>>({})
  const [custom, setCustom] = useState<Record<number, string>>({})

  const selectedOf = (i: number) => picked[i] ?? []
  const toggle = (i: number, q: Question, label: string) =>
    setPicked((p) => {
      const cur = p[i] ?? []
      if (!q.multiSelect) return { ...p, [i]: [label] }
      return { ...p, [i]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] }
    })

  const complete = ask.questions.every((_, i) => {
    const sel = selectedOf(i)
    if (sel.includes(OTHER)) return (custom[i] ?? '').trim() !== ''
    return sel.length > 0
  })

  const submit = () => {
    onSubmit(
      ask.questions.map((q, i) => {
        const sel = selectedOf(i)
        const isCustom = sel.includes(OTHER)
        const selected = isCustom ? [...sel.filter((x) => x !== OTHER), (custom[i] ?? '').trim()] : sel
        return { header: q.header, question: q.question, selected, ...(isCustom ? { custom: true } : {}) }
      }),
    )
  }

  return (
    <div className="mr-12 flex flex-col gap-4 rounded-lg border border-primary-text/40 bg-primary-text/5 p-3" data-interaction="question">
      <div className="text-sm font-medium">{t('question.title')}</div>
      {ask.questions.map((q, i) => {
        const sel = selectedOf(i)
        const options = [
          ...q.options.map((o) => ({ value: o.label, label: o.label, description: o.description })),
          { value: OTHER, label: t('question.other'), description: undefined },
        ]
        return (
          <div key={i} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              {q.header && <Badge variant="secondary">{q.header}</Badge>}
              <span className="text-sm">{q.question}</span>
            </div>
            {q.multiSelect ? (
              <div className="grid gap-2">
                {options.map((o) => (
                  <Label key={o.value} className="flex cursor-pointer items-start gap-2 font-normal">
                    <Checkbox checked={sel.includes(o.value)} onCheckedChange={() => toggle(i, q, o.value)} className="mt-0.5" />
                    <OptionText label={o.label} description={o.description} />
                  </Label>
                ))}
              </div>
            ) : (
              <RadioGroup value={sel[0] ?? null} onValueChange={(v) => toggle(i, q, String(v))}>
                {options.map((o) => (
                  <Label key={o.value} className="flex cursor-pointer items-start gap-2 font-normal">
                    <RadioGroupItem value={o.value} className="mt-0.5" />
                    <OptionText label={o.label} description={o.description} />
                  </Label>
                ))}
              </RadioGroup>
            )}
            {sel.includes(OTHER) && (
              <Input
                autoFocus
                placeholder={t('question.otherPlaceholder')}
                value={custom[i] ?? ''}
                onChange={(e) => setCustom((c) => ({ ...c, [i]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && complete) submit()
                }}
              />
            )}
          </div>
        )
      })}
      <div className="flex gap-2">
        <Button size="sm" disabled={!complete} onClick={submit}>
          {t('question.submit')}
        </Button>
        <Button size="sm" variant="outline" onClick={onSkip}>
          {t('question.skip')}
        </Button>
      </div>
    </div>
  )
}

function OptionText({ label, description }: { label: string; description?: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-sm">{label}</span>
      {description && <span className="text-xs text-muted-foreground">{description}</span>}
    </span>
  )
}
