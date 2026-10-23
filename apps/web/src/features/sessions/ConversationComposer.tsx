/**
 * [INPUT]: 依赖草稿、宿主附件、队列文件身份、引用补全与页面任务动作。
 * [OUTPUT]: 提供 ConversationComposer、ComposerHandle 与活动类型；Windows Ctrl+Enter 换行，Escape 按界面层级退出；等待用户选择而禁用输入时仍可停止当前轮。
 * [POS]: 会话输入区入口；首页三行、会话两行，类型、画布选区与附件共用顶部内容区，编辑排队消息时隐藏实时选区，页面标记展开区域。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUp02Icon, Attachment01Icon, Cancel01Icon, File01Icon, Image01Icon, Maximize01Icon, Minimize01Icon, PlusSignIcon, StopIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { isImageFile, type DeviceFileRef, type QueuedMessage, type SessionPermissionMode, type SkillCommand, type WorkspaceSearchEntry, type WorkspaceSearchResult } from '@monkeyai/protocol'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Button } from '@monkeyai/ui/components/button'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '@monkeyai/ui/components/input-group'
import { host, windowTarget } from '@/services/host'
import { clientUploads } from '@/services/acp/uploads'
import { errorMessage, isReportedError } from '@/shared/errors'
import { notifyError } from '@/shared/notify-error'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import { ComposerMenu } from './ComposerMenu'
import { ContextUsage, PermissionControl } from './ComposerControls'
import { SkillCommandMenu } from './SkillCommandMenu'
import { FileMentionMenu } from './FileMentionMenu'
import { beginMention, completeMention, mentionQuery } from './mention-query'
import { createMentionSearch, type MentionSearchState } from './mention-search'
import { COMPACT_COMMAND, beginSkillCommand, builtinCommand, completeSkillCommand, leadingSkillQuery, matchSkillCommands, slashQuery } from './skill-commands'
import { ErrorCode } from '@monkeyai/protocol'
import '@/shared/ui/composer.css'

import { emptyDraft, getDraft, peekDraft, saveDraft, type Draft } from './drafts'

const isWindows = host.platform === 'win32' || (host.platform === 'web' && /Win/.test(navigator.platform))

// dragenter/dragover 期间 files 可能为空，必须按类型识别文件拖放。
const hasFiles = (transfer: DataTransfer | null) => Boolean(transfer && Array.from(transfer.types).includes('Files'))

/** 候选浮层贴着输入区挂：平时浮在整块输入区的上/下方；展开态里输入区就是浮层本身，改锚在工具条上方，免得探出面板被裁掉。 */
const menuOffset = (placement: { above: boolean; inset?: number }) => placement.inset === undefined
  ? placement.above ? { bottom: 'calc(100% + 8px)' } : { top: 'calc(100% + 8px)' }
  : { bottom: `${placement.inset}px` }

export type ComposerActivity = 'preparing' | 'uploading' | 'submitting' | 'running' | 'awaitingApproval' | 'awaitingInput' | 'interrupted' | 'error' | 'compacting'

export interface ComposerHandle {
  setText(text: string): void
  setTextIfEmpty(text: string): void
  setTextIfEmptyOrMatching(text: string, previous: string | null): void
  /** 把光标放回输入框末尾；页面被复用、没有重新挂载时 autoFocus 不会再触发，只能显式要一次 */
  focus(): void
  /** 把一条已发送消息的正文和附件放回输入框：已有内容就接在后面，附件按 URI 去重 */
  insertMessage(text: string, files: FileAttachment[]): void
  editQueuedMessage(message: QueuedMessage): Promise<void>
}

interface ComposerProps {
  ref?: Ref<ComposerHandle>
  draftKey: string
  /** 已有会话的 id：编辑待发送消息时附件在会话工作区里，缩略图要经会话读取 */
  sessionId?: string
  modelControl: ReactNode
  capabilityControl?: (closeMenu: () => void, useSkill: () => void) => ReactNode
  /** 当前专家的常驻标识，紧跟「+」菜单；专家选择本身在菜单里 */
  expertControl?: ReactNode
  skillCommands?: SkillCommand[]
  skillsLoading?: boolean
  /**
   * `/` 选中了没启用（enableId）或没下载（resolveId）的技能：页面负责为本次对话启用、下载，
   * 没下载的返回包里的命令名再补全；发送会等启用完成
   */
  onPrepareSkill?(command: SkillCommand): void | Promise<string | void>
  /** 工作区文件搜索；不传时 @ 只是普通字符。会话页传 sessionId 作用域，首页有文件夹时传 cwd 作用域 */
  searchFiles?(query: string, signal: AbortSignal): Promise<WorkspaceSearchResult>
  mode: string
  onModeChange(mode: SessionPermissionMode): void | Promise<void>
  context?: { used?: number; size?: number }
  workspaceControl?: ReactNode
  newSession?: boolean
  placeholder?: string
  disabled?: boolean
  /** 停止与权限切换等会话操作的禁用状态，默认跟随 disabled；等待用户选择时由页面保持可用。 */
  controlsDisabled?: boolean
  configuring?: boolean
  running?: boolean
  activity?: ComposerActivity
  activitySlot?: ReactNode
  pendingSlot?: ReactNode
  headerSlot?: ReactNode
  selectedCanvasNodes?: { id: string; title: string; preview?: string }[]
  designControls?: ReactNode
  /** 输入框左下工具行的媒体模型选择；设计会话与普通会话都传 */
  mediaControls?: ReactNode
  appearance?: 'default' | 'canvas' | 'video'
  queueEditingIds?: string[]
  queueEventSeq?: number
  error?: string | null
  onSubmit(text: string, files: FileAttachment[]): Promise<void>
  onBeginQueuedEdit?(id: string, editId: string): Promise<QueuedMessage>
  onCancelQueuedEdit?(id: string, editId: string): Promise<void>
  onSaveQueuedMessage?(id: string, text: string, files: FileAttachment[], keepAttachments: string[], editId: string): Promise<void>
  onCancel?(): Promise<void>
  /** 手动压缩上下文：`/compact` 与上下文菜单共用；新对话没有这个入口 */
  onCompact?(): Promise<void>
}

