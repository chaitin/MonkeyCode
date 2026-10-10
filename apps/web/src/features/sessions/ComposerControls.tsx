/**
 * [INPUT]: 依赖国际化、共享按钮与浮层组件，接收权限和上下文投影。
 * [OUTPUT]: 提供 PermissionControl 与 ContextUsage，展示权限切换和上下文操作。
 * [POS]: 输入框底栏的状态控件；动作由 ConversationComposer 注入，不读取会话仓库。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowShrink02Icon, FlashIcon, ShieldPlusIcon } from '@hugeicons/core-free-icons'
import type { SessionPermissionMode } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'

export function PermissionControl({ mode, disabled, onChange }: { mode: string; disabled?: boolean; onChange(mode: SessionPermissionMode): void }) {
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
      <TooltipContent side="top" align="center" sideOffset={8} className="composer-tooltip composer-permission-tooltip">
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

/** 上下文环形图：悬停看用量明细，点击打开操作菜单（压缩上下文）；没有压缩入口时只是提示 */
export function ContextUsage({ context, onCompact, compactDisabled }: { context?: { used?: number; size?: number }; onCompact?: () => Promise<void>; compactDisabled?: boolean }) {
  const { t, i18n } = useTranslation()
  const used = context?.used !== undefined && Number.isFinite(context.used) ? Math.max(0, context.used) : undefined
  const size = context?.size && Number.isFinite(context.size) && context.size > 0 ? context.size : undefined
  const ratio = used !== undefined && size ? used / size : undefined
  const percentage = ratio === undefined ? '—' : Math.round(ratio * 100) + '%'
  const format = (value?: number) => (value === undefined ? '—' : Math.round(value).toLocaleString(i18n.language))
  const label = t('composer.contextLabel', { used: format(used), size: format(size) })
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="composer-tool composer-context"
      data-level={ratio !== undefined && ratio >= 1 ? 'full' : ratio !== undefined && ratio >= 0.8 ? 'high' : undefined}
      aria-label={label}
    />
  )
  const tooltip = (
    <Tooltip>
      <TooltipTrigger render={onCompact ? <DropdownMenuTrigger render={button} /> : button}>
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
  if (!onCompact) return tooltip
  return (
    <DropdownMenu modal={false}>
      {tooltip}
      <DropdownMenuContent side="top" align="end" sideOffset={8} className="composer-menu">
        <DropdownMenuItem disabled={compactDisabled} title={compactDisabled ? t('composer.compactBusy') : t('composer.compactHint')} onClick={() => void onCompact().catch(() => {})}>
          <HugeiconsIcon icon={ArrowShrink02Icon} size={16} />
          <span>{t('composer.compact')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
