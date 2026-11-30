/**
 * [INPUT]: 接收成果卡片追加的正文或设备附件，并沿用附件门禁；未指定禁用状态时默认可交互；依赖独立多段消息引用标签、数量与总预算校验和发送前持久备份、composer-types 的输入契约与历史、composer-history 的浏览转换、草稿、宿主附件、队列文件身份、引用补全、useComposerLayout、useComposerFileTransfer 与页面任务动作。
 * [OUTPUT]: 提供 ConversationComposer、ComposerHandle 与活动类型；Windows Ctrl+Enter 换行，Escape 按界面层级退出；运行且草稿无正文、无附件时，主按钮显示实心方块停止态；有补充草稿时保留排队发送与状态行停止入口。运行中且输入框为空时，Enter 逐条把待发送消息插进本轮；等待用户选择而禁用输入时仍可停止当前轮；选中容器标签可叉掉，只把该容器 id 交给页面取消选中。所有输入框（创建任务、普通会话、画布外观）都把添加附件放进底部加号菜单，不再有顶部回形针；顶部内容行只在有附件、类型标签、画布选区或编辑提示时出现，否则正文直接从卡片顶部开始。创建任务的卡片底边左侧是项目、右侧是带文字的执行权限，键盘提示只留给读屏；已有对话的权限仍是工具栏里的单击切换图标，键盘提示留在卡片外；思考深度和上下文用量由页面注入的模型入口承载，输入框只保留 /compact。批注修改经页面回到原始网页，队列预览只读；批注按稳定身份保留预览，文件地址更新不关闭弹窗，迟到保存不覆盖已替换附件。引用、文件、图片与选中画布产物共用一个等宽单行附件网格，单色类型图标在左、标题居中省略、移除在右；完整描述和文件大小保留在悬停提示中，图片点击图标时读取并放大，多附件在两行限高区域内滚动。 支持 /goal、加号菜单中的目标入口与目标启动后才从输入框背后露出的窄背板；设置目标时在正文开头显示蓝色目标标识与退出按钮，独立聊天不改为目标工作；专家与设计风格、设计系统相邻，已启动标签保持原有位置和模式名称。
 * 完整的浏览器引用可在本输入框剪贴及随原生编辑多步撤销、重做；离开本草稿只传可读文字。
 * 显式编辑重发把原消息引用合并到草稿；不能完整回填时不单独插入正文。
 * 排队编辑只修改用户正文，保存时附回原先提交的设计偏好。
 * [POS]: 模型选择统一由 modelControl 注入，不再提供独立媒体入口。资源总数由页面注入并传给加号菜单。会话输入区入口；首页与会话都是两行，类型、画布选区与附件共用顶部内容区，编辑排队消息时隐藏实时选区，叉掉不改草稿，页面标记展开区域。
 * 空草稿按 ↑ 浏览输入历史，↑/↓ 选择更早或更新的输入；越过最新条目恢复浏览前空稿。输入、附件增删、点击定位、移走光标和失焦结束浏览，之后方向键只移动光标；输入法与候选菜单优先。输入区关联键盘提示，历史位置变化由礼貌播报区通知；浏览期间通过 data-history-browsing 保持提示可见，并优先于展开提示。
 * 批注截图数、条数和总字数的提示共用协议上限，执行设备缺少批注能力时保留草稿。
 * 输入区按草稿原文决定文字方向；快捷键说明区分加入队列、补充当前回复和暂停目标。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { readDesignPreferences } from './design-preference-history'
import { useEffect, useId, useImperativeHandle, useRef, useState, useSyncExternalStore, type CSSProperties, type ClipboardEvent, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUp02Icon, Attachment01Icon, Cancel01Icon, Layers01Icon, Maximize01Icon, Minimize01Icon, StopIcon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { BROWSER_ANNOTATION_LIMITS, isBrowserAnnotation, isMessageQuote, isMessageQuotes, messageQuotes, messageQuoteFields, withMessageQuotes, MAX_MESSAGE_QUOTES, MAX_SOURCE_SELECTIONS, isSourceSelection, selectionLabel, isImageFile, type DeviceFileRef, type MessageQuote, type QueuedMessage, type SessionPermissionMode, type SkillCommand } from '@monkeyai/protocol'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Button } from '@monkeyai/ui/components/button'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '@monkeyai/ui/components/input-group'
import { host, windowTarget } from '@/services/host'
import { clientUploads } from '@/services/acp/uploads'
import { errorMessage, isReportedError } from '@/shared/errors'
import { notifyError } from '@/shared/notify-error'
import { BrowserAnnotationAttachment } from '@/entities/image-preview/BrowserAnnotationAttachment'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import { ComposerMenu } from './ComposerMenu'
import { PermissionControl, PermissionMenu } from './ComposerControls'
import { SkillCommandMenu } from './SkillCommandMenu'
import type { BrowserMention } from '@monkeyai/protocol/browser'
import { browserMentions } from '@/services/browser'
import { BrowserMentionHistory, browserDisplay, browserPlainText, browserRange, editBrowserDisplay, rawBrowserOffset, insertBrowserMention, mentionRows, selectedBrowserMentions, type ComposerMention } from './browser-mentions'
import { FileMentionMenu } from './FileMentionMenu'
import { useComposerLayout } from './useComposerLayout'
import { useComposerFileTransfer } from './useComposerFileTransfer'
import { beginMention, completeMention, mentionQuery } from './mention-query'
import { createMentionSearch, type MentionSearchState } from './mention-search'
import { GoalIcon, GoalPanel } from './GoalPanel'
import { COMPACT_COMMAND, withBuiltinCommands, beginSkillCommand, builtinCommand, completeSkillCommand, leadingSkillQuery, matchSkillCommands, slashQuery } from './skill-commands'
import { sendableQueuedMessages } from './queue-actions'
import { ErrorCode } from '@monkeyai/protocol'
import type { ComposerHandle, ComposerProps } from './composer-types'
export type { ComposerActivity, ComposerHandle } from './composer-types'
import '@/shared/ui/composer.css'

import { emptyDraft, getDraft, peekDraft, saveDraft, type Draft } from './drafts'
import { recallHistory, type ComposerHistory } from './composer-history'

const mentionClipType = 'application/x-monkeyai-mention-clip'
const isWindows = host.platform === 'win32' || (host.platform === 'web' && /Win/.test(navigator.platform))

/** 候选浮层贴着输入区挂：平时浮在整块输入区的上/下方；展开态里输入区就是浮层本身，改锚在工具条上方，免得探出面板被裁掉。 */
const menuOffset = (placement: { above: boolean; inset?: number }) => placement.inset === undefined
  ? placement.above ? { bottom: 'calc(100% + 8px)' } : { top: 'calc(100% + 8px)' }
  : { bottom: `${placement.inset}px` }

/** 两个入口共用同一套输入、附件和会话配置；切换会话时分别保留草稿。 */
export function ConversationComposer(props: ComposerProps) {
  return <ComposerBody key={props.draftKey} {...props} />
}

