/**
 * [INPUT]: 依赖输入框动作、能力状态和菜单组件。
 * [OUTPUT]: 提供输入区操作菜单及能力子菜单。
 * [POS]: 菜单只呈现调用方决定的可用状态，不自行调用宿主或运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, ArrowLeft01Icon, AtIcon, Attachment01Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { useIsMobile } from '@monkeyai/ui/hooks/use-mobile'

export function ComposerMenu({ children, onAddFiles, onMention, filesDisabled, filesDisabledHint, picking, side = 'top' }: {
  children?: (close: (focusTarget?: HTMLElement | null) => void) => ReactNode
  onAddFiles?(): void
  /** 在光标处插入 @ 打开文件候选；没有可搜索的工作区时不给这一项 */
  onMention?(close: (focusTarget?: HTMLElement | null) => void): void
  filesDisabled?: boolean
  filesDisabledHint?: string
  picking?: boolean
  side?: 'top' | 'bottom'
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const focusAfterClose = useRef<HTMLElement | null>(null)
  const close = (target?: HTMLElement | null) => { focusAfterClose.current = target ?? null; setOpen(false) }
  return <DropdownMenu open={open} onOpenChange={value => { if (value) focusAfterClose.current = null; setOpen(value) }} modal={false}>
    <DropdownMenuTrigger aria-label={t('composer.actions')} title={t('composer.actions')} render={<Button type="button" size="xs" variant="ghost" className="composer-tool composer-options" />}>
      {/* 窄宽度下只留 + 图标，把空间让给右侧的模型名；aria-label / title 在 trigger 上，收起后仍可读 */}
      <span className="composer-options-content">
        <HugeiconsIcon icon={PlusSignIcon} size={14} strokeWidth={1.8} className="composer-options-icon size-3.5" />
        <span className="composer-options-label">{t('composer.actions')}</span>
        {picking ? <Spinner className="composer-options-status size-3" /> : <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={1.6} className="composer-model-chevron composer-options-chevron" data-open={open || undefined} />}
      </span>
    </DropdownMenuTrigger>
    <DropdownMenuContent side={side} align="start" sideOffset={8} className="composer-menu composer-options-menu" finalFocus={() => focusAfterClose.current ?? true}>
      {onAddFiles && <DropdownMenuItem disabled={filesDisabled} onClick={() => { close(); onAddFiles() }} title={filesDisabled ? filesDisabledHint ?? t('composer.attachmentDesktop') : t('composer.attachmentHint')}>
        <HugeiconsIcon icon={Attachment01Icon} size={16} /><span>{t('composer.addAttachment')}</span>
      </DropdownMenuItem>}
      {onMention && <DropdownMenuItem onClick={() => onMention(close)} title={t('composer.mention.hint')}>
        <HugeiconsIcon icon={AtIcon} size={16} /><span>{t('composer.mention.menuItem')}</span>
      </DropdownMenuItem>}
      {(onAddFiles || onMention) && <DropdownMenuSeparator />}
      {children?.(close)}
    </DropdownMenuContent>
  </DropdownMenu>
}

export function ComposerSubmenu({ label, icon, children, disabled, onOpen }: {
  label: string
  icon: ComponentProps<typeof HugeiconsIcon>['icon']
  children: ReactNode
  disabled?: boolean
  onOpen?(): void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLDivElement>(null)
  const compact = useIsMobile()
  return <DropdownMenuSub open={open} onOpenChange={value => { setOpen(value); if (value) onOpen?.() }}>
    <DropdownMenuSubTrigger ref={trigger} disabled={disabled} label={label} openOnHover delay={140} closeDelay={120}
      onClick={() => { if (!disabled && !open) { setOpen(true); onOpen?.() } }}>
      <HugeiconsIcon icon={icon} size={16} /><span>{label}</span>
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent side={compact ? 'top' : 'right'} align="start" sideOffset={6} alignOffset={-6} className="composer-menu capability-submenu" aria-label={label}>
      {compact && <DropdownMenuItem closeOnClick={false} className="capability-back" onClick={() => { setOpen(false); trigger.current?.focus() }}>
        <HugeiconsIcon icon={ArrowLeft01Icon} size={14} /><span>{t('composer.backToActions')}</span>
      </DropdownMenuItem>}
      {children}
    </DropdownMenuSubContent>
  </DropdownMenuSub>
}
