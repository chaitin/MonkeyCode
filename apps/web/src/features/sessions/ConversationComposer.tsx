import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, ArrowUp02Icon, Attachment01Icon, Cancel01Icon, File01Icon, Shield01Icon, StopIcon } from '@hugeicons/core-free-icons'
import type { FileAttachment } from '@monkeyai/host-bridge'
import type { SessionPermissionMode } from '@monkeyai/protocol'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@monkeyai/ui/components/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Button } from '@monkeyai/ui/components/button'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '@monkeyai/ui/components/input-group'
import { host } from '@/services/host'
import './composer.css'

type Draft = { text: string; files: FileAttachment[] }
const drafts = new Map<string, Draft>()
const emptyDraft = (): Draft => ({ text: '', files: [] })
const MODES: SessionPermissionMode[] = ['auto', 'bypassPermissions']

// dragenter/dragover 期间 files 可能为空，必须按类型识别文件拖放。
const hasFiles = (transfer: DataTransfer | null) => Boolean(transfer && Array.from(transfer.types).includes('Files'))

export type ComposerActivity = 'running' | 'awaitingApproval' | 'awaitingInput' | 'interrupted' | 'error'

export interface ComposerHandle {
  setText(text: string): void
}

interface ComposerProps {
  ref?: Ref<ComposerHandle>
  draftKey: string
  modelControl: ReactNode
  mode: string
  onModeChange(mode: SessionPermissionMode): void
  context?: { used?: number; size?: number }
  workspace: string
  workspaceControl?: ReactNode
  profileControl?: ReactNode
  newSession?: boolean
  disabled?: boolean
  controlsDisabled?: boolean
  configuring?: boolean
  running?: boolean
  activity?: ComposerActivity
  activityDetail?: string
  activitySlot?: ReactNode
  error?: string | null
  onSubmit(text: string, files: FileAttachment[]): Promise<void>
  onCancel?(): Promise<void>
}

/** 两个入口共用同一套输入、附件和会话配置；切换会话时分别保留草稿。 */
export function ConversationComposer(props: ComposerProps) {
  return <ComposerBody key={props.draftKey} {...props} />
}

