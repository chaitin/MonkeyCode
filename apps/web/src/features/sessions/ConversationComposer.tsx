import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowUp02Icon, Attachment01Icon, Cancel01Icon, File01Icon, FlashIcon, ShieldPlusIcon, StopIcon } from '@hugeicons/core-free-icons'
import type { FileAttachment } from '@monkeyai/host-bridge'
import type { SessionPermissionMode, SkillCommand } from '@monkeyai/protocol'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Button } from '@monkeyai/ui/components/button'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '@monkeyai/ui/components/input-group'
import { host } from '@/services/host'
import { errorMessage, isReportedError } from '@/shared/errors'
import { notifyError } from '@/shared/notify-error'
import { ComposerMenu } from './ComposerMenu'
import { SkillCommandMenu } from './SkillCommandMenu'
import { beginSkillCommand, completeSkillCommand, matchSkillCommands, slashQuery } from './skill-commands'
import { ErrorCode } from '@monkeyai/protocol'
import './composer.css'

type Draft = { text: string; files: FileAttachment[] }
const drafts = new Map<string, Draft>()
const emptyDraft = (): Draft => ({ text: '', files: [] })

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
  capabilityControl?: (closeMenu: () => void, useSkill: () => void) => ReactNode
  skillCommands?: SkillCommand[]
  skillsLoading?: boolean
  skillsError?: string
  mode: string
  onModeChange(mode: SessionPermissionMode): void | Promise<void>
  context?: { used?: number; size?: number }
  workspace: string
  workspaceControl?: ReactNode
  newSession?: boolean
  disabled?: boolean
  controlsDisabled?: boolean
  configuring?: boolean
  running?: boolean
  activity?: ComposerActivity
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
  capabilityControl,
  skillCommands = [],
  skillsLoading,
  skillsError,
  mode,
  onModeChange,
  context,
  workspace,
  workspaceControl,
  newSession,
  disabled,
  controlsDisabled = disabled,
  configuring,
  running,
  activity,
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
  const input = useRef<HTMLTextAreaElement>(null)
  const skillMenuId = useId()
  const [caret, setCaret] = useState(() => draft.text.length)
  const [selectionEnd, setSelectionEnd] = useState(() => draft.text.length)
  const [focused, setFocused] = useState(false)
  const [dismissedSlash, setDismissedSlash] = useState<string | null>(null)
  const [activeSkill, setActiveSkill] = useState(0)
  const [skillPlacement, setSkillPlacement] = useState({ above: true, height: 280 })
  const query = slashQuery(draft.text, caret, selectionEnd)
  const queryKey = query ? `${query.start}:${query.query}` : null
  const skillMenuOpen = Boolean(focused && !disabled && query && dismissedSlash !== queryKey)
  const commands = matchSkillCommands(skillCommands, query?.query ?? '')
  const selectedSkill = Math.min(activeSkill, Math.max(0, commands.length - 1))
  const mounted = useRef(true)
  useEffect(() => {
    if (error) notifyError(error, undefined, `composer:${draftKey}`)
  }, [error, draftKey])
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
  const positionInput = (next: { text: string; caret: number }) => {
    updateDraft({ ...currentDraft.current, text: next.text })
    setCaret(next.caret)
    setSelectionEnd(next.caret)
    queueMicrotask(() => { input.current?.focus(); input.current?.setSelectionRange(next.caret, next.caret) })
  }
  const chooseSkill = (command: SkillCommand) => {
    if (!query) return
    positionInput(completeSkillCommand(currentDraft.current.text, query, command.name))
    setDismissedSlash(queryKey)
  }
  const useSkill = () => {
    setDismissedSlash(null)
    setFocused(true)
    positionInput(beginSkillCommand(currentDraft.current.text))
  }
  useEffect(() => { setActiveSkill(0) }, [queryKey])
  useLayoutEffect(() => {
    if (!skillMenuOpen || !input.current) return
    const surface = input.current.closest('[data-slot="input-group"]') ?? input.current
    const measure = () => {
      const rect = surface.getBoundingClientRect()
      const above = Math.max(0, rect.top - 12), below = Math.max(0, window.innerHeight - rect.bottom - 12)
      const onTop = above >= 180 || above >= below
      const height = Math.max(40, Math.min(280, onTop ? above : below))
      setSkillPlacement(previous => previous.above === onTop && previous.height === height ? previous : { above: onTop, height })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resize?.observe(surface)
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); resize?.disconnect() }
  }, [skillMenuOpen])
  useImperativeHandle(ref, () => ({
    setText(text) {
      positionInput({ text, caret: text.length })
    },
  }))
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = Math.min(el.scrollHeight, 240) + 'px'
  }, [draft.text])

  const showError = (err: unknown) => {
    if (isReportedError(err)) return
    const message = errorMessage(err)
    const attachmentError = message.match(/attachment_(not_file|not_local|unavailable|copy_failed): ([\s\S]*)/)
    const missingHost = message === ErrorCode.attachmentHostOutdated || message.includes("No handler registered for 'dialog:pickFiles'") || /No handler registered for 'attachments:(resolve|paste)'/.test(message) || /attachment_(unsupported|too_large):/.test(message)
    if (mounted.current)
      notifyError(missingHost ? t('composer.attachmentRestart') : attachmentError ? t('composer.attachmentError.' + attachmentError[1], { name: attachmentError[2] }) : /attachment_paste_failed/.test(message) ? t('composer.attachmentError.paste_failed') : message === 'attachment_directory_invalid' ? t('composer.attachmentError.directory_invalid') : err)
  }
  const addFiles = async (resolve: () => Promise<FileAttachment[]>) => {
    if (pickingRef.current) return
    pickingRef.current = true
    setPicking(true)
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
    if (typeof host.pickFiles !== 'function') throw new Error(ErrorCode.attachmentHostOutdated)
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
  const canSend = !disabled && !configuring && !running && !submitting && !picking && Boolean(draft.text.trim() || draft.files.length)
  const submit = async () => {
    if (!canSend || inFlight.current || pickingRef.current) return
    const sent = currentDraft.current
    inFlight.current = true
    setSubmitting(true)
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
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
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
    if (event.key !== 'Enter') return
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
      {(activitySlot || currentActivity) && <div className="composer-status">
        {activitySlot ?? <div className="composer-activity" role="status" aria-live="polite" aria-atomic="true">
          {activeWork ? <Spinner className="composer-activity-icon" /> : <span className="composer-activity-dot" aria-hidden="true" />}
          <span className="composer-activity-label">{t('composer.activity.' + currentActivity)}</span>
        </div>}
      </div>}
      <InputGroup className="composer-surface has-[[data-slot=input-group-control]:focus-visible]:ring-1 has-[[data-slot=input-group-control]:focus-visible]:ring-ring/20">
        {skillMenuOpen && <SkillCommandMenu id={skillMenuId} commands={commands} activeIndex={selectedSkill} onActiveChange={setActiveSkill} onChoose={chooseSkill}
          loading={skillsLoading} error={skillsError} style={{ maxHeight: skillPlacement.height, ...(skillPlacement.above ? { bottom: 'calc(100% + 8px)' } : { top: 'calc(100% + 8px)' }) }} />}
        {draggingFiles && (
          <div role="status" className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-[inherit] bg-background/95 text-sm font-medium">
            <HugeiconsIcon icon={Attachment01Icon} size={20} />
            {t('composer.dropFiles')}
          </div>
        )}
        <InputGroupTextarea
          ref={input}
          className="composer-input"
          rows={2}
          placeholder={t(skillCommands.length ? 'composer.skillPlaceholder' : newSession ? 'home.prompt' : 'composer.placeholder')}
          aria-label={t(newSession ? 'home.prompt' : 'composer.placeholder')}
          aria-autocomplete="list"
          aria-controls={skillMenuOpen ? skillMenuId : undefined}
          aria-activedescendant={skillMenuOpen && commands.length && !skillsLoading ? skillMenuId + '-' + selectedSkill : undefined}
          value={draft.text}
          onChange={(event) => {
            updateDraft({ ...currentDraft.current, text: event.target.value })
            setCaret(event.target.selectionStart ?? event.target.value.length)
            setSelectionEnd(event.target.selectionEnd ?? event.target.value.length)
            setDismissedSlash(null)
          }}
          onSelect={event => { setCaret(event.currentTarget.selectionStart); setSelectionEnd(event.currentTarget.selectionEnd) }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          autoFocus
        />
        {(newSession || draft.files.length > 0) && (
          <InputGroupAddon align="block-start" className="flex-col items-stretch gap-0 p-0">
            {newSession && (
              <div className="composer-project">
                {workspaceControl}
                {!workspace && <span className="composer-project-hint">{t('composer.projectFolderHint')}</span>}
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
            <ComposerMenu onAddFiles={() => void pickFiles()} filesDisabled={picking || host.kind !== 'electron'} picking={picking}>
              {closeMenu => capabilityControl?.(closeMenu, () => { closeMenu(input.current); useSkill() })}
            </ComposerMenu>
          </div>
          <div className="composer-actions">
            <PermissionControl mode={mode} disabled={controlsDisabled || configuring || running || submitting} onChange={async next => {
              try { await onModeChange(next) }
              catch (error) { if (mounted.current) notifyError(error, t('errors.changeMode')) }
            }} />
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
      <div className="composer-footnote">
        <span className="composer-key-hint">{running ? t('composer.nextMessage') : t('composer.keyboardHint', { shortcut })}</span>
      </div>
    </div>
  )
}

function PermissionControl({ mode, disabled, onChange }: { mode: string; disabled?: boolean; onChange(mode: SessionPermissionMode): void }) {
  const { t } = useTranslation()
  const nextMode: SessionPermissionMode = mode === 'auto' ? 'bypassPermissions' : 'auto'
  const label = t('mode.' + mode, { defaultValue: mode })
  const switchHint = t('composer.switchMode', { mode: t('mode.' + nextMode) })
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="composer-tool composer-permission"
            data-mode={mode}
            disabled={disabled}
            aria-label={t('composer.permissions') + ': ' + label + ' · ' + switchHint}
            onClick={() => {
              if (!disabled) onChange(nextMode)
            }}
          />
        }
      >
        <HugeiconsIcon icon={mode === 'bypassPermissions' ? FlashIcon : ShieldPlusIcon} size={14} strokeWidth={1.6} className="composer-permission-icon size-3.5" />
        <span className="composer-permission-label">{label}</span>
      </TooltipTrigger>
      <TooltipContent side="top" align="start" sideOffset={8} className="composer-tooltip">
        <div className="space-y-3">
          <dl className="space-y-2">
            <div>
              <dt className="font-medium">{t('mode.auto')}</dt>
              <dd className="opacity-80">{t('composer.modeHelp.auto')}</dd>
            </div>
            <div>
              <dt className="font-medium">{t('mode.bypassPermissions')}</dt>
              <dd className="opacity-80">{t('composer.modeHelp.bypassPermissions')}</dd>
            </div>
          </dl>
          <p className="opacity-60">{switchHint}</p>
        </div>
      </TooltipContent>
    </Tooltip>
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
            size="icon-xs"
            className="composer-tool composer-context"
            data-level={ratio !== undefined && ratio >= 1 ? 'full' : ratio !== undefined && ratio >= 0.8 ? 'high' : undefined}
            aria-label={label}
          />
        }
      >
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true" className="size-3.5">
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