function ComposerBody({
  planEditor,
  ref,
  draftKey,
  sessionId,
  inputHistory,
  fileSelectionsAvailable,
  annotationsAvailable,
  onAnnotationsChange,
  onAnnotationEdit,
  quotesAvailable,
  quoteControl,
  multipleQuotesAvailable,
  quoteFilesAvailable,
  checkQuoteVersions,
  prepareQuoteSend,
  modelControl,
  goalControl,
  capabilityControl,
  resourceCount,
  expertControl,
  skillCommands = [],
  skillsLoading,
  onPrepareSkill,
  searchFiles,
  mode,
  onModeChange,
  permissionPreset,
  workspaceControl,
  newSession,
  placeholder,
  disabled = false,
  controlsDisabled = disabled,
  configuring,
  running,
  activity,
  activitySlot,
  pendingSlot,
  queue,
  onSendQueued,
  headerSlot,
  selectedCanvasNodes = [],
  onDismissCanvasNode,
  designControls,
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
  const [goalArmed, setGoalArmed] = useState(false)
  const currentGoal = goalControl?.goal?.is_current ? goalControl.goal : null
  const stopAction = goalControl?.executing && goalControl.onAction ? () => goalControl.onAction!('pause') : onCancel
  const stopLabel = t(goalControl?.executing ? 'goal.pause' : 'session.cancel')
  const [draft, setDraft] = useState(() => planEditor ? {...emptyDraft(),text:planEditor.initialText,files:planEditor.initialFiles ?? []} : getDraft(draftKey))
  const [versionReview, setVersionReview] = useState<{draft: Draft; issues: Awaited<ReturnType<NonNullable<ComposerProps['checkQuoteVersions']>>>} | null>(null)
  const currentDraft = useRef(draft)
  const annotationChange = useRef(onAnnotationsChange)
  annotationChange.current = onAnnotationsChange
  const recalledHistory = useRef<ComposerHistory | null>(null)
  const [picking, setPicking] = useState(false)
  const pickingRef = useRef(false)
  const [submitting, setSubmitting] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const inFlight = useRef(false)
  useEffect(() => {
    if (!submitting && !inFlight.current) annotationChange.current?.(draft.files.flatMap(file => file.browserAnnotation ? [file.browserAnnotation] : []))
  }, [draft.files, submitting])
  const enabling = useRef<Promise<unknown> | null>(null)
  const [resolvingSkill, setResolvingSkill] = useState<string | null>(null)
  const resolving = useRef(false)
  const beginningEdit = useRef(false)
  const acceptedEdit = useRef<string | undefined>(undefined)
  const acquiringEdit = useRef<Promise<QueuedMessage> | null>(null)
  const [editReady, setEditReady] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  // 剪贴板只存短期票据和普通文字，不把页面引用交给其他应用或会话。
  const mentionClip = useRef<{ key: string; fragment: string } | null>(null)
  const [mentionHistory] = useState(() => new BrowserMentionHistory())
  const clipboardEdit = useRef<string | null>(null)
  const keyboardHintId = useId()
  const skillMenuId = useId()
  const [caret, setCaret] = useState(() => draft.text.length)
  const [selectionEnd, setSelectionEnd] = useState(() => draft.text.length)
  const [focused, setFocused] = useState(false)
  const [dismissedSlash, setDismissedSlash] = useState<string | null>(null)
  const [activeSkill, setActiveSkill] = useState(0)
  const query = slashQuery(draft.text, caret, selectionEnd)
  const queryKey = query ? `${query.start}:${query.query}` : null
  const skillMenuOpen = Boolean(focused && !disabled && query && dismissedSlash !== queryKey)
  const goalCommands = goalControl?.available ? withBuiltinCommands(skillCommands, [{ name: 'goal', description: t('goal.description') }]) : skillCommands
  const commands = matchSkillCommands(goalCommands, query?.query ?? '')
  const selectedSkill = Math.min(activeSkill, Math.max(0, commands.length - 1))
  // @ 引用文件：和技能菜单同一套状态机，只是候选来自工作区搜索，且 token 可以在正文任何位置
  const mentionMenuId = useId()
  const [dismissedMention, setDismissedMention] = useState<string | null>(null)
  const [activeMention, setActiveMention] = useState(0)
  const [mentionState, setMentionState] = useState<MentionSearchState | null>(null)
  const mentionSearch = useRef<ReturnType<typeof createMentionSearch> | null>(null)
  const searchFilesRef = useRef(searchFiles)
  searchFilesRef.current = searchFiles
  const mention = searchFiles || sessionId ? mentionQuery(draft.text, caret, selectionEnd) : null
  const mentionKey = mention ? `${mention.start}:${mention.query}` : null
  const mentionMenuOpen = Boolean(focused && !disabled && mention && dismissedMention !== mentionKey)
  const [browserRows, setBrowserRows] = useState<BrowserMention[]>([])
  const [browsersLoading, setBrowsersLoading] = useState(false)
  useEffect(() => {
    setBrowserRows([])
    setBrowsersLoading(Boolean(mentionMenuOpen && sessionId))
    if (!mentionMenuOpen || !sessionId) return
    let live = true
    void browserMentions(sessionId).then(rows => { if (live) setBrowserRows(rows) }).catch(() => { /* 旧宿主和未启用的会话仍可引用文件。 */ }).finally(() => { if (live) setBrowsersLoading(false) })
    return () => { live = false }
  }, [mentionMenuOpen, sessionId])
  const currentFiles = mentionState?.query === mention?.query && !mentionState?.loading && !mentionState?.error ? mentionState?.result?.entries ?? [] : []
  const mentionEntries = mentionMenuOpen ? mentionRows(currentFiles, browserRows, mention?.query ?? '', t('composer.mention.builtin')) : []
  const selectedMention = Math.min(activeMention, Math.max(0, mentionEntries.length - 1))
  const skillPlacement = useComposerLayout(input, expanded, setExpanded, skillMenuOpen || mentionMenuOpen)
  const mounted = useRef(true)
  useEffect(() => {
    if (error) notifyError(error, undefined, `composer:${draftKey}`)
  }, [error, draftKey])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const updateDraft = (next: Draft, nativeEdit = false) => {
    const previous = currentDraft.current
    if (previous.editing?.id !== next.editing?.id || (!nativeEdit && previous.text !== next.text)) mentionHistory.reset()
    recalledHistory.current = null
    currentDraft.current = next
    if (planEditor) planEditor.onText(next.text,next.files)
    else saveDraft(draftKey, next)
    if (mounted.current) setDraft(next)
  }
  const focusInput = (text: string) => {
    setCaret(text.length)
    setSelectionEnd(text.length)
    queueMicrotask(() => { input.current?.focus(); input.current?.setSelectionRange(text.length, text.length) })
  }
  const exitHistory = () => { if (recalledHistory.current) updateDraft({ ...currentDraft.current }) }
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
  const positionInput = (next: { text: string; caret: number }, nativeEdit = false) => {
    updateDraft({ ...currentDraft.current, text: next.text }, nativeEdit)
    setCaret(next.caret)
    setSelectionEnd(next.caret)
    syncMentionSearch(next.text, next.caret, next.caret)
    queueMicrotask(() => { input.current?.focus(); const visible = browserDisplay(next.text.slice(0, next.caret)).length; input.current?.setSelectionRange(visible, visible) })
  }
  const replaceClipboardRange = (field: HTMLTextAreaElement, fragment: string) => {
    const before = currentDraft.current.text
    const left = browserRange(before, 0, field.selectionStart)
    const after = left + fragment + browserRange(before, field.selectionEnd, field.value.length)
    // 使用原生编辑产生撤销记录；可见内容相同时也要写入准确的引用身份。
    clipboardEdit.current = after
    try { field.ownerDocument.execCommand?.(fragment ? 'insertText' : 'delete', false, browserDisplay(fragment)) }
    finally { clipboardEdit.current = null }
    mentionHistory.record(before, after)
    positionInput({ text: after, caret: left.length + fragment.length }, true)
  }
  const copyMentions = (event: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const field = event.currentTarget
    const fragment = browserRange(currentDraft.current.text, field.selectionStart, field.selectionEnd)
    if (!selectedBrowserMentions(fragment).length) return
    const key = crypto.getRandomValues(new Uint32Array(4)).join('-')
    event.clipboardData.setData('text/plain', browserPlainText(fragment))
    event.clipboardData.setData(mentionClipType, key)
    mentionClip.current = { key, fragment }
    event.preventDefault()
    if (cut) replaceClipboardRange(field, '')
  }
  const armGoal = (fromCommand = false) => {
    if (!goalControl?.available) { showError(new Error(t('goal.unavailable'))); return }
    if (currentGoal) { showError(new Error(t('goal.existing'))); return }
    if (running || currentDraft.current.editing) return
    if (currentDraft.current.fileSelections?.length || messageQuotes(currentDraft.current).length) { showError(new Error(t('quote.noCommand'))); return }
    if (currentDraft.current.files.length) { showError(new Error(t('goal.noAttachments'))); return }
    setGoalArmed(true)
    setDismissedSlash(queryKey)
    const text = fromCommand && query ? currentDraft.current.text.slice(0, query.start) + currentDraft.current.text.slice(query.end).trimStart() : currentDraft.current.text.replace(/^\s*\/goal(?:\s+|$)/u, '')
    positionInput({ text, caret: text.length })
  }
  const chooseSkill = (command: SkillCommand) => {
    if (!query) return
    if (command.builtin && command.name === 'goal') { armGoal(true); return }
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
  const chooseMention = (entry: ComposerMention) => {
    if (!mention) return
    setActiveMention(0)
    // 选目录后 token 变成 @dir/，光标还在 token 末尾，浮层继续列这个目录；选文件后光标落在空格后，浮层自然关掉
    positionInput('path' in entry ? completeMention(currentDraft.current.text, mention, entry) : insertBrowserMention(currentDraft.current.text, mention, entry, t('composer.mention.builtin')))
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
  const mergeQuotes = (incoming: readonly MessageQuote[]) => {
    if (disabled || newSession || inFlight.current || !quotesAvailable) { showError(new Error(t('quote.unavailable'))); return }
    if (incoming.some(q => !isMessageQuote(q) || q.sessionId !== sessionId)) { showError(new Error(t('quote.tooLong'))); return }
    if (goalArmed) { showError(new Error(t('quote.noCommand'))); return }
    const next = [...messageQuotes(currentDraft.current)]
    const seen = new Set(next.map(q => JSON.stringify(q)))
    for (const q of incoming) {
      const key = JSON.stringify(q)
      if (!seen.has(key)) { seen.add(key); next.push(q) }
    }
    if (next.length > 1 && !multipleQuotesAvailable) { showError(new Error(t('quote.multipleUnavailable'))); return }
    if (!isMessageQuotes(next)) { showError(new Error(t('quote.limit', { count: MAX_MESSAGE_QUOTES }))); return }
    return next
  }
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
    insertMessage(text, files, quotes = []) {
      if (disabled) return
      if (files.length && goalArmed) { showError(new Error(t('goal.noAttachments'))); return }
      if (files.length && !uploadsAvailable) { showError(new Error(ErrorCode.uploadsUnavailable)); return }
      if (files.length && (pickingRef.current || beginningEdit.current || inFlight.current && currentDraft.current.editing)) return
      const current = currentDraft.current
      const nextQuotes = quotes.length ? mergeQuotes(quotes) : undefined
      if (quotes.length && !nextQuotes) return
      const merged = new Map(current.files.map((file) => [file.uri, file]))
      for (const file of files) merged.set(file.uri, file)
      const joined = current.text.trim() && text ? current.text.replace(/\s+$/, '') + '\n' + text : text || current.text
      updateDraft({ ...(nextQuotes ? withMessageQuotes(current, nextQuotes) : current), files: [...merged.values()] })
      positionInput({ text: joined, caret: joined.length })
    },
    addFileSelection(selection) {
      const d = currentDraft.current
      if (!fileSelectionsAvailable || disabled || goalArmed || d.editing || inFlight.current || beginningEdit.current || !isSourceSelection(selection)) { showError(new Error(t('fileSelection.unavailable'))); return false }
      const entries = d.fileSelections ?? []
      if (!entries.some(s => selectionLabel(s) === selectionLabel(selection) && s.text === selection.text && s.sha256 === selection.sha256)) {
        if (entries.length >= MAX_SOURCE_SELECTIONS) { showError(new Error(t('fileSelection.limit', { count: MAX_SOURCE_SELECTIONS }))); return false }
        updateDraft({ ...d, fileSelections: [...entries, selection] })
      }
      focusInput(d.text)
      return true
    },
    findAnnotation(id) {
      return currentDraft.current.files.find(file => file.browserAnnotation?.id === id)
    },
    insertAnnotation(file) {
      if (disabled || !annotationsAvailable || currentDraft.current.editing || goalArmed || !uploadsAvailable || pickingRef.current || beginningEdit.current || inFlight.current || !isBrowserAnnotation(file.browserAnnotation)) return false
      const current = currentDraft.current
      const others = current.files.filter(value => value.browserAnnotation?.id !== file.browserAnnotation!.id)
      const count = others.filter(value => value.browserAnnotation).length
      const itemCount = others.reduce((sum, value) => sum + (value.browserAnnotation?.items.length ?? 0), 0) + file.browserAnnotation.items.length
      const textCount = [...others, file].reduce((sum, value) => sum + (value.browserAnnotation?.items.reduce((n, item) => n + Array.from(item.text).length, 0) ?? 0), 0)
      if (count >= BROWSER_ANNOTATION_LIMITS.screenshots || itemCount > BROWSER_ANNOTATION_LIMITS.items || textCount > BROWSER_ANNOTATION_LIMITS.totalText) {
        showError(t('webAnnotation.messageLimit', { screenshots: BROWSER_ANNOTATION_LIMITS.screenshots, items: BROWSER_ANNOTATION_LIMITS.items, characters: BROWSER_ANNOTATION_LIMITS.totalText }))
        return false
      }
      updateDraft({ ...current, files: [...others, file] })
      return true
    },
    removeAnnotations(ids) {
      if (disabled || currentDraft.current.editing || inFlight.current || pickingRef.current) return false
      updateDraft({ ...currentDraft.current, files: currentDraft.current.files.filter(file => !file.browserAnnotation || !ids.includes(file.browserAnnotation.id)) })
      return true
    },
    async sendAnnotations(ids) {
      if (!ids.length || !ids.every(id => currentDraft.current.files.some(file => file.browserAnnotation?.id === id))) return false
      return await submit() === true
    },
    restoreQuoteDraft(value) {
      const current = currentDraft.current
      if (disabled || newSession || inFlight.current || !quotesAvailable || goalArmed
        || current.text || current.files.length || current.fileSelections?.length || messageQuotes(current).length || current.editing
        || !isMessageQuotes(messageQuotes(value)) || !messageQuotes(value).length
        || value.quote !== undefined && value.quotes !== undefined
        || messageQuotes(value).some(quote => quote.sessionId !== sessionId)
        || messageQuotes(value).length > 1 && !multipleQuotesAvailable) return false
      updateDraft({ text: value.text, files: [...value.files], ...(value.fileSelections?.length ? { fileSelections: value.fileSelections } : {}), ...messageQuoteFields(messageQuotes(value)) })
      focusInput(value.text)
      return true
    },
    async quoteMessage(quote) {
      const next = mergeQuotes([quote])
      if (!next) return
      if (next.length !== messageQuotes(currentDraft.current).length) updateDraft(withMessageQuotes(currentDraft.current, next))
      focusInput(currentDraft.current.text)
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
        const parsed = readDesignPreferences(current.text)
        // 独立的风格确认本身就是整条消息；只有附在正文后的偏好才需分开保存。
        const hasPreferenceBlock = parsed.tags.length > 0 && (parsed.body.length > 0 || current.text.startsWith('\n\n'))
        const body = hasPreferenceBlock ? parsed.body : current.text
        const preferenceSuffix = current.text.slice(body.length)
        updateDraft({ text: body, files: [], ...messageQuoteFields(messageQuotes(current)), editing: { id: current.id, editId, ...(preferenceSuffix ? { preferenceSuffix } : {}), original: currentDraft.current, attachments: [...current.attachments], ...messageQuoteFields(messageQuotes(current)) } })
        acceptedEdit.current = editId
        setEditReady(true)
        setDismissedSlash(null)
        focusInput(body)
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
    if (planEditor && !planEditor.attachmentsEnabled) { showError(new Error(t('schedule.attachmentUnsupported'))); return }
    if (planEditor && disabled) return
    if (goalArmed) { showError(new Error(t('goal.noAttachments'))); return }
    if (!uploadsAvailable) { showError(new Error(ErrorCode.uploadsUnavailable)); return }
    if (pickingRef.current || beginningEdit.current || inFlight.current && currentDraft.current.editing) return
    pickingRef.current = true
    setPicking(true)
    planEditor?.onPickingChange?.(true)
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
      if (mounted.current) { setPicking(false); planEditor?.onPickingChange?.(false) }
    }
  }
  const pickFiles = () => addFiles(() => {
    if (typeof host.pickFiles !== 'function') throw new Error(ErrorCode.attachmentHostOutdated)
    return host.pickFiles()
  })
  const canDropFiles = () => (!planEditor || Boolean(planEditor.attachmentsEnabled && !disabled)) && !goalArmed && host.kind === 'electron' && uploadsAvailable && !pickingRef.current && !beginningEdit.current && !(inFlight.current && currentDraft.current.editing)
  const { draggingFiles, cancelFileDrag, onDragEnter, onDragOver, onDragLeave, onDrop, onPaste } = useComposerFileTransfer({ canDropFiles, pickingRef, addFiles })
  const visibleFiles: (FileAttachment & { queued?: boolean; fileRef?: DeviceFileRef })[] = [
    ...(draft.editing?.attachments ?? []).map(file => ({ uri: file.path, name: file.name, queued: true, fileRef: file.fileRef, browserAnnotation: file.browserAnnotation })),
    ...draft.files,
  ]
  const removeFile = (file: (typeof visibleFiles)[number]) => {
    const current = currentDraft.current
    if (file.queued && current.editing) updateDraft({ ...current, editing: { ...current.editing, attachments: current.editing.attachments.filter(item => item.path !== file.uri) } })
    else updateDraft({ ...current, files: current.files.filter(item => item.uri !== file.uri) })
    if (!file.queued && !file.fileRef && !inFlight.current) void clientUploads.discard(file.uri)
  }
  const fileSelections = draft.fileSelections ?? []
  const selectedQuotes = messageQuotes(draft)
  const unsupportedQuoteFiles = !quoteFilesAvailable && selectedQuotes.some(quote => quote.attachments?.length)
  const quoteSupport = !unsupportedQuoteFiles && (selectedQuotes.length === 0 || Boolean(quotesAvailable) && (selectedQuotes.length === 1 || Boolean(multipleQuotesAvailable)))
  const canSend = !disabled && !configuring && !submitting && !picking && (!draft.editing || editReady && editingHeld) && Boolean(draft.text.trim() || !selectedQuotes.length && visibleFiles.length) && quoteSupport && (!fileSelections.length || fileSelectionsAvailable)
  const showStop = !newSession && Boolean(running && stopAction) && !draft.editing && !fileSelections.length && !draft.text.trim() && !visibleFiles.length
  // 运行中、草稿为空且有可插队消息时，Enter 不再加入队列，而是按顺序发送下一条。
  // 已交出的 id 记在 ref 里：队列快照回来之前再按 Enter 不会重发同一条。
  // 下一条必须在按键当下重新算，渲染时算好的值不会跟着 ref 更新。
  const queuedHandled = useRef<ReadonlySet<string>>(new Set())
  const queuedReady = Boolean(onSendQueued) && !newSession && Boolean(running) && !disabled && !submitting && !picking && !draft.editing && !goalArmed && !fileSelections.length && !selectedQuotes.length && !draft.text.trim() && !draft.files.length
  const nextQueued = () => queuedReady ? sendableQueuedMessages(queue).find(message => !queuedHandled.current.has(message.id)) : undefined
  const canSendQueued = queuedReady && sendableQueuedMessages(queue).some(message => !queuedHandled.current.has(message.id))
  const recallEnabled = !newSession && !disabled && !configuring && !submitting && !picking && !draft.editing && !skillMenuOpen && !mentionMenuOpen
  const canRecall = recallEnabled && !fileSelections.length && !selectedQuotes.length && !draft.text && !draft.files.length && inputHistory?.some(entry => entry.text || entry.files.length)
  const browsing = recallEnabled ? recalledHistory.current : null
  const canvasLayout = newSession || appearance !== 'default'
  const inputRows = 2
  const submit = async () => {
    if (!canSend || inFlight.current || pickingRef.current) return
    if (planEditor) { input.current?.form?.requestSubmit(); return }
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
    if ([...sent.files, ...(sent.editing?.attachments ?? [])].some(file => file.browserAnnotation) && !annotationsAvailable) { showError(new Error('annotation_runtime_unsupported')); return }
    if ((sent.fileSelections?.length || messageQuotes(sent).length) && (goalArmed || /^\s*\/(?:goal|compact)(?:\s|$)/u.test(sent.text))) { showError(new Error(t('quote.noCommand'))); return }
    const goalMatch = !sent.editing && /^\s*\/goal(?:\s+([\s\S]*))?$/u.exec(sent.text)
    const goalText = goalMatch ? (goalMatch[1] ?? '').trim() : sent.text.trim()
    const goalAction = goalMatch && ['pause', 'resume', 'clear'].includes(goalText) ? goalText as 'pause' | 'resume' | 'clear' : null
    if (goalMatch && !goalText) {
      if (!currentGoal) armGoal()
      return
    }
    const creatingGoal = goalArmed || Boolean(goalMatch && !goalAction)
    if (creatingGoal && (!goalControl?.available || currentGoal || running || sent.files.length || Array.from(goalText).length > 4000)) {
      showError(new Error(t(sent.files.length ? 'goal.noAttachments' : currentGoal ? 'goal.existing' : Array.from(goalText).length > 4000 ? 'goal.tooLong' : 'goal.unavailable')))
      return
    }
    if (goalAction && !goalControl?.onAction) { showError(new Error(t('goal.unavailable'))); return }
    // 内置命令在本地执行，不进队列：运行中保留草稿并提示，空闲时才压缩
    const builtin = sent.editing || sent.files.length ? null : builtinCommand(sent.text, skillCommands)
    const compacting = builtin === COMPACT_COMMAND && Boolean(onCompact)
    if (compacting && running) {
      showError(new Error(t('composer.compactBusy')))
      return
    }
    inFlight.current = true
    setSubmitting(true)
    const references = selectedBrowserMentions(sent.text)
    if (checkQuoteVersions && messageQuotes(sent).some(q => q.attachments?.length)) {
      try {
        const issues = await checkQuoteVersions(messageQuotes(sent))
        if (!mounted.current || currentDraft.current !== sent) throw new Error(t('quote.draftChanged'))
        if (issues.length) {
          setVersionReview({ draft: sent, issues }); inFlight.current = false; setSubmitting(false); return
        }
        setVersionReview(null)
      } catch (error) {
        inFlight.current = false
        if (mounted.current) { showError(error); setSubmitting(false) }
        return
      }
    }
    if (references.length) {
      try {
        const available = sessionId ? await browserMentions(sessionId) : []
        const missing = references.find(ref => !available.some(entry => entry.reference === ref.reference))
        if (missing) throw new Error(t('composer.mention.stale', { name: missing.label }))
        if (!mounted.current || currentDraft.current !== sent) throw new Error(t('quote.draftChanged'))
      } catch (error) {
        showError(error); inFlight.current = false; if (mounted.current) setSubmitting(false); return
      }
    }
    if (sent.editing) {
      try {
        const args = [sent.editing.id, sent.text.trim() + (sent.editing.preferenceSuffix ?? ''), sent.files, sent.editing.attachments.map(file => file.path), sent.editing.editId!] as const
        if (messageQuotes(sent).length || messageQuotes(sent.editing).length) await onSaveQueuedMessage!(...args, sent.quotes ?? sent.quote ?? null)
        else await onSaveQueuedMessage!(...args)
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
    let finishQuoteSend: ((accepted: boolean) => Promise<void>) | undefined
    if (messageQuotes(sent).length && prepareQuoteSend) {
      try {
        finishQuoteSend = await prepareQuoteSend({ text: sent.text, files: sent.files, ...(sent.fileSelections?.length ? { fileSelections: sent.fileSelections } : {}), ...messageQuoteFields(messageQuotes(sent)) })
        if (!mounted.current || peekDraft(draftKey) !== sent) {
          await finishQuoteSend(false)
          if (mounted.current) showError(new Error(t('quote.draftChanged')))
          inFlight.current = false
          if (mounted.current) setSubmitting(false)
          return
        }
      } catch (error) {
        showError(error)
        inFlight.current = false
        if (mounted.current) setSubmitting(false)
        return
      }
    }
    let accepted = false
    // 长选区须等执行设备核对版本。失败或切走时保留原稿，成功也只清除本次草稿。
    const retainUntilAccepted = newSession || Boolean(sent.fileSelections?.length)
    if (!retainUntilAccepted) {
      updateDraft(emptyDraft())
      input.current?.focus()
    }
    try {
      if (goalAction) await goalControl!.onAction!(goalAction)
      else if (creatingGoal) { await onSubmit(goalText, sent.files, { goal: true }); if (mounted.current) setGoalArmed(false) }
      else if (compacting) await onCompact!()
      else if (sent.fileSelections?.length) await onSubmit(sent.text.trim(), sent.files, { fileSelections: sent.fileSelections, ...messageQuoteFields(messageQuotes(sent)) })
      else if (messageQuotes(sent).length) await onSubmit(sent.text.trim(), sent.files, messageQuoteFields(messageQuotes(sent)))
      else await onSubmit(sent.text.trim(), sent.files)
      accepted = true
      // 新会话可能已在 onSubmit 中跳转并卸载输入框，仍须清掉已发送的草稿。
      if (retainUntilAccepted && peekDraft(draftKey) === sent) updateDraft(emptyDraft())
    } catch (err) {
      if (!retainUntilAccepted && mounted.current) {
        // 已卸载的引用由独立备份恢复，避免换账号后迟到的失败重新写回旧稿。
        const latest = peekDraft(draftKey)
        if (!latest?.text && !latest?.files.length && !latest?.fileSelections?.length && !messageQuotes(latest).length) updateDraft(sent)
        else if (sent.files.some(file => file.browserAnnotation) && latest && !latest.editing) {
          const files = new Map(sent.files.map(file => [file.browserAnnotation?.id ?? file.uri, file]))
          for (const file of latest.files) files.set(file.browserAnnotation?.id ?? file.uri, file)
          updateDraft({ ...sent, ...latest, text: [sent.text, latest.text].filter(Boolean).join('\n'), files: [...files.values()] })
        }
      }
      showError(err)
    } finally {
      await finishQuoteSend?.(accepted).catch(showError)
      inFlight.current = false
      if (mounted.current) setSubmitting(false)
    }
    return accepted
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
    const field = event.currentTarget
    if (recalledHistory.current) {
      const end = browserDisplay(currentDraft.current.text).length
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key) || field.selectionStart !== end || field.selectionEnd !== end) exitHistory()
    }
    if (isWindows && event.key === 'Enter' && event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault()
      const field = event.currentTarget
      // 在候选确认前处理；原生编辑保留撤销历史，并通过 onChange 同步草稿。
      if (field.ownerDocument.execCommand?.('insertText', false, '\n')) return
      const { value, selectionStart, selectionEnd } = field
      const text = editBrowserDisplay(draft.text, value.slice(0, selectionStart) + '\n' + value.slice(selectionEnd), selectionStart + 1)
      positionInput({ text, caret: rawBrowserOffset(text, selectionStart + 1) })
      return
    }
    if (event.key === 'Escape' && event.repeat) { event.preventDefault(); return }
    if (event.key === 'Escape' && cancelFileDrag()) { event.preventDefault(); return }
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
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && (mentionEntries.length || browsersLoading || mentionState?.loading || mention?.query === '')) {
        event.preventDefault()
        if (mentionEntries[selectedMention]) chooseMention(mentionEntries[selectedMention])
        return
      }
    }
    // -- 只有浏览态接管方向键；任何编辑或定位动作都回到原生输入。 --
    if (recallEnabled && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      if (event.repeat) { if (recalledHistory.current) event.preventDefault(); return }
      const next = recallHistory(currentDraft.current, recalledHistory.current, inputHistory, event.key === 'ArrowUp' ? 'older' : 'newer')
      if (next) {
        event.preventDefault()
        updateDraft(next.draft)
        recalledHistory.current = next.history
        focusInput(next.draft.text)
        return
      }
    }
    // -- 先退出当前浮层；收起后再次按 Esc 才取消编辑或停止任务。 --
    if (event.key === 'Escape' && expanded) { event.preventDefault(); setExpanded(false); return }
    if (event.key === 'Escape' && currentDraft.current.editing) { event.preventDefault(); void cancelEditing(); return }
    if (event.key === 'Escape' && goalArmed) { event.preventDefault(); setGoalArmed(false); return }
    if (event.key === 'Escape' && running && stopAction && !controlsDisabled) { event.preventDefault(); void stopAction().catch(showError); return }
    if (event.key !== 'Enter') return
    if (!event.shiftKey) {
      event.preventDefault()
      const queuedNext = nextQueued()
      if (queuedNext) {
        // 按住 Enter 不等于连续插队；一次完整按键只交一条。
        if (!event.repeat) {
          const id = queuedNext.id
          queuedHandled.current = new Set(queuedHandled.current).add(id)
          // 交付失败时把 id 放回去，用户再按一次仍能重试这条，而不是静默跳过。
          const failed = (error: unknown) => {
            queuedHandled.current = new Set([...queuedHandled.current].filter(item => item !== id))
            showError(error)
          }
          try { void Promise.resolve(onSendQueued?.(id)).catch(failed) }
          catch (error) { failed(error) }
        }
        return
      }
      void submit()
    }
  }
  const shortcut = t('composer.enterKey')
  const escapeKey = t('composer.escapeKey')
  const sendLabel = t(goalArmed ? 'goal.start' : draft.editing ? 'common.save' : newSession ? 'home.start' : running ? 'session.queue.add' : 'session.send')
  const stopTitle = expanded ? stopLabel : stopLabel + ' · ' + escapeKey
  const queueHint = stopAction && !controlsDisabled ? t('session.queue.hint', { action: stopLabel }) : t('session.queue.add') + ' · ' + shortcut
  const keyboardHint = browsing ? t(browsing.index === 0 ? 'composer.historyNewestHint' : 'composer.historyHint', { index: browsing.index + 1, count: browsing.entries.length })
    : expanded ? t('composer.collapseInput') + ' · ' + escapeKey
    : draft.editing ? t('session.queue.editHint')
    : canSendQueued ? t('session.queue.sendNextHint') : canRecall ? t('composer.recallHint')
    : running ? queueHint : t('composer.keyboardHint', { shortcut })
  const currentActivity = activity ?? (running ? 'running' : newSession && submitting ? 'creating' : configuring ? 'configuring' : undefined)
  const activeWork = currentActivity === 'preparing' || currentActivity === 'uploading' || currentActivity === 'submitting' || currentActivity === 'running' || currentActivity === 'creating' || currentActivity === 'configuring' || currentActivity === 'compacting'
  const canvasNodes = draft.editing ? [] : selectedCanvasNodes
  const editingNotice = draft.editing ? (
    <div className="composer-editing" role="status">
      <span>{t('session.queue.editMessage')}</span>
      <Button type="button" variant="ghost" size="icon-xs" disabled={submitting || picking} aria-label={t('session.queue.cancelEdit')} title={t('session.queue.cancelEdit')} onClick={cancelEditing}><HugeiconsIcon icon={Cancel01Icon} size={13} /></Button>
    </div>
  ) : null
  const issue = versionReview?.draft === draft ? versionReview.issues[0] : undefined
  const decideVersion = (useCurrent: boolean) => {
    if (!issue || currentDraft.current !== draft || inFlight.current) return
    const quotes = messageQuotes(draft).flatMap(quote => {
      if (quote.messageId !== issue.messageId || !quote.attachments?.some(file => file.index === issue.index)) return [quote]
      const next = { ...quote }
      if (useCurrent) next.attachments = quote.attachments.map(file => file.index === issue.index ? { ...file, acceptedSha256: issue.sha256 } : file)
      else delete next.attachments
      return next.text || next.attachments?.length ? [next] : []
    })
    setVersionReview(null); updateDraft(withMessageQuotes(draft, quotes)); focusInput(draft.text)
  }
  const attachments = fileSelections.length || selectedQuotes.length || canvasNodes.length || visibleFiles.length ? (
    <ul className="composer-attachments attachment-grid" aria-label={t('composer.attachments')} aria-live="polite">
      {fileSelections.map((s, index) => <li key={index} className="composer-file attachment-card" title={selectionLabel(s) + '\n' + (s.text ?? t('fileSelection.range'))}>
        <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium">{selectionLabel(s)}</span><span className="block truncate text-xs text-muted-foreground">{s.text ?? t('fileSelection.range')}</span></span>
        <Button type="button" variant="ghost" size="icon-xs" className="composer-file-remove attachment-card-action" aria-label={t('composer.removeAttachment', { name: selectionLabel(s) })} onClick={() => updateDraft({ ...currentDraft.current, fileSelections: currentDraft.current.fileSelections?.filter(x => x !== s) })}>×</Button>
      </li>)}
      {selectedQuotes.map((quote, index) => <li className="composer-quote-item" key={'quote:' + JSON.stringify(quote)}>
        {quoteControl?.(quote, () => {
          updateDraft(withMessageQuotes(currentDraft.current, messageQuotes(currentDraft.current).filter(value => value !== quote)))
          focusInput(currentDraft.current.text)
        }, fileIndex => {
          const kept = quote.attachments?.filter(file => file.index !== fileIndex)
          const next = { ...quote }
          if (kept?.length) next.attachments = kept
          else delete next.attachments
          updateDraft(withMessageQuotes(currentDraft.current, messageQuotes(currentDraft.current).flatMap(value => value !== quote ? [value] : next.text || kept?.length ? [next] : [])))
          focusInput(currentDraft.current.text)
        })}
        <span className="sr-only">{t('quote.position', { index: index + 1, count: selectedQuotes.length })}</span>
      </li>)}
      {canvasNodes.map(node => <li key={'canvas:' + node.id} className="composer-file attachment-card" data-attachment-kind="canvas" title={node.preview ? `${node.title}\n${node.preview}` : node.title}>
        <span className="attachment-card-preview"><HugeiconsIcon icon={Layers01Icon} size={20} strokeWidth={1.6} aria-hidden="true" /></span>
        <span className="composer-file-name attachment-card-title">{node.title}</span>
        {onDismissCanvasNode && <Button type="button" variant="ghost" size="icon-xs" className="composer-file-remove attachment-card-action"
          aria-label={t('composer.removeSelectedCanvasNode', { name: node.title })} title={t('composer.removeSelectedCanvasNode', { name: node.title })}
          onClick={event => {
            event.stopPropagation()
            onDismissCanvasNode(node.id)
            input.current?.focus()
          }}><HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.8} /></Button>}
      </li>)}
      {visibleFiles.map(file => <li key={'file:' + (file.browserAnnotation?.id ?? file.uri)} className="composer-file attachment-card" data-attachment-kind={file.browserAnnotation ? 'annotation' : isImageFile(file.name) ? 'image' : 'file'}
        title={file.name + (file.size === undefined ? '' : '\n' + (file.size < 1024 ? file.size + ' B' : Math.ceil(file.size / 1024) + ' KB'))}>
        {file.browserAnnotation ? <BrowserAnnotationAttachment annotation={file.browserAnnotation}
          source={file.fileRef || file.queued ? { kind: 'workspace', sessionId: file.fileRef?.sessionId ?? sessionId!, path: file.uri, fileRef: file.fileRef } : { kind: 'host', uri: file.uri }}
          scope={sessionId ? { accountId: draftKey.split(':')[0], sessionId } : undefined}
          onRemove={disabled || submitting ? undefined : () => removeFile(file)}
          onEdit={file.queued || disabled || submitting ? undefined : onAnnotationEdit}
          onChange={file.queued || disabled || submitting ? undefined : next => {
            const current = currentDraft.current
            if (inFlight.current || (!current.files.some(item => item.uri === file.uri && item.browserAnnotation === file.browserAnnotation) && !(file.queued && current.editing?.attachments.some(item => item.path === file.uri && item.browserAnnotation === file.browserAnnotation)))) return false
            if (file.queued && current.editing) updateDraft({ ...current, files: [...current.files, next], editing: { ...current.editing, attachments: current.editing.attachments.filter(item => item.path !== file.uri) } })
            else updateDraft({ ...current, files: current.files.map(item => item.uri === file.uri ? next : item) })
            return true
          }} /> : <span className="attachment-card-preview">
          {/* 保留执行设备身份与宿主图片来源；点击图标时才读取并放大。 */}
          {isImageFile(file.name) && !file.uri.startsWith('schedule-attachment:') && (file.queued ? sessionId : true)
            ? <AttachmentImage variant="chip" source={file.fileRef || file.queued ? { kind: 'workspace', sessionId: file.fileRef?.sessionId ?? sessionId!, path: file.uri, fileRef: file.fileRef } : { kind: 'host', uri: file.uri }} name={file.name}><FileTypeIcon path={file.name} size={16} variant="attachment" /></AttachmentImage>
            : <FileTypeIcon path={file.name} size={20} variant="attachment" />}
        </span>}
        {!file.browserAnnotation && <span className="composer-file-name attachment-card-title">{file.name}</span>}
        <Button type="button" variant="ghost" size="icon-xs" className="composer-file-remove attachment-card-action"
          aria-label={t('composer.removeAttachment', { name: file.name })} disabled={Boolean(draft.editing && submitting || planEditor && disabled)}
          onClick={() => removeFile(file)}><HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.8} /></Button>
      </li>)}
    </ul>
  ) : null

  const changeMode = async (next: SessionPermissionMode) => {
    try { await onModeChange(next) }
    catch (error) { if (mounted.current) notifyError(error, t('errors.changeMode')) }
  }
  const attachmentDisabled = Boolean(planEditor && disabled) || goalArmed || picking || beginningEdit.current || Boolean(draft.editing && submitting) || host.kind !== 'electron' || !uploadsAvailable
  // 添加附件统一放在底部加号菜单里，顶部不再为一枚回形针单独占一行。
  // 顶部内容行只在确实有内容时占位：没有附件、类型标签、画布选区或编辑提示时，正文直接从卡片顶部开始。
  const headerRow = headerSlot || editingNotice

  return (
    <div className="conversation-composer" data-new-session={newSession || undefined} data-appearance={appearance} data-canvas-layout={canvasLayout || undefined} data-expanded={expanded || undefined} data-history-browsing={Boolean(browsing) || undefined} data-activity={currentActivity} data-dragging-files={draggingFiles || undefined} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {(activitySlot || currentActivity) && <div className="composer-status">
        <div className="composer-status-content">{activitySlot ?? <div className="composer-activity" role="status" aria-live="polite" aria-atomic="true">
          {/* 不挂转圈。任务运行中动的是回复末尾的活动行，这里只放文字；创建、准备、压缩这些还没有活动行的进行态让文字扫光；
              等待和异常状态挂静态圆点 */}
          {!activeWork && <span className="composer-activity-dot" aria-hidden="true" />}
          <span className={'composer-activity-label' + (activeWork && currentActivity !== 'running' ? ' activity-shine' : '')}>{t('composer.activity.' + currentActivity)}</span>
        </div>}</div>
        {running && stopAction && !goalControl?.executing && !showStop && <Button type="button" variant="ghost" size="xs" className="composer-stop" disabled={controlsDisabled}
          aria-label={stopLabel} title={stopTitle} onClick={() => void stopAction!().catch(showError)}>
          <HugeiconsIcon icon={StopIcon} size={12} aria-hidden="true" />{stopLabel}
        </Button>}
      </div>}
      {expanded && <div className="composer-scrim" aria-hidden="true" onClick={() => setExpanded(false)} />}
      <div className="composer-stack">
        {goalControl?.goal && goalControl.onAction && <GoalPanel key={goalControl.goal.goal_id} goal={goalControl.goal} disabled={controlsDisabled} onAction={goalControl.onAction} />}
        <div className="composer-frame">
        <InputGroup className="composer-surface h-auto flex-col has-[[data-slot=input-group-control]:focus-visible]:ring-1 has-[[data-slot=input-group-control]:focus-visible]:ring-ring/20">
          {skillMenuOpen && <SkillCommandMenu id={skillMenuId} commands={commands} activeIndex={selectedSkill} onActiveChange={setActiveSkill} onChoose={chooseSkill} resolving={resolvingSkill}
            loading={skillsLoading} style={{ maxHeight: skillPlacement.height, ...menuOffset(skillPlacement) }} />}
          {mentionMenuOpen && !skillMenuOpen && <FileMentionMenu id={mentionMenuId} entries={mentionEntries} result={mentionState?.result ?? null} loading={mentionState?.loading || browsersLoading} error={mentionState?.error}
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
              <HugeiconsIcon icon={expanded ? Minimize01Icon : Maximize01Icon} size={14} strokeWidth={1.6} className="size-3.5" aria-hidden="true" />
            </Button>
            <div className="composer-input-row" data-goal-armed={goalArmed || undefined}>
              {goalArmed && <Button type="button" variant="ghost" size="xs" className="composer-goal-prefix" aria-pressed={true} aria-label={t('goal.exitMode')} title={t('goal.exitMode')} disabled={Boolean(!goalControl?.available || disabled || running || draft.editing)} onClick={() => { setGoalArmed(false); focusInput(currentDraft.current.text) }}>
                <GoalIcon /><span>{t('goal.label')}</span><HugeiconsIcon icon={Cancel01Icon} size={12} />
              </Button>}
              <InputGroupTextarea
                ref={input}
                className="composer-input"
                dir={draft.text ? 'auto' : undefined}
                rows={inputRows}
                maxLength={planEditor ? 8000 : undefined}
                style={{ '--composer-input-rows': inputRows, height: 'auto' } as CSSProperties}
                placeholder={goalArmed ? t('goal.placeholder') : placeholder ?? t(searchFiles ? 'composer.placeholderMention' : 'composer.placeholder')}
                aria-label={draft.editing ? t('session.queue.editMessage') : t(newSession ? 'home.taskDescription' : 'session.composer')}
                aria-describedby={keyboardHintId}
                aria-autocomplete="list"
                aria-controls={skillMenuOpen ? skillMenuId : mentionMenuOpen ? mentionMenuId : undefined}
                aria-activedescendant={skillMenuOpen ? (commands.length && !skillsLoading ? skillMenuId + '-' + selectedSkill : undefined) : mentionMenuOpen && mentionEntries.length ? mentionMenuId + '-' + selectedMention : undefined}
                value={browserDisplay(draft.text)}
                disabled={Boolean((draft.editing || beginningEdit.current) && submitting)}
                onChange={(event) => {
                  const before = currentDraft.current.text, value = event.target.value
                  const kind = (event.nativeEvent as InputEvent | undefined)?.inputType
                  const text = clipboardEdit.current ?? mentionHistory.input(before, value, event.target.selectionStart, kind)
                  const at = rawBrowserOffset(text, event.target.selectionStart), end = rawBrowserOffset(text, event.target.selectionEnd)
                  updateDraft({ ...currentDraft.current, text }, true)
                  setCaret(at)
                  setSelectionEnd(end)
                  setDismissedSlash(null)
                  setDismissedMention(null)
                  syncMentionSearch(text, at, end)
                }}
                onSelect={event => {
                  const text = currentDraft.current.text
                  const at = rawBrowserOffset(text, event.currentTarget.selectionStart), end = rawBrowserOffset(text, event.currentTarget.selectionEnd)
                  setCaret(at)
                  setSelectionEnd(end)
                  syncMentionSearch(text, at, end)
                }}
                onFocus={() => { setFocused(true); syncMentionSearch(currentDraft.current.text, caret, selectionEnd) }}
                onPointerDown={exitHistory}
                onBlur={() => { exitHistory(); setFocused(false); mentionSearch.current?.cancel() }}
                onKeyDown={onKeyDown}
                onCopy={event => copyMentions(event, false)}
                onCut={event => copyMentions(event, true)}
                onPaste={event => {
                  const clip = mentionClip.current
                  if (!clip || event.clipboardData.getData(mentionClipType) !== clip.key || event.clipboardData.getData('text/plain') !== browserPlainText(clip.fragment)) { onPaste(event); return }
                  event.preventDefault()
                  replaceClipboardRange(event.currentTarget, clip.fragment)
                }}
                autoFocus={!planEditor}
              />
            </div>
            {(headerRow || attachments) && <InputGroupAddon align="block-start" className="composer-header flex-col items-stretch gap-0 p-0">
              {headerRow && <div className="composer-header-row">
                <div className="composer-header-content">
                  {headerSlot}
                  {editingNotice}
                </div>
              </div>}
              {attachments}
              {selectedQuotes.length > 0 && !quoteSupport && <p role="status" className="text-xs text-muted-foreground">{t(unsupportedQuoteFiles ? 'quote.filesUnavailable' : selectedQuotes.length > 1 ? 'quote.multipleUnavailable' : 'quote.unavailable')}</p>}
              {issue && <div role="alert" className="text-xs"><p>{t(issue.status === 'changed' ? 'quote.fileChanged' : 'quote.fileUnverified', { name: issue.name })}</p>
                <Button type="button" variant="outline" size="xs" onClick={() => decideVersion(true)}>{t('quote.useCurrent')}</Button>
                <Button type="button" variant="ghost" size="xs" onClick={() => decideVersion(false)}>{t('quote.textOnly')}</Button>
              </div>}
            </InputGroupAddon>}
            <InputGroupAddon align="block-end" className="composer-toolbar">
              <div className="composer-tools">
                <ComposerMenu
                  side="top"
                  resourceCount={resourceCount}
                  goalControl={goalControl ? { disabled: Boolean(!goalControl.available || disabled || running || currentGoal || draft.editing), onSelect: () => { armGoal(); return input.current } } : undefined}
                  onAddFiles={planEditor && !planEditor.attachmentsEnabled ? undefined : () => void pickFiles()}
                  filesDisabled={attachmentDisabled}
                  picking={picking}
                  filesDisabledHint={!uploadsAvailable ? t('errors.codes.uploads_unavailable') : undefined}
                  onMention={searchFiles || sessionId ? closeMenu => { closeMenu(input.current); useMention() } : undefined}>
                  {closeMenu => capabilityControl?.(closeMenu, () => { closeMenu(input.current); useSkill() })}
                </ComposerMenu>
                {expertControl}
                {designControls}
                {currentGoal && <span className="composer-goal-chip"><GoalIcon /><span>{t('goal.mode')}</span></span>}
              </div>
              <div className="composer-actions">
                {/* 权限模式运行中和其他配置应用中都能切；模型和思考深度仍要等轮次结束。创建任务把权限放到卡片底边，和项目同属执行环境。 */}
                {!newSession && !permissionPreset && <PermissionControl mode={mode} disabled={Boolean(controlsDisabled)} onChange={changeMode} />}
                <div className="composer-model-context" role={newSession ? undefined : 'group'} aria-label={newSession ? undefined : t('composer.modelContext')}>
                  {modelControl}
                </div>
                {!planEditor && <Button
                  type="button"
                  size="icon-sm"
                  className="composer-send"
                  disabled={showStop ? controlsDisabled : !canSend}
                  aria-label={showStop ? stopLabel : sendLabel}
                  title={showStop ? stopTitle : sendLabel + ' · ' + shortcut}
                  onClick={showStop ? () => void stopAction!().catch(showError) : () => void submit()}
                >
                  {showStop ? <span className="composer-stop-icon" aria-hidden="true" /> : !newSession && (submitting || configuring) ? <Spinner className="size-4" /> : <HugeiconsIcon icon={draft.editing ? Tick02Icon : ArrowUp02Icon} size={19} strokeWidth={2} />}
                </Button>}
              </div>
            </InputGroupAddon>
          </div>
        </InputGroup>
        <div className="composer-footnote">
          {newSession && <div className="composer-project">
            {workspaceControl}
          </div>}
          <span id={keyboardHintId} className="composer-key-hint" aria-live="polite" aria-atomic="true">{planEditor ? t('schedule.saveHint') : keyboardHint}</span>
          {newSession && !permissionPreset && <PermissionMenu mode={mode} fixed={Boolean(planEditor)} disabled={Boolean(controlsDisabled || submitting)} onChange={changeMode} />}
        </div>
        </div>
      </div>
    </div>
  )
}