function ComposerBody({
  ref,
  draftKey,
  modelControl,
  mode,
  onModeChange,
  context,
  workspace,
  workspaceControl,
  profileControl,
  newSession,
  disabled,
  controlsDisabled = disabled,
  configuring,
  running,
  activity,
  activityDetail,
  activitySlot,
  error,
  onSubmit,
  onCancel,
}: ComposerProps) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(() => drafts.get(draftKey) ?? emptyDraft())
  const currentDraft = useRef(draft)
  const [picking, setPicking] = useState(false)
  const pickingRef = useRef(false)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const dragDepth = useRef(0)
  const [submitting, setSubmitting] = useState(false)
  const inFlight = useRef(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const mounted = useRef(true)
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
    if (next.text || next.files.length) drafts.set(draftKey, next)
    else drafts.delete(draftKey)
    if (mounted.current) setDraft(next)
  }
  useImperativeHandle(ref, () => ({
    setText(text) {
      updateDraft({ ...currentDraft.current, text })
      input.current?.focus()
    },
  }))
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = Math.min(el.scrollHeight, 240) + 'px'
  }, [draft.text])

  const showError = (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    const attachmentError = message.match(/attachment_(not_file|not_local|unavailable|copy_failed): ([\s\S]*)/)
    const missingHost = message === 'attachment_host_outdated' || message.includes("No handler registered for 'dialog:pickFiles'") || /No handler registered for 'attachments:(resolve|paste)'/.test(message) || /attachment_(unsupported|too_large):/.test(message)
    if (mounted.current)
      setLocalError(missingHost ? t('composer.attachmentRestart') : attachmentError ? t('composer.attachmentError.' + attachmentError[1], { name: attachmentError[2] }) : /attachment_paste_failed/.test(message) ? t('composer.attachmentError.paste_failed') : message === 'attachment_directory_invalid' ? t('composer.attachmentError.directory_invalid') : message)
  }
  const addFiles = async (resolve: () => Promise<FileAttachment[]>) => {
    if (pickingRef.current) return
    pickingRef.current = true
    setPicking(true)
    setLocalError(null)
    try {
      const files = await resolve()
      if (!mounted.current) return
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
    if (typeof host.pickFiles !== 'function') throw new Error('attachment_host_outdated')
    return host.pickFiles()
  })
  const canDropFiles = () => host.kind === 'electron' && !pickingRef.current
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
      setLocalError(t('composer.attachmentDesktop'))
      return
    }
    void addFiles(() => {
      if (typeof host.resolveDroppedFiles !== 'function') throw new Error('attachment_host_outdated')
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
      setLocalError(t('composer.attachmentDesktop'))
      return
    }
    void addFiles(() => {
      if (typeof host.resolvePastedFiles !== 'function') throw new Error('attachment_host_outdated')
      return host.resolvePastedFiles(files)
    })
  }
  const canSend = !disabled && !configuring && !running && !submitting && !picking && Boolean(draft.text.trim() || draft.files.length)
  const submit = async () => {
    if (!canSend || inFlight.current || pickingRef.current) return
    const sent = currentDraft.current
    inFlight.current = true
    setSubmitting(true)
    setLocalError(null)
    updateDraft(emptyDraft())
    input.current?.focus()
    try {
      await onSubmit(sent.text.trim(), sent.files)
    } catch (err) {
      // 请求失败时恢复原稿，但不覆盖用户在等待期间新写的内容。
      const latest = drafts.get(draftKey)
      if (!latest?.text && !latest?.files.length) updateDraft(sent)
      showError(err)
    } finally {
      inFlight.current = false
      if (mounted.current) setSubmitting(false)
    }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (!event.shiftKey) {
      event.preventDefault()
      void submit()
    }
  }
  const shortcut = 'Enter'
  const currentActivity = activity ?? (running ? 'running' : newSession && submitting ? 'creating' : configuring ? 'configuring' : undefined)
  const activeWork = currentActivity === 'running' || currentActivity === 'creating' || currentActivity === 'configuring'

  return (
    <div className="conversation-composer" data-new-session={newSession || undefined} data-activity={currentActivity} data-dragging-files={draggingFiles || undefined} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <InputGroup className="composer-surface">
        {draggingFiles && (
          <div role="status" className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[inherit] bg-background/95 text-sm font-medium">
            <HugeiconsIcon icon={Attachment01Icon} size={20} />
            {t('composer.dropFiles')}
          </div>
        )}
        <InputGroupTextarea
          ref={input}
          className="composer-input"
          rows={3}
          placeholder={t(newSession ? 'home.prompt' : 'composer.placeholder')}
          aria-label={t(newSession ? 'home.prompt' : 'composer.placeholder')}
          value={draft.text}
          onChange={(event) => updateDraft({ ...currentDraft.current, text: event.target.value })}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          autoFocus
        />
        {(activitySlot || currentActivity || newSession || draft.files.length > 0) && (
          <InputGroupAddon align="block-start" className="flex-col items-stretch gap-0 p-0">
            {activitySlot ?? (currentActivity && (
              <div className="composer-activity" role="status" aria-live="polite" aria-atomic="true">
                {activeWork ? <Spinner className="composer-activity-icon" /> : <span className="composer-activity-dot" aria-hidden="true" />}
                <span className="composer-activity-label">{t('composer.activity.' + currentActivity)}</span>
                {activityDetail && currentActivity === 'running' && (
                  <span className="composer-activity-detail" title={activityDetail}>
                    {activityDetail}
                  </span>
                )}
              </div>
            ))}
            {newSession && (
              <div className="composer-project">
                {workspaceControl}
                {!workspace && <span className="composer-project-hint">{t('composer.projectFolderHint')}</span>}
                {profileControl}
              </div>
            )}
            {draft.files.length > 0 && (
              <ul className="composer-attachments" aria-label={t('composer.attachments')}>
                {draft.files.map((file) => (
                  <li key={file.uri} className="composer-file" title={file.name}>
                    <HugeiconsIcon icon={File01Icon} size={16} strokeWidth={1.6} />
                    <span className="composer-file-name">{file.name}</span>
                    {file.size !== undefined && <span className="composer-file-size">{file.size < 1024 ? file.size + ' B' : Math.ceil(file.size / 1024) + ' KB'}</span>}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t('composer.removeAttachment', { name: file.name })}
                      onClick={() => updateDraft({ ...currentDraft.current, files: currentDraft.current.files.filter((item) => item.uri !== file.uri) })}
                    >
                      <HugeiconsIcon icon={Cancel01Icon} size={12} strokeWidth={1.8} />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </InputGroupAddon>
        )}
        <InputGroupAddon align="block-end" className="composer-toolbar">
          <div className="composer-tools">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="composer-tool composer-icon"
                    disabled={picking || host.kind !== 'electron'}
                    aria-label={t('composer.addAttachment')}
                    onClick={() => void pickFiles()}
                  />
                }
              >
                {picking ? <Spinner className="size-4" /> : <HugeiconsIcon icon={Attachment01Icon} size={18} strokeWidth={1.6} />}
              </TooltipTrigger>
              <TooltipContent className="composer-tooltip">
                <span>{t(host.kind === 'electron' ? 'composer.attachmentHint' : 'composer.attachmentDesktop')}</span>
              </TooltipContent>
            </Tooltip>
            <PermissionControl mode={mode} disabled={controlsDisabled || configuring || running || submitting} onChange={onModeChange} />
          </div>
          <div className="composer-actions">
            <div className="composer-model-context" role="group" aria-label={t('composer.modelContext')}>
              {modelControl}
              <ContextUsage context={context} />
            </div>
            {running ? (
              <Button
                type="button"
                size="icon-sm"
                className="composer-send"
                aria-label={t('session.cancel')}
                title={t('session.cancel')}
                disabled={disabled}
                onClick={() => {
                  if (onCancel) void onCancel().catch(showError)
                }}
              >
                <HugeiconsIcon icon={StopIcon} size={17} strokeWidth={2} />
              </Button>
            ) : (
              <Button
                type="button"
                size="icon-sm"
                className="composer-send"
                disabled={!canSend}
                aria-label={t(newSession ? 'home.start' : 'session.send')}
                title={t('session.send') + ' · ' + shortcut}
                onClick={() => void submit()}
              >
                {submitting || configuring ? <Spinner className="size-4" /> : <HugeiconsIcon icon={ArrowUp02Icon} size={19} strokeWidth={2} />}
              </Button>
            )}
          </div>
        </InputGroupAddon>
      </InputGroup>
      {(localError || error) && (
        <p className="composer-error" role="alert">
          {localError || error}
        </p>
      )}
      <div className="composer-footnote">
        <span className="composer-key-hint">{running ? t('composer.nextMessage') : t('composer.keyboardHint', { shortcut })}</span>
      </div>
    </div>
  )
}

function PermissionControl({ mode, disabled, onChange }: { mode: string; disabled?: boolean; onChange(mode: SessionPermissionMode): void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="composer-tool composer-permission"
            data-mode={mode}
            disabled={disabled}
            aria-label={t('composer.permissions') + ': ' + t('mode.' + mode)}
            title={t('composer.permissions') + ': ' + t('composer.modeHelp.' + mode)}
          />
        }
      >
        <HugeiconsIcon icon={Shield01Icon} size={15} strokeWidth={1.6} />
        <span>{t('mode.' + mode, { defaultValue: mode })}</span>
        <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={1.8} />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" sideOffset={8} className="composer-menu composer-permission-menu">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('composer.permissions')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={mode}
            onValueChange={(value) => {
              setOpen(false)
              if (value !== mode) onChange(value as SessionPermissionMode)
            }}
          >
            {MODES.map((value) => (
              <DropdownMenuRadioItem key={value} value={value} closeOnClick data-mode={value}>
                <span className="composer-menu-option">
                  <span>{t('mode.' + value)}</span>
                  <span className="composer-menu-help">{t('composer.modeHelp.' + value)}</span>
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ContextUsage({ context }: { context?: ComposerProps['context'] }) {
  const { t, i18n } = useTranslation()
  const used = context?.used !== undefined && Number.isFinite(context.used) ? Math.max(0, context.used) : undefined
  const size = context?.size && Number.isFinite(context.size) && context.size > 0 ? context.size : undefined
  const ratio = used !== undefined && size ? used / size : undefined
  const percentage = ratio === undefined ? '—' : Math.round(ratio * 100) + '%'
  const format = (value?: number) => (value === undefined ? '—' : Math.round(value).toLocaleString(i18n.language))
  const label = t('composer.contextLabel', { used: format(used), size: format(size) })
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="composer-tool composer-context"
            data-level={ratio !== undefined && ratio >= 1 ? 'full' : ratio !== undefined && ratio >= 0.8 ? 'high' : undefined}
            aria-label={label}
          />
        }
      >
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="2.5" opacity="0.16" />
          <circle
            cx="10"
            cy="10"
            r="7"
            pathLength="100"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray={`${Math.min(1, ratio ?? 0) * 100} 100`}
            transform="rotate(-90 10 10)"
          />
        </svg>
      </TooltipTrigger>
      <TooltipContent side="top" align="end" sideOffset={10} className="composer-tooltip composer-context-detail">
        <div className="composer-context-heading">
          <span>{t('session.context')}</span>
          <span>{percentage}</span>
        </div>
        <dl>
          <div>
            <dt>{t('composer.contextUsed')}</dt>
            <dd>{format(used)}</dd>
          </div>
          <div>
            <dt>{t('composer.contextRemaining')}</dt>
            <dd>{format(used !== undefined && size ? Math.max(0, size - used) : undefined)}</dd>
          </div>
          <div>
            <dt>{t('composer.contextWindow')}</dt>
            <dd>{format(size)}</dd>
          </div>
        </dl>
        <p>{t('composer.contextHint')}</p>
      </TooltipContent>
    </Tooltip>
  )
}
