/**
 * [INPUT]: 依赖审批投影、工具详情、单次回答、会话模式回调、共享提示浮层与元素尺寸观察。
 * [OUTPUT]: 展示工具用途、折叠详情和单次决定。信任选项说明本会话待审请求和后续操作的授权范围。失败原因按当前窗口语言展示。导出共享问答控件。
 * [POS]: 会话审批展示层；按按钮实测宽度响应分栏、字号和语言变化，保持同一按钮节点与直接授权行为。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { FlashIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import type { SessionPermissionMode } from '@monkeyai/protocol'
import { describeTool, inputRecord, inputText } from '@/entities/tool-call/presentation'
import { useServerLabels } from '@/entities/tool-call/server-labels'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import { InteractionReadStatus } from '@/shared/ui/QuestionCard'
import { friendlyError } from '@/shared/errors'
import type { PermissionAsk, ViewToolCall } from './types'

export { QuestionCard, type QuestionCardProps, type QuestionDetailsRenderer } from '@/shared/ui/QuestionCard'

export function PermissionCard({ ask, cwd, disabled, onAnswer, permissions }: { ask: PermissionAsk; cwd: string; disabled?: boolean; onAnswer: (optionId: string) => void | Promise<void>; permissions?: { mode: string; onChange(mode: SessionPermissionMode): void | Promise<void> } }) {
  const { t } = useTranslation()
  const labels = useServerLabels()
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<{ error: unknown }>()
  const submitting = useRef(false)
  const cardRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const trustRef = useRef<HTMLButtonElement>(null)
  const trustLabelRef = useRef<HTMLSpanElement>(null)
  const [fitsInline, setFitsInline] = useState(false)
  const canTrust = Boolean(permissions && permissions.mode !== 'bypassPermissions')
  const inline = canTrust && fitsInline
  // -- 宽度判定：读取实际文字和间距；切换布局不改按钮节点及测量依据。 --
  useLayoutEffect(() => {
    const card = cardRef.current, content = contentRef.current, actions = actionsRef.current, trust = trustRef.current, label = trustLabelRef.current
    if (!canTrust || !card || !content || !actions || !trust || !label) return
    const buttons = [...actions.children] as HTMLElement[]
    const measure = () => {
      const px = (value: string) => parseFloat(value) || 0
      const contentStyle = getComputedStyle(content), trustStyle = getComputedStyle(trust)
      const actionsWidth = buttons.reduce((width, button) => width + button.offsetWidth, 0) + Math.max(0, buttons.length - 1) * px(getComputedStyle(actions).columnGap)
      const trustWidth = label.offsetWidth + px(trustStyle.paddingLeft) + px(trustStyle.paddingRight) + 2 * px(trustStyle.borderTopWidth)
      const required = actionsWidth + trustWidth + px(contentStyle.paddingLeft) + px(contentStyle.paddingRight) + px(getComputedStyle(card).columnGap)
      if (card.clientWidth) setFitsInline(card.clientWidth >= Math.ceil(required))
    }
    measure()
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    for (const element of [card, content, label, ...buttons]) resize?.observe(element)
    window.addEventListener('resize', measure)
    return () => { resize?.disconnect(); window.removeEventListener('resize', measure) }
  }, [ask.loading, ask.error, ask.options, canTrust])
  if (ask.loading || ask.error) return <div data-interaction="approval" className="me-12 rounded-lg border p-3"><div className="text-sm font-medium">{t('session.permissionTitle')}</div><InteractionReadStatus ask={ask} /></div>
  const tc = ask.toolCall
  const call: ViewToolCall = { id: tc.toolCallId, name: tc.name ?? '', title: tc.title ?? '', kind: tc.kind ?? 'other', status: 'pending', input: tc.rawInput }
  const { action, summary, isPath } = describeTool(call, cwd, labels)
  // 只有已知工具契约里的 description 才是用途；未知 MCP 参数不能被当成审批说明。
  const description = action === 'command' || action === 'commandBackground' || action === 'agent' || action === 'agentBackground' ? inputText(inputRecord(call.input), 'description').trim() : ''
  const purpose = description || (action === 'other' ? summary : '')
  const actionLabel = t(action === 'other' ? 'session.executionTool' : 'tools.actions.' + action)
  const trustHint = t('session.trustConversationHint')
  const options = ask.options.filter(option => option.kind !== 'allow_always')
  const optionLabels: Record<string, string> = { allow_once: 'session.allow', reject_once: 'session.reject' }
  const busy = Boolean(disabled || pending)
  const submit = async (action: () => void | Promise<void>) => {
    if (disabled || submitting.current) return
    submitting.current = true
    setPending(true)
    setFailure(undefined)
    try { await action() }
    catch (error) { setFailure({ error }) }
    finally { submitting.current = false; setPending(false) }
  }
  const optionButton = (option: PermissionAsk['options'][number]) => (
    <Button key={option.optionId} className="min-w-20 rounded-[8px] px-4" variant={option.kind.startsWith('reject') ? 'outline' : 'default'} disabled={busy} onClick={() => { void submit(() => onAnswer(option.optionId)) }}>
      {optionLabels[option.kind] ? t(optionLabels[option.kind]) : option.name}
    </Button>
  )
  return (
    <div ref={cardRef} className={'grid min-w-0 gap-x-6 overflow-hidden rounded-xl border bg-card sm:me-12 ' + (inline ? 'grid-cols-[minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)]')} data-interaction="approval" data-permission-layout={inline ? 'inline' : 'stacked'} aria-busy={busy}>
      <div ref={contentRef} className="col-span-full flex min-w-0 flex-col gap-3 p-4 pb-3">
        <div className="select-text whitespace-pre-wrap break-words text-sm font-medium" dir={purpose ? 'auto' : undefined} data-permission-purpose>
          {purpose || actionLabel}{!purpose && isPath && summary && <> <bdi dir="ltr">{summary}</bdi></>}
        </div>
        <details className="min-w-0 text-sm">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{t('session.permissionDetails')}</summary>
          <div className="mt-3"><ToolDetails call={call} cwd={cwd} approval /></div>
        </details>
      </div>
      <div ref={actionsRef} className={'permission-actions mb-4 flex min-w-0 flex-wrap gap-2 ' + (inline ? 'ms-4' : 'mx-4')}>{options.map(optionButton)}</div>
      {pending && <p role="status" className="col-span-full mx-4 mb-4 text-sm text-muted-foreground">{t('session.permissionSubmitting')}</p>}
      {failure && <p role="alert" dir="auto" className="col-span-full mx-4 mb-4 select-text break-words text-sm text-destructive">{friendlyError(failure.error, t)}</p>}
      {canTrust && permissions && <Tooltip>
        <TooltipTrigger render={<Button ref={trustRef} type="button" aria-description={trustHint} variant={inline ? 'outline' : 'ghost'} className={'permission-trust cursor-pointer px-3 shadow-none hover:bg-muted focus-visible:ring-inset active:not-aria-[haspopup]:translate-y-0 ' + (inline ? 'col-start-2 row-start-2 mb-4 me-4 h-9 rounded-[8px]' : 'h-auto min-h-11 w-full rounded-none border-0 border-t border-border bg-muted/50 py-2')} disabled={busy} onClick={() => { void submit(() => permissions.onChange('bypassPermissions')) }} />}>
          <span ref={trustLabelRef} className="inline-flex w-max max-w-full items-center gap-2 whitespace-normal">
            <HugeiconsIcon icon={FlashIcon} size={14} strokeWidth={1.6} className="size-3.5 shrink-0" aria-hidden="true" />
            {t('session.trustConversation')}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" align={inline ? 'end' : 'center'} sideOffset={8} className="permission-trust-tooltip max-w-[min(280px,calc(100vw-32px))] whitespace-normal leading-relaxed">{trustHint}</TooltipContent>
      </Tooltip>}
    </div>
  )
}
