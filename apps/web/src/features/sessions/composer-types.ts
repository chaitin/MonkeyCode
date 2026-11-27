/**
 * [INPUT]: 依赖 React 插槽与引用类型、宿主附件和会话协议。
 * [OUTPUT]: 提供 ComposerProps、ComposerHandle 与 ComposerActivity，约定页面向输入框注入的能力；inputHistory 提供本会话由新到旧的正文与附件，queue 让运行中的空输入回车逐条插队。 包含回到原网页的批注修改回调、目标栏、目标控制和创建目标的提交选项。
 * [POS]: 含独立多段引用标签、发送前备份及空稿恢复的会话输入框类型边界；模型、思考深度与上下文用量统一由 modelControl 注入，资源总数由页面投影后注入，组件继续重导出原有公共类型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode, Ref } from 'react'
import type { BrowserTarget, FileAttachment } from '@monkeyai/host-bridge'
import type { BrowserAnnotation, ComposerDraft, MessageQuote, SourceSelection, SessionGoal, SessionGoalRequest, QueuedMessage, SessionPermissionMode, SessionQueueSnapshot, SkillCommand, WorkspaceSearchResult } from '@monkeyai/protocol'

export type ComposerActivity = 'preparing' | 'uploading' | 'submitting' | 'running' | 'awaitingApproval' | 'awaitingInput' | 'interrupted' | 'error' | 'compacting'

export interface ComposerHandle {
  setText(text: string): void
  setTextIfEmpty(text: string): void
  setTextIfEmptyOrMatching(text: string, previous: string | null): void
  /** 把光标放回输入框末尾；页面被复用、没有重新挂载时 autoFocus 不会再触发，只能显式要一次 */
  focus(): void
  /** 追加正文与附件；编辑重发时同时合并原消息的引用快照。 */
  insertMessage(text: string, files: FileAttachment[], quotes?: readonly MessageQuote[]): void
  addFileSelection(selection: SourceSelection): boolean
  findAnnotation(id: string): FileAttachment | undefined
  insertAnnotation(file: FileAttachment): boolean
  removeAnnotations(ids: string[]): boolean
  sendAnnotations(ids: string[]): Promise<boolean>
  quoteMessage(quote: MessageQuote): Promise<void>
  /** 只把失败引用备份填入空草稿，不自动发送。 */
  restoreQuoteDraft(draft: ComposerDraft): boolean
  editQueuedMessage(message: QueuedMessage): Promise<void>
}

export interface ComposerProps {
  checkQuoteVersions?(quotes: readonly MessageQuote[]): Promise<{messageId:string; index:number; name:string; status:'changed'|'unverified'; sha256:string}[]>
  /** 编辑计划接收文字和本机附件，通过所属表单保存，不创建会话或持久化会话草稿。 */
  planEditor?: { initialText: string; initialFiles?: FileAttachment[]; onText: (text:string, files:FileAttachment[])=>void; attachmentsEnabled?: boolean; onPickingChange?: (busy:boolean)=>void; label: string }
  ref?: Ref<ComposerHandle>
  draftKey: string
  /** 已有会话的 id：编辑待发送消息时附件在会话工作区里，缩略图要经会话读取 */
  sessionId?: string
  /** 页面确认区间已到最新后提供已加载的输入，由新到旧排列；只回填草稿。 */
  inputHistory?: readonly { text: string; files: FileAttachment[] }[]
  fileSelectionsAvailable?: boolean
  annotationsAvailable?: boolean
  onAnnotationsChange?(annotations: BrowserAnnotation[]): void
  onAnnotationEdit?(target: BrowserTarget, id: string, itemId: string): void
  quotesAvailable?: boolean
  multipleQuotesAvailable?: boolean
  quoteFilesAvailable?: boolean
  quoteControl?(quote: MessageQuote, remove: () => void, removeFile: (index: number) => void): ReactNode
  prepareQuoteSend?(draft: ComposerDraft): Promise<(accepted: boolean) => Promise<void>>
  goalControl?: { available: boolean; executing?: boolean; goal?: SessionGoal | null; onAction?(action: SessionGoalRequest['action'], objective?: string): Promise<void> }
  modelControl: ReactNode
  capabilityControl?: (closeMenu: () => void, useSkill: () => void) => ReactNode
  /** 当前勾选的规则、额外技能、知识库和连接器总数；菜单关闭时仍显示。 */
  resourceCount?: number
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
  /** 权限已由调用方预设时不展示权限入口，仍沿用传入的 mode。 */
  permissionPreset?: boolean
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
  /** 待发送队列快照：运行中且草稿为空时，Enter 按顺序把下一条可发送消息插进本轮。 */
  queue?: SessionQueueSnapshot
  /** 立即发送某条排队消息；由页面交给会话 store，输入框只负责选中下一条。 */
  onSendQueued?(id: string): Promise<void> | void
  headerSlot?: ReactNode
  selectedCanvasNodes?: { id: string; title: string; preview?: string }[]
  /** 叉掉输入框里的选中容器。只取消选中，不删除容器。 */
  onDismissCanvasNode?(id: string): void
  designControls?: ReactNode
  appearance?: 'default' | 'canvas' | 'video'
  queueEditingIds?: string[]
  queueEventSeq?: number
  error?: string | null
  onSubmit(text: string, files: FileAttachment[], options?: { goal?: boolean; fileSelections?: SourceSelection[]; quote?: MessageQuote; quotes?: MessageQuote[] }): Promise<void>
  onBeginQueuedEdit?(id: string, editId: string): Promise<QueuedMessage>
  onCancelQueuedEdit?(id: string, editId: string): Promise<void>
  onSaveQueuedMessage?(id: string, text: string, files: FileAttachment[], keepAttachments: string[], editId: string, quote?: MessageQuote | MessageQuote[] | null): Promise<void>
  onCancel?(): Promise<void>
  /** 手动压缩上下文：`/compact` 与上下文菜单共用；新对话没有这个入口 */
  onCompact?(): Promise<void>
}