/** 两个入口共用同一套输入、附件和会话配置；切换会话时分别保留草稿。 */
export function ConversationComposer(props: ComposerProps) {
  return <ComposerBody key={props.draftKey} {...props} />
}

function ComposerBody({
  ref,
  draftKey,
  sessionId,
  modelControl,
  capabilityControl,
  expertControl,
  skillCommands = [],
  skillsLoading,
  onPrepareSkill,
  searchFiles,
  mode,
  onModeChange,
  context,
  workspaceControl,
  newSession,
  placeholder,
  disabled,
  controlsDisabled = disabled,
  configuring,
  running,
  activity,
  activitySlot,
  pendingSlot,
  headerSlot,
  selectedCanvasNodes = [],
  designControls,
  mediaControls,
  appearance = 'default',
  queueEditingIds,
  queueEventSeq,
  error,
  onSubmit,
  onSaveQueuedMessage,
  onBeginQueuedEdit,
  onCancelQueuedEdit,
  onCancel,
  onCompact,
}: ComposerProps) {
  const { t } = useTranslation()
  const uploadAvailability = useSyncExternalStore(clientUploads.subscribe, clientUploads.getSnapshot)
  const uploadsAvailable = windowTarget()?.transport !== 'relay' || uploadAvailability.remote && uploadAvailability.available
  const [draft, setDraft] = useState(() => getDraft(draftKey))
  const currentDraft = useRef(draft)
  const [picking, setPicking] = useState(false)
  const pickingRef = useRef(false)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const dragDepth = useRef(0)
  const [submitting, setSubmitting] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const inFlight = useRef(false)
  const enabling = useRef<Promise<unknown> | null>(null)
  const [resolvingSkill, setResolvingSkill] = useState<string | null>(null)
  const resolving = useRef(false)
  const beginningEdit = useRef(false)
  const acceptedEdit = useRef<string | undefined>(undefined)
  const acquiringEdit = useRef<Promise<QueuedMessage> | null>(null)
  const [editReady, setEditReady] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const skillMenuId = useId()
  const [caret, setCaret] = useState(() => draft.text.length)
  const [selectionEnd, setSelectionEnd] = useState(() => draft.text.length)
  const [focused, setFocused] = useState(false)
  const [dismissedSlash, setDismissedSlash] = useState<string | null>(null)
  const [activeSkill, setActiveSkill] = useState(0)
  const [skillPlacement, setSkillPlacement] = useState<{ above: boolean; height: number; inset?: number }>({ above: true, height: 280 })
  const query = slashQuery(draft.text, caret, selectionEnd)
  const queryKey = query ? `${query.start}:${query.query}` : null
  const skillMenuOpen = Boolean(focused && !disabled && query && dismissedSlash !== queryKey)
  const commands = matchSkillCommands(skillCommands, query?.query ?? '')
  const selectedSkill = Math.min(activeSkill, Math.max(0, commands.length - 1))
  // @ 引用文件：和技能菜单同一套状态机，只是候选来自工作区搜索，且 token 可以在正文任何位置
  const mentionMenuId = useId()
  const [dismissedMention, setDismissedMention] = useState<string | null>(null)
  const [activeMention, setActiveMention] = useState(0)
  const [mentionState, setMentionState] = useState<MentionSearchState | null>(null)
  const mentionSearch = useRef<ReturnType<typeof createMentionSearch> | null>(null)
  const searchFilesRef = useRef(searchFiles)
  searchFilesRef.current = searchFiles
  const mention = searchFiles ? mentionQuery(draft.text, caret, selectionEnd) : null
  const mentionKey = mention ? `${mention.start}:${mention.query}` : null
  const mentionMenuOpen = Boolean(focused && !disabled && mention && dismissedMention !== mentionKey)
  const mentionEntries = mentionMenuOpen ? mentionState?.result?.entries ?? [] : []
  const selectedMention = Math.min(activeMention, Math.max(0, mentionEntries.length - 1))
  const mounted = useRef(true)
  useEffect(() => {
    if (error) notifyError(error, undefined, `composer:${draftKey}`)
  }, [error, draftKey])
  // -- 展开定位：跟随页面内容区，侧栏和工作区调整后同步边界。 --
  useLayoutEffect(() => {
    if (!expanded) return
    const root = input.current?.closest<HTMLElement>('.conversation-composer')
    const region = root?.closest('[data-composer-region]')
    if (!root || !region) return
    const measure = () => {
      const rect = region.getBoundingClientRect()
      const left = Math.max(0, rect.left), top = Math.max(0, rect.top)
      root.style.setProperty('--composer-region-left', `${left}px`)
      root.style.setProperty('--composer-region-top', `${top}px`)
      root.style.setProperty('--composer-region-width', `${Math.max(0, Math.min(window.innerWidth, rect.right) - left)}px`)
      root.style.setProperty('--composer-region-height', `${Math.max(0, Math.min(window.innerHeight, rect.bottom) - top)}px`)
    }
    measure()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resize?.observe(region)
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      resize?.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
      for (const side of ['left', 'top', 'width', 'height']) root.style.removeProperty(`--composer-region-${side}`)
    }
  }, [expanded])
  // 展开态是浮层：Escape 或点遮罩收起，展开后把光标送回输入框。
  useEffect(() => {
    if (!expanded) return
    input.current?.focus()
    const onEscape = (event: globalThis.KeyboardEvent) => {
      // 浮层里的技能/文件菜单自己吃 Escape，不能连输入框一起收起来
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if ((event.target as Element | null)?.closest?.('[role="menu"], [role="listbox"], [role="dialog"]')) return
      event.preventDefault()
      if (!event.repeat) setExpanded(false)
    }
    document.addEventListener('keydown', onEscape)
    return () => document.removeEventListener('keydown', onEscape)
  }, [expanded])
  const resetDrag = () => {
    dragDepth.current = 0
    setDraggingFiles(false)
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    const onDragOver = (event: globalThis.DragEvent) => {
      if (hasFiles(event.dataTransfer) && !event.defaultPrevented) {
        event.preventDefault()
        event.dataTransfer!.dropEffect = 'none'
      }
    }
    const onDrop = (event: globalThis.DragEvent) => {
      if (!hasFiles(event.dataTransfer)) return
      event.preventDefault()
      resetDrag()
    }
    const onEscape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') resetDrag() }
    // 拖到 composer 外时也不让浏览器导航到本地文件；文字拖动不拦截。
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    window.addEventListener('dragend', resetDrag)
    window.addEventListener('blur', resetDrag)
    window.addEventListener('keydown', onEscape)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('dragend', resetDrag)
      window.removeEventListener('blur', resetDrag)
      window.removeEventListener('keydown', onEscape)
    }
  }, [])

  const updateDraft = (next: Draft) => {
    currentDraft.current = next
    saveDraft(draftKey, next)
    if (mounted.current) setDraft(next)
  }
  const focusInput = (text: string) => {
    setCaret(text.length)
    setSelectionEnd(text.length)
    queueMicrotask(() => { input.current?.focus(); input.current?.setSelectionRange(text.length, text.length) })
  }
  const cancelEditing = async () => {
    const sent = currentDraft.current
    const editing = sent.editing
    if (!editing || inFlight.current || pickingRef.current) return
    inFlight.current = true
    setSubmitting(true)
    try {
      // 重连确认仍在进行时，先等它收尾再释放，避免先取消、后占位。
      await acquiringEdit.current?.catch(() => {})
      if (editing.editId) await onCancelQueuedEdit?.(editing.id, editing.editId)
      if (peekDraft(draftKey) === sent) {
        updateDraft(editing.original)
        acceptedEdit.current = undefined
        if (mounted.current) { setEditReady(false); focusInput(editing.original.text) }
      }
    } catch (error) { showError(error) }
    finally { inFlight.current = false; if (mounted.current) setSubmitting(false) }
  }
  /** 光标落在 @ token 末尾就发起搜索，离开就停；请求由 mention-search 防抖、缓存并丢弃迟到结果 */
  const syncMentionSearch = (text: string, at: number, end: number) => {
    if (!searchFilesRef.current) return
    const next = mentionQuery(text, at, end)
    if (!next) { mentionSearch.current?.cancel(); return }
    mentionSearch.current ??= createMentionSearch((query, signal) => searchFilesRef.current!(query, signal), state => { if (mounted.current) setMentionState(state) })
    mentionSearch.current.request(next.query)
  }
  const positionInput = (next: { text: string; caret: number }) => {
    updateDraft({ ...currentDraft.current, text: next.text })
    setCaret(next.caret)
    setSelectionEnd(next.caret)
    syncMentionSearch(next.text, next.caret, next.caret)
    queueMicrotask(() => { input.current?.focus(); input.current?.setSelectionRange(next.caret, next.caret) })
  }
  const chooseSkill = (command: SkillCommand) => {
    if (!query) return
    if (command.resolveId) { void resolveSkill(command); return }
    positionInput(completeSkillCommand(currentDraft.current.text, query, command.name))
    setDismissedSlash(queryKey)
    if (!command.enableId || !onPrepareSkill) return
    // 接在上一次启用后面，发送时只需等最后一个；前一个的失败已经单独提示过
    const task = (enabling.current ?? Promise.resolve()).catch(() => {}).then(() => onPrepareSkill(command))
    enabling.current = task
    void task.catch(showError).finally(() => { if (enabling.current === task) enabling.current = null })
  }
  /** 没下载的技能不知道命令名：菜单停在原处显示下载中，拿到包里的名字再补全开头的命令；期间再选不响应 */
  const resolveSkill = async (command: SkillCommand) => {
    if (!onPrepareSkill || resolving.current) return
    resolving.current = true
    setResolvingSkill(command.resolveId!)
    try {
      const name = await onPrepareSkill(command)
      const text = currentDraft.current.text
      const token = leadingSkillQuery(text)
      // 等待期间删掉了命令就不再补；技能已经启用，之后照样能选
      if (name && token && mounted.current) positionInput(completeSkillCommand(text, token, name))
    } catch (error) { showError(error) }
    finally {
      resolving.current = false
      if (mounted.current) setResolvingSkill(null)
    }
  }
  const useSkill = () => {
    setDismissedSlash(null)
    setFocused(true)
    positionInput(beginSkillCommand(currentDraft.current.text))
  }
  const chooseMention = (entry: WorkspaceSearchEntry) => {
    if (!mention) return
    setActiveMention(0)
    // 选目录后 token 变成 @dir/，光标还在 token 末尾，浮层继续列这个目录；选文件后光标落在空格后，浮层自然关掉
    positionInput(completeMention(currentDraft.current.text, mention, entry))
  }
  const useMention = () => {
    setDismissedMention(null)
    setFocused(true)
    positionInput(beginMention(currentDraft.current.text, caret))
  }
  const dismissMention = () => {
    setDismissedMention(mentionKey)
    mentionSearch.current?.cancel()
  }
  useEffect(() => { setActiveSkill(0) }, [queryKey])
  useEffect(() => { setActiveMention(0) }, [mentionKey])
  const suggestionsOpen = skillMenuOpen || mentionMenuOpen
  useLayoutEffect(() => {
    if (!suggestionsOpen || !input.current) return
    const surface = input.current.closest('[data-slot="input-group"]') ?? input.current
    const menuHeight = (space: number) => Math.max(40, Math.min(280, space))
    const measure = () => {
      const rect = surface.getBoundingClientRect()
      const toolbar = surface.querySelector('.composer-toolbar')
      const toolbarTop = toolbar ? toolbar.getBoundingClientRect().top : rect.bottom
      // 展开态里输入区就是整块浮层，候选挂到输入区外面会被面板裁掉；改成锚在工具条上方，高度也只按这段距离收。
      if (expanded) {
        const inset = Math.round(rect.bottom - toolbarTop + 8)
        const height = menuHeight(toolbarTop - rect.top - 12)
        setSkillPlacement(previous => previous.above && previous.inset === inset && previous.height === height ? previous : { above: true, height, inset })
        return
      }
      const above = Math.max(0, rect.top - 12), below = Math.max(0, window.innerHeight - rect.bottom - 12)
      const onTop = above >= 180 || above >= below
      const height = menuHeight(onTop ? above : below)
      setSkillPlacement(previous => !previous.inset && previous.above === onTop && previous.height === height ? previous : { above: onTop, height })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resize?.observe(surface)
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); resize?.disconnect() }
  }, [suggestionsOpen, expanded])
  useImperativeHandle(ref, () => ({
    setText(text) {
      positionInput({ text, caret: text.length })
    },
    setTextIfEmpty(text) {
      if (!currentDraft.current.text.trim()) positionInput({ text, caret: text.length })
    },
    setTextIfEmptyOrMatching(text, previous) {
      if (!currentDraft.current.text.trim() || previous !== null && currentDraft.current.text === previous) positionInput({ text, caret: text.length })
    },
    focus() {
      focusInput(currentDraft.current.text)
    },
    insertMessage(text, files) {
      if (disabled) return
      const current = currentDraft.current
      const merged = new Map(current.files.map((file) => [file.uri, file]))
      for (const file of files) merged.set(file.uri, file)
      const joined = current.text.trim() && text ? current.text.replace(/\s+$/, '') + '\n' + text : text || current.text
      updateDraft({ ...current, files: [...merged.values()] })
      positionInput({ text: joined, caret: joined.length })
    },
    async editQueuedMessage(message) {
      if (!onSaveQueuedMessage || !onBeginQueuedEdit || !onCancelQueuedEdit || disabled || inFlight.current || pickingRef.current) return
      const previous = currentDraft.current
      if (previous.editing) {
        if (previous.editing.id !== message.id) notifyError(t('session.queue.finishEditing'))
        focusInput(previous.text)
        return
      }
      const editId = crypto.randomUUID()
      inFlight.current = true
      beginningEdit.current = true
      setSubmitting(true)
      try {
        const current = await onBeginQueuedEdit(message.id, editId)
        if (!mounted.current) { await onCancelQueuedEdit(message.id, editId); return }
        updateDraft({ text: current.text, files: [], editing: { id: current.id, editId, original: currentDraft.current, attachments: [...current.attachments] } })
        acceptedEdit.current = editId
        setEditReady(true)
        setDismissedSlash(null)
        focusInput(current.text)
      } catch (error) {
        // 开始编辑未获确认时保留原稿；只释放本次请求，不能释放后来开始的编辑。
        await onCancelQueuedEdit(message.id, editId).catch(() => {})
        showError(error)
      } finally {
        beginningEdit.current = false
        inFlight.current = false
        if (mounted.current) setSubmitting(false)
      }
    },
  }))
  const showError = (err: unknown) => {
    if (isReportedError(err)) return
    const message = errorMessage(err)
    const attachmentError = message.match(/attachment_(not_file|not_local|unavailable|copy_failed): ([\s\S]*)/)
    const missingHost = message === ErrorCode.attachmentHostOutdated || message.includes("No handler registered for 'dialog:pickFiles'") || /No handler registered for 'attachments:(resolve|paste)'/.test(message) || /attachment_(unsupported|too_large):/.test(message)
    if (mounted.current)
      notifyError(missingHost ? t('composer.attachmentRestart') : attachmentError ? t('composer.attachmentError.' + attachmentError[1], { name: attachmentError[2] }) : /attachment_paste_failed/.test(message) ? t('composer.attachmentError.paste_failed') : message === 'attachment_directory_invalid' ? t('composer.attachmentError.directory_invalid') : err)
  }
  const editing = draft.editing
  const editingHeld = editing ? (queueEditingIds?.includes(editing.id) ?? true) : false
  useEffect(() => {
    if (!editing || disabled) {
      acceptedEdit.current = undefined
      setEditReady(false)
      return
    }
    if (inFlight.current || !onBeginQueuedEdit) return
    const editId = editing.editId ?? crypto.randomUUID()
    if (!editing.editId) { updateDraft({ ...currentDraft.current, editing: { ...editing, editId } }); return }
    if (acceptedEdit.current === editId && editingHeld) { setEditReady(true); return }
    let active = true
    setEditReady(false)
    const task = acquiringEdit.current ?? onBeginQueuedEdit(editing.id, editId)
    acquiringEdit.current = task
    void task.then(() => {
      if (mounted.current && currentDraft.current.editing?.editId === editId) {
        acceptedEdit.current = editId
        if (active) setEditReady(true)
      }
    }).catch(error => { if (active) showError(error) }).finally(() => { if (acquiringEdit.current === task) acquiringEdit.current = null })
    return () => { active = false }
    // 编辑内容变化不重新占位；重连或 runtime 丢失占位时重新确认，保留本地修改。
  }, [editing?.id, editing?.editId, disabled, editingHeld, queueEventSeq, submitting])
  const addFiles = async (resolve: () => Promise<FileAttachment[]>) => {
    if (!uploadsAvailable) { showError(new Error(ErrorCode.uploadsUnavailable)); return }
    if (pickingRef.current || beginningEdit.current || inFlight.current && currentDraft.current.editing) return
    pickingRef.current = true
    setPicking(true)
    try {
      const files = await resolve()
      if (!mounted.current) { for (const file of files) void clientUploads.discard(file.uri); return }
      const existing = currentDraft.current
      const merged = new Map(existing.files.map((file) => [file.uri, file]))
      for (const file of files) merged.set(file.uri, file)
      updateDraft({ ...existing, files: [...merged.values()] })
      input.current?.focus()
    } catch (err) {
      showError(err)
    } finally {
      pickingRef.current = false
      if (mounted.current) setPicking(false)
    }
  }
  const pickFiles = () => addFiles(() => {
    if (typeof host.pickFiles !== 'function') throw new Error(ErrorCode.attachmentHostOutdated)
    return host.pickFiles()
  })
  const canDropFiles = () => host.kind === 'electron' && uploadsAvailable && !pickingRef.current && !beginningEdit.current && !(inFlight.current && currentDraft.current.editing)
  const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    if (!canDropFiles()) return
    dragDepth.current++
    setDraggingFiles(true)
  }
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = canDropFiles() ? 'copy' : 'none'
  }
  const onDragLeave = () => {
    if (!dragDepth.current) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (!dragDepth.current) setDraggingFiles(false)
  }
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    resetDrag()
    const files = Array.from(event.dataTransfer.files)
    if (!files.length || pickingRef.current) return
    if (host.kind !== 'electron') {
      notifyError(t('composer.attachmentDesktop'))
      return
    }
    void addFiles(() => {
      if (typeof host.resolveDroppedFiles !== 'function') throw new Error(ErrorCode.attachmentHostOutdated)
      return host.resolveDroppedFiles(files)
    })
  }
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    // 只拦截附件，保留文字/代码粘贴的原生插入、选区和撤销行为。
    const files = Array.from(event.clipboardData.files)
    if (!files.length) return
    event.preventDefault()
    if (pickingRef.current) return
    if (host.kind !== 'electron') {
      notifyError(t('composer.attachmentDesktop'))
      return
    }
    void addFiles(() => {
      if (typeof host.resolvePastedFiles !== 'function') throw new Error(ErrorCode.attachmentHostOutdated)
      return host.resolvePastedFiles(files)
    })
  }
  const visibleFiles: (FileAttachment & { queued?: boolean; fileRef?: DeviceFileRef })[] = [
    ...(draft.editing?.attachments ?? []).map(file => ({ uri: file.path, name: file.name, queued: true, fileRef: file.fileRef })),
    ...draft.files,
  ]
  const canSend = !disabled && !configuring && !submitting && !picking && (!draft.editing || editReady && editingHeld) && Boolean(draft.text.trim() || visibleFiles.length)
  const canvasLayout = appearance !== 'default'
  const inputRows = newSession ? 3 : 2
  const submit = async () => {
    if (!canSend || inFlight.current || pickingRef.current) return
    // 刚从 `/` 启用的技能要先写进对话，不然 runtime 会按"未启用"拒掉这条命令；启用失败已提示，保留草稿
    if (enabling.current) {
      inFlight.current = true
      setSubmitting(true)
      const enabled = await enabling.current.then(() => true, () => false)
      inFlight.current = false
      if (!mounted.current) return
      setSubmitting(false)
      if (!enabled) return
    }
    const sent = currentDraft.current
    // 内置命令在本地执行，不进队列：运行中保留草稿并提示，空闲时才压缩
    const builtin = sent.editing || sent.files.length ? null : builtinCommand(sent.text, skillCommands)
    const compacting = builtin === COMPACT_COMMAND && Boolean(onCompact)
    if (compacting && running) {
      showError(new Error(t('composer.compactBusy')))
      return
    }
    inFlight.current = true
    setSubmitting(true)
    if (sent.editing) {
      try {
        await onSaveQueuedMessage!(sent.editing.id, sent.text.trim(), sent.files, sent.editing.attachments.map(file => file.path), sent.editing.editId!)
        // 账号切换会清空草稿；迟到的保存不能把上个账号的原稿重新写回来。
        if (peekDraft(draftKey) === sent) {
          updateDraft(sent.editing.original)
          if (mounted.current) focusInput(sent.editing.original.text)
        }
      } catch (err) { showError(err) }
      finally {
        inFlight.current = false
        if (mounted.current) setSubmitting(false)
      }
      return
    }
    if (!newSession) {
      updateDraft(emptyDraft())
      input.current?.focus()
    }
    try {
      if (compacting) await onCompact!()
      else await onSubmit(sent.text.trim(), sent.files)
      // 新会话可能已在 onSubmit 中跳转并卸载输入框，仍须清掉已发送的草稿。
      if (newSession && peekDraft(draftKey) === sent) updateDraft(emptyDraft())
    } catch (err) {
      if (!newSession) {
        // 请求失败时恢复原稿，但不覆盖用户在等待期间新写的内容。
        const latest = peekDraft(draftKey)
        if (!latest?.text && !latest?.files.length) updateDraft(sent)
      }
      showError(err)
    } finally {
      inFlight.current = false
      if (mounted.current) setSubmitting(false)
    }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (isWindows && event.key === 'Enter' && event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault()
      const field = event.currentTarget
      // 在候选确认前处理；原生编辑保留撤销历史，并通过 onChange 同步草稿。
      if (field.ownerDocument.execCommand?.('insertText', false, '\n')) return
      const { value, selectionStart, selectionEnd } = field
      positionInput({ text: value.slice(0, selectionStart) + '\n' + value.slice(selectionEnd), caret: selectionStart + 1 })
      return
    }
    if (event.key === 'Escape' && event.repeat) { event.preventDefault(); return }
    if (event.key === 'Escape' && dragDepth.current) { event.preventDefault(); resetDrag(); return }
    if (skillMenuOpen) {
      if (event.key === 'Escape') { event.preventDefault(); setDismissedSlash(queryKey); return }
      if (commands.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        setActiveSkill((selectedSkill + (event.key === 'ArrowDown' ? 1 : -1) + commands.length) % commands.length)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && (commands.length || skillsLoading || query?.query === '')) {
        event.preventDefault()
        if (!skillsLoading && commands[selectedSkill]) chooseSkill(commands[selectedSkill])
        return
      }
    }
    if (mentionMenuOpen) {
      if (event.key === 'Escape') { event.preventDefault(); dismissMention(); return }
      if (mentionEntries.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        setActiveMention((selectedMention + (event.key === 'ArrowDown' ? 1 : -1) + mentionEntries.length) % mentionEntries.length)
        return
      }
      // 没有候选也没在加载时（查询没匹配到文件）不拦 Enter，照常发送
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && (mentionEntries.length || mentionState?.loading || mention?.query === '')) {
        event.preventDefault()
        if (!mentionState?.loading && mentionEntries[selectedMention]) chooseMention(mentionEntries[selectedMention])
        return
      }
    }
    // -- 先退出当前浮层；收起后再次按 Esc 才取消编辑或停止任务。 --
    if (event.key === 'Escape' && expanded) { event.preventDefault(); setExpanded(false); return }
    if (event.key === 'Escape' && currentDraft.current.editing) { event.preventDefault(); void cancelEditing(); return }
    if (event.key === 'Escape' && running && onCancel && !controlsDisabled) { event.preventDefault(); void onCancel().catch(showError); return }
    if (event.key !== 'Enter') return
    if (!event.shiftKey) {
      event.preventDefault()
      void submit()
    }
  }
  const shortcut = 'Enter'
  const currentActivity = activity ?? (running ? 'running' : newSession && submitting ? 'creating' : configuring ? 'configuring' : undefined)
  const activeWork = currentActivity === 'preparing' || currentActivity === 'uploading' || currentActivity === 'submitting' || currentActivity === 'running' || currentActivity === 'creating' || currentActivity === 'configuring' || currentActivity === 'compacting'

  return (
    <div className="conversation-composer" data-new-session={newSession || undefined} data-appearance={appearance} data-canvas-layout={canvasLayout || undefined} data-expanded={expanded || undefined} data-activity={currentActivity} data-dragging-files={draggingFiles || undefined} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {(activitySlot || currentActivity) && <div className="composer-status">
        <div className="composer-status-content">{activitySlot ?? <div className="composer-activity" role="status" aria-live="polite" aria-atomic="true">
          {/* 不挂转圈。任务运行中动的是回复末尾的活动行，这里只放文字；创建、准备、压缩这些还没有活动行的进行态让文字扫光；
              等待和异常状态挂静态圆点 */}
          {!activeWork && <span className="composer-activity-dot" aria-hidden="true" />}
          <span className={'composer-activity-label' + (activeWork && currentActivity !== 'running' ? ' activity-shine' : '')}>{t('composer.activity.' + currentActivity)}</span>
        </div>}</div>
        {running && onCancel && <Button type="button" variant="ghost" size="xs" className="composer-stop" disabled={controlsDisabled}
          aria-label={t('session.cancel')} title={t('session.cancel') + (expanded ? '' : ' · Esc')} onClick={() => void onCancel().catch(showError)}>
          <HugeiconsIcon icon={StopIcon} size={12} aria-hidden="true" />{t('session.cancel')}
        </Button>}
      </div>}
      {expanded && <div className="composer-scrim" aria-hidden="true" onClick={() => setExpanded(false)} />}
      <div className="composer-frame">
        <InputGroup className="composer-surface h-auto flex-col has-[[data-slot=input-group-control]:focus-visible]:ring-1 has-[[data-slot=input-group-control]:focus-visible]:ring-ring/20">
          {skillMenuOpen && <SkillCommandMenu id={skillMenuId} commands={commands} activeIndex={selectedSkill} onActiveChange={setActiveSkill} onChoose={chooseSkill} resolving={resolvingSkill}
            loading={skillsLoading} style={{ maxHeight: skillPlacement.height, ...menuOffset(skillPlacement) }} />}
          {mentionMenuOpen && !skillMenuOpen && <FileMentionMenu id={mentionMenuId} result={mentionState?.result ?? null} loading={mentionState?.loading} error={mentionState?.error}
            activeIndex={selectedMention} onActiveChange={setActiveMention} onChoose={chooseMention} onRetry={() => mentionSearch.current?.retry()}
            style={{ maxHeight: skillPlacement.height, ...menuOffset(skillPlacement) }} />}
          {draggingFiles && (
            <div role="status" className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[inherit] bg-background/95 text-sm font-medium">
              <HugeiconsIcon icon={Attachment01Icon} size={20} />
              {t('composer.dropFiles')}
            </div>
          )}
          {pendingSlot && <div className="composer-pending">{pendingSlot}</div>}
          <div className="composer-editor">
            <Button type="button" variant="ghost" size="icon-sm" className="composer-expand" aria-label={t(expanded ? 'composer.collapseInput' : 'composer.expandInput')} title={t(expanded ? 'composer.collapseInput' : 'composer.expandInput')} onClick={() => setExpanded(value => !value)}>
              <HugeiconsIcon icon={expanded ? Minimize01Icon : Maximize01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
            </Button>
            <InputGroupTextarea
              ref={input}
              className="composer-input"
              rows={inputRows}
              style={{ '--composer-input-rows': inputRows, height: 'auto' } as CSSProperties}
              placeholder={placeholder ?? t(searchFiles ? 'composer.placeholderMention' : 'composer.placeholder')}
              aria-label={draft.editing ? t('session.queue.editMessage') : t(newSession ? 'home.taskDescription' : 'session.composer')}
              aria-autocomplete="list"
              aria-controls={skillMenuOpen ? skillMenuId : mentionMenuOpen ? mentionMenuId : undefined}
              aria-activedescendant={skillMenuOpen ? (commands.length && !skillsLoading ? skillMenuId + '-' + selectedSkill : undefined) : mentionMenuOpen && mentionEntries.length ? mentionMenuId + '-' + selectedMention : undefined}
              value={draft.text}
              disabled={Boolean((draft.editing || beginningEdit.current) && submitting)}
              onChange={(event) => {
                const at = event.target.selectionStart ?? event.target.value.length, end = event.target.selectionEnd ?? event.target.value.length
                updateDraft({ ...currentDraft.current, text: event.target.value })
                setCaret(at)
                setSelectionEnd(end)
                setDismissedSlash(null)
                setDismissedMention(null)
                syncMentionSearch(event.target.value, at, end)
              }}
              onSelect={event => {
                setCaret(event.currentTarget.selectionStart)
                setSelectionEnd(event.currentTarget.selectionEnd)
                syncMentionSearch(event.currentTarget.value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd)
              }}
              onFocus={() => { setFocused(true); syncMentionSearch(currentDraft.current.text, caret, selectionEnd) }}
              onBlur={() => { setFocused(false); mentionSearch.current?.cancel() }}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              autoFocus
            />
            {(canvasLayout || headerSlot || (!draft.editing && selectedCanvasNodes.length > 0) || draft.editing || visibleFiles.length > 0) && (
              <InputGroupAddon align="block-start" className="composer-header flex-col items-stretch gap-0 p-0">
                {canvasLayout && <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  className="composer-tool composer-attachment"
                  aria-label={t('composer.addAttachment')}
                  title={host.kind !== 'electron' ? t('composer.attachmentDesktop') : t('composer.addAttachment')}
                  disabled={picking || beginningEdit.current || Boolean(draft.editing && submitting) || host.kind !== 'electron' || !uploadsAvailable}
                  onClick={() => void pickFiles()}
                >
                  {picking ? <Spinner className="size-3.5" /> : <HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={1.8} className="composer-attachment-icon" />}
                </Button>}
                <div className="composer-header-content">
                  {headerSlot}
                  {!draft.editing && selectedCanvasNodes.length > 0 && <div className="composer-canvas-selection" role="status" aria-live="polite">
                    <ul className="composer-attachments" aria-label={t('composer.selectedCanvasNodes')}>
                      {selectedCanvasNodes.map(node => <li key={node.id} className="composer-file" title={node.preview ? `${node.title}\n${node.preview}` : node.title}>
                        <HugeiconsIcon icon={File01Icon} size={14} strokeWidth={1.6} aria-hidden="true" />
                        <span className="composer-canvas-selection-text">
                          <span className="composer-file-name">{node.title}</span>
                          {node.preview && <span className="composer-canvas-selection-preview">{node.preview}</span>}
                        </span>
                      </li>)}
                    </ul>
                  </div>}
                  {draft.editing && <div className="composer-editing" role="status">
                    <span>{t('session.queue.editMessage')}</span>
                    <Button type="button" variant="ghost" size="icon-xs" disabled={submitting || picking} aria-label={t('session.queue.cancelEdit')} title={t('session.queue.cancelEdit')} onClick={cancelEditing}><HugeiconsIcon icon={Cancel01Icon} size={13} /></Button>
                  </div>}
                  {visibleFiles.length > 0 && (
                    <ul className="composer-attachments" aria-label={t('composer.attachments')}>
                      {visibleFiles.map((file) => (
                        <li key={file.uri} className={isImageFile(file.name) && (file.queued ? sessionId : true) ? 'composer-file composer-file-image' : 'composer-file'} title={file.name}>
                          {/* 排队的图片从工作区读取，未发送的图片由宿主读取；进入视口后直接展示缩略图，点击仍可放大。 */}
                          {isImageFile(file.name) && (file.queued ? sessionId : true)
                            ? <>
                                <AttachmentImage variant="thumb" source={file.fileRef || file.queued ? { kind: 'workspace', sessionId: file.fileRef?.sessionId ?? sessionId!, path: file.uri, fileRef: file.fileRef } : { kind: 'host', uri: file.uri }} name={file.name} />
                                <span className="composer-file-name">{file.name}</span>
                              </>
                            : <>
                                <HugeiconsIcon icon={isImageFile(file.name) ? Image01Icon : File01Icon} size={16} strokeWidth={1.6} />
                                <span className="composer-file-name">{file.name}</span>
                              </>}
                          {file.size !== undefined && <span className="composer-file-size">{file.size < 1024 ? file.size + ' B' : Math.ceil(file.size / 1024) + ' KB'}</span>}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            className="composer-file-remove"
                            aria-label={t('composer.removeAttachment', { name: file.name })}
                            disabled={Boolean(draft.editing && submitting)}
                            onClick={() => {
                              const current = currentDraft.current
                              if (file.queued && current.editing) updateDraft({ ...current, editing: { ...current.editing, attachments: current.editing.attachments.filter(item => item.path !== file.uri) } })
                              else updateDraft({ ...current, files: current.files.filter(item => item.uri !== file.uri) })
                              if (!file.queued && !file.fileRef && !inFlight.current) void clientUploads.discard(file.uri)
                            }}
                          >
                            <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.8} />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </InputGroupAddon>
            )}
            <InputGroupAddon align="block-end" className="composer-toolbar">
              <div className="composer-tools">
                <ComposerMenu
                  side="top"
                  onAddFiles={canvasLayout ? undefined : () => void pickFiles()}
                  filesDisabled={picking || beginningEdit.current || Boolean(draft.editing && submitting) || host.kind !== 'electron' || !uploadsAvailable}
                  filesDisabledHint={!uploadsAvailable ? t('errors.codes.uploads_unavailable') : undefined}
                  picking={canvasLayout ? undefined : picking}
                  onMention={searchFiles ? closeMenu => { closeMenu(input.current); useMention() } : undefined}>
                  {closeMenu => capabilityControl?.(closeMenu, () => { closeMenu(input.current); useSkill() })}
                </ComposerMenu>
                {expertControl}
                {designControls}
                {mediaControls}
              </div>
              <div className="composer-actions">
                {/* 权限模式运行中和其他配置应用中都能切；模型和思考深度仍要等轮次结束。 */}
                <PermissionControl mode={mode} disabled={Boolean(controlsDisabled || (newSession && submitting))} onChange={async next => {
                  try { await onModeChange(next) }
                  catch (error) { if (mounted.current) notifyError(error, t('errors.changeMode')) }
                }} />
                <div className="composer-model-context" role={newSession ? undefined : 'group'} aria-label={newSession ? undefined : t('composer.modelContext')}>
                  {modelControl}
                  {!newSession && <ContextUsage context={context} onCompact={onCompact} compactDisabled={Boolean(disabled || running || configuring || draft.editing)} />}
                </div>
                <Button
                  type="button"
                  size="icon-sm"
                  className="composer-send"
                  disabled={!canSend}
                  aria-label={t(draft.editing ? 'common.save' : newSession ? 'home.start' : running ? 'session.queue.add' : 'session.send')}
                  title={t(draft.editing ? 'common.save' : running ? 'session.queue.add' : 'session.send') + ' · ' + shortcut}
                  onClick={() => void submit()}
                >
                  {!newSession && (submitting || configuring) ? <Spinner className="size-4" /> : <HugeiconsIcon icon={draft.editing ? Tick02Icon : ArrowUp02Icon} size={19} strokeWidth={2} />}
                </Button>
              </div>
            </InputGroupAddon>
          </div>
        </InputGroup>
        <div className="composer-footnote">
          {newSession && <div className="composer-project">
            {workspaceControl}
          </div>}
          <span className="composer-key-hint">{expanded ? `Esc ${t('composer.collapseInput')}` : draft.editing ? t('session.queue.editHint') : running ? t('session.queue.hint') : t('composer.keyboardHint', { shortcut })}</span>
        </div>
      </div>
    </div>
  )
}
