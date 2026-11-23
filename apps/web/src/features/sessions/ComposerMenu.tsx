/**
 * [INPUT]: 依赖输入框动作、页面注入的资源总数、能力状态和菜单组件。
 * [OUTPUT]: 提供加号入口的操作菜单、Markdown 排版开关及能力子菜单；可选数量在箭头前右对齐，零项省略。菜单打开时加号转成叉，不靠一块灰底表示展开。目标入口统一放在加号菜单中，能力不足时保留禁用项。
 * [POS]: 菜单只呈现调用方决定的可用状态，不自行调用宿主或运行时。加号右上角的数量角标保留选择状态，零项只显示加号；悬停与读屏提供完整配置数量。排版开关只写本机展示偏好。
 * 只读子菜单入口沿用灰色外观，展开后在列表顶部显示只读原因，读屏可从入口获取同一提示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, AtIcon, Attachment01Icon, CodeIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { useIsMobile } from '@monkeyai/ui/hooks/use-mobile'
import { GoalIcon } from './GoalPanel'
import { usePrefs } from '@/shared/prefs/store'

export function ComposerMenu({ children, resourceCount = 0, onAddFiles, onMention, goalControl, filesDisabled, filesDisabledHint, picking, side = 'top' }: {
  children?: (close: (focusTarget?: HTMLElement | null) => void) => ReactNode
  resourceCount?: number
  goalControl?: { disabled: boolean; onSelect(): HTMLElement | null | void }
  onAddFiles?(): void
  /** 在光标处插入 @ 打开文件候选；没有可搜索的工作区时不给这一项 */
  onMention?(close: (focusTarget?: HTMLElement | null) => void): void
  filesDisabled?: boolean
  filesDisabledHint?: string
  picking?: boolean
  side?: 'top' | 'bottom'
}) {
  const { t } = useTranslation()
  const hint = resourceCount > 0 ? t('composer.configuredResources', { count: resourceCount }) : t('composer.actions')
  const label = resourceCount > 0 ? `${t('composer.actions')} · ${hint}` : hint
  const [open, setOpen] = useState(false)
  const focusAfterClose = useRef<HTMLElement | null>(null)
  const close = (target?: HTMLElement | null) => { focusAfterClose.current = target ?? null; setOpen(false) }
  return <DropdownMenu open={open} onOpenChange={value => { if (value) focusAfterClose.current = null; setOpen(value) }} modal={false}>
    <Tooltip>
      <TooltipTrigger render={<DropdownMenuTrigger aria-label={label} render={<Button type="button" size="icon-xs" variant="ghost" className="composer-tool composer-options" data-has-resources={resourceCount > 0 ? '' : undefined} />} />}>
        {picking ? <Spinner className="size-3.5" /> : <HugeiconsIcon icon={PlusSignIcon} size={15} strokeWidth={1.8} className="composer-options-icon" />}
        {resourceCount > 0 && <span className="composer-options-count" aria-hidden="true">{resourceCount}</span>}
      </TooltipTrigger>
      <TooltipContent side="top" align="start" sideOffset={8} className="composer-tooltip">{hint}</TooltipContent>
    </Tooltip>
    <DropdownMenuContent aria-label={t('composer.actions')} side={side} align="start" sideOffset={8} className="composer-menu composer-options-menu" finalFocus={() => focusAfterClose.current ?? true}>
      {onAddFiles && <DropdownMenuItem disabled={filesDisabled} onClick={() => { close(); onAddFiles() }} title={filesDisabled ? filesDisabledHint ?? t('composer.attachmentDesktop') : t('composer.attachmentHint')}>
        <HugeiconsIcon icon={Attachment01Icon} size={16} /><span>{t('composer.addAttachment')}</span>
      </DropdownMenuItem>}
      {goalControl && <DropdownMenuItem disabled={goalControl.disabled} onClick={() => close(goalControl.onSelect() ?? null)}><GoalIcon /><span>{t('goal.label')}</span></DropdownMenuItem>}
      {onMention && <DropdownMenuItem onClick={() => onMention(close)} title={t('composer.mention.hint')}>
        <HugeiconsIcon icon={AtIcon} size={16} /><span>{t('composer.mention.menuItem')}</span>
      </DropdownMenuItem>}
      {(onAddFiles || onMention) && children && <DropdownMenuSeparator />}
      {children?.(close)}
      {(onAddFiles || onMention || children) && <DropdownMenuSeparator />}
      <MarkdownToggle />
    </DropdownMenuContent>
  </DropdownMenu>
}

/** 本机展示开关：打开后用户气泡排版加粗和代码块，关闭后回到原文。不改输入框，也不改发出去的字符。 */
function MarkdownToggle() {
  const { t } = useTranslation()
  const enabled = usePrefs(s => s.renderUserMarkdown)
  const update = usePrefs(s => s.update)
  return <DropdownMenuCheckboxItem checked={enabled} closeOnClick={false} title={t('composer.markdownHint')} onCheckedChange={checked => update({ renderUserMarkdown: checked === true })}>
    <HugeiconsIcon icon={CodeIcon} size={16} /><span>{t('composer.markdown')}</span>
  </DropdownMenuCheckboxItem>
}

export function ComposerSubmenu({ label, count = 0, icon, children, disabled, readOnlyHint, onOpen }: {
  label: string
  count?: number
  icon: ComponentProps<typeof HugeiconsIcon>['icon']
  children: ReactNode
  disabled?: boolean
  readOnlyHint?: string
  onOpen?(): void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLDivElement>(null)
  const compact = useIsMobile()
  return <DropdownMenuSub open={open} onOpenChange={value => { setOpen(value); if (value) onOpen?.() }}>
    <DropdownMenuSubTrigger ref={trigger} disabled={disabled} className={readOnlyHint ? 'opacity-40' : undefined} label={label} aria-label={count > 0 ? `${label} · ${count}` : label} aria-description={readOnlyHint} openOnHover delay={140} closeDelay={120}
      onClick={() => { if (!disabled && !open) { setOpen(true); onOpen?.() } }}>
      <HugeiconsIcon icon={icon} size={16} /><span className="min-w-0 flex-1 truncate">{label}</span>
      {count > 0 && <span aria-hidden="true" className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>}
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent side={compact ? 'top' : 'right'} align="start" sideOffset={6} alignOffset={-6} className="composer-menu capability-submenu" aria-label={label}>
      {compact && <DropdownMenuItem closeOnClick={false} className="capability-back" onClick={() => { setOpen(false); trigger.current?.focus() }}>
        <HugeiconsIcon icon={ArrowLeft01Icon} size={14} /><span>{t('composer.backToActions')}</span>
      </DropdownMenuItem>}
      {readOnlyHint && <p role="note" className="capability-note shrink-0">{readOnlyHint}</p>}
      {children}
    </DropdownMenuSubContent>
  </DropdownMenuSub>
}
