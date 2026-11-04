/**
 * [INPUT]: 依赖国际化、共享按钮与浮层组件，接收权限和上下文投影。
 * [OUTPUT]: 提供单击切换的 PermissionControl、带文字的 PermissionMenu 与 ContextUsage；会话底栏的权限是 32px 按钮里的 16px 模式图标，悬浮提示对照模式并按确认值展示；创建任务的卡片底边显示当前模式名，下拉列出各模式说明；上下文用量画成 16px 饼图（浅色圆盘加实心扇形，从 12 点钟顺时针），不再用像加载转圈的细弧，没有用量时不画。
 * [POS]: 输入框底栏的权限与上下文控件；动作由调用方注入，不读取会话仓库。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, ArrowShrink02Icon, FlashIcon, ShieldPlusIcon } from '@hugeicons/core-free-icons'
import type { SessionPermissionMode } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'

const modeIcon = (mode: string) => (mode === 'bypassPermissions' ? FlashIcon : ShieldPlusIcon)
/** 可切换的两档始终列出；会话里已有的其他模式（逐项确认、仅规划）保留在最前，不被悄悄丢掉。 */
const modeRows = (mode: string) => (mode === 'auto' || mode === 'bypassPermissions' ? ['auto', 'bypassPermissions'] : [mode, 'auto', 'bypassPermissions'])

/** 创建任务的卡片底边：权限是执行环境的一部分，和项目并列显示文字，下拉里逐项说明。 */
export function PermissionMenu({ mode, disabled, onChange }: { mode: string; disabled?: boolean; onChange(mode: SessionPermissionMode): void }) {
  const { t } = useTranslation()
  const label = t('mode.' + mode, { defaultValue: mode })
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger disabled={disabled} render={<Button type="button" variant="ghost" size="xs" className="composer-tool composer-permission composer-permission-menu" data-mode={mode} disabled={disabled} aria-label={t('composer.permissions') + ': ' + label} />}>
        <HugeiconsIcon icon={modeIcon(mode)} size={14} strokeWidth={1.6} aria-hidden="true" />
        <span>{label}</span>
        <HugeiconsIcon icon={ArrowDown01Icon} size={11} strokeWidth={1.8} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" sideOffset={7} className="composer-menu composer-permission-options">
        <DropdownMenuRadioGroup value={mode} onValueChange={next => { if (next !== mode) onChange(next as SessionPermissionMode) }}>
          <DropdownMenuLabel>{t('composer.permissions')}</DropdownMenuLabel>
          {modeRows(mode).map(item => <DropdownMenuRadioItem key={item} value={item} closeOnClick label={t('mode.' + item, { defaultValue: item })}>
            <HugeiconsIcon icon={modeIcon(item)} size={15} strokeWidth={1.6} aria-hidden="true" />
            <span className="composer-permission-option">
              <span>{t('mode.' + item, { defaultValue: item })}</span>
              <span className="composer-permission-option-help">{t('composer.modeHelp.' + item, { defaultValue: '' })}</span>
            </span>
          </DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function PermissionControl({ mode, disabled, onChange }: { mode: string; disabled?: boolean; onChange(mode: SessionPermissionMode): void }) {
  const { t } = useTranslation()
  const nextMode: SessionPermissionMode = mode === 'auto' ? 'bypassPermissions' : 'auto'
  const label = t('mode.' + mode, { defaultValue: mode })
  const switchHint = t('composer.switchMode', { mode: t('mode.' + nextMode) })
  return (
    <Tooltip>
      <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-sm" className="composer-tool composer-permission" data-mode={mode} disabled={disabled} aria-label={t('composer.permissions') + ': ' + label + ' · ' + switchHint} onClick={() => { if (!disabled) onChange(nextMode) }} />}>
        <HugeiconsIcon icon={modeIcon(mode)} size={16} strokeWidth={1.6} className="composer-permission-icon size-4" />
      </TooltipTrigger>
      <TooltipContent side="top" align="center" sideOffset={8} className="composer-tooltip composer-permission-tooltip">
        <PermissionModeHelp mode={mode} nextMode={nextMode} />
      </TooltipContent>
    </Tooltip>
  )
}

function PermissionModeHelp({ mode, nextMode }: { mode: string; nextMode: SessionPermissionMode }) {
  const { t } = useTranslation()
  const rows = modeRows(mode)
  return (
    <div className="space-y-3">
      <dl className="space-y-2">
        {rows.map(item => <div key={item} className="composer-permission-mode" data-current={item === mode ? '' : undefined}>
          <dt className="composer-permission-mode-name">
            <HugeiconsIcon icon={modeIcon(item)} size={14} strokeWidth={1.6} className="size-3.5" aria-hidden="true" />
            <span className="font-medium">{t('mode.' + item, { defaultValue: item })}</span>
            {item === mode && <span className="composer-permission-current">{t('composer.currentMode')}</span>}
          </dt>
          <dd className="opacity-80">{t('composer.modeHelp.' + item, { defaultValue: '' })}</dd>
        </div>)}
      </dl>
      <p className="opacity-60">{t('composer.switchMode', { mode: t('mode.' + nextMode) })}</p>
    </div>
  )
}

const PIE_RADIUS = 6.5
/** 从 12 点钟方向顺时针画出占比为 share（0 到 1，不含 1）的扇形。 */
function pieSlice(share: number) {
  const angle = share * 2 * Math.PI
  const x = 10 + PIE_RADIUS * Math.sin(angle), y = 10 - PIE_RADIUS * Math.cos(angle)
  return `M10 10V${10 - PIE_RADIUS}A${PIE_RADIUS} ${PIE_RADIUS} 0 ${share > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}Z`
}

/** 上下文用量饼图：浅色圆盘上的实心扇形表示已用比例，一眼读成「用了多少」，不像细弧那样被看成加载转圈。
 *  悬停看用量明细，点击打开操作菜单（压缩上下文）；没有压缩入口时只是提示 */
export function ContextUsage({ context, onCompact, compactDisabled }: { context?: { used?: number; size?: number }; onCompact?: () => Promise<void>; compactDisabled?: boolean }) {
  const { t, i18n } = useTranslation()
  const used = context?.used !== undefined && Number.isFinite(context.used) ? Math.max(0, context.used) : undefined
  // 还没有用量（新会话、刚压缩完或运行时没报）时不画：一个空圆盘没有信息，也没有可压缩的东西
  if (!used) return null
  const size = context?.size && Number.isFinite(context.size) && context.size > 0 ? context.size : undefined
  const ratio = used !== undefined && size ? used / size : undefined
  const percentage = ratio === undefined ? '—' : Math.round(ratio * 100) + '%'
  const share = Math.min(1, Math.max(0, ratio ?? 0))
  const format = (value?: number) => (value === undefined ? '—' : Math.round(value).toLocaleString(i18n.language))
  const label = t('composer.contextLabel', { used: format(used), size: format(size) })
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="composer-tool composer-context"
      data-level={ratio !== undefined && ratio >= 1 ? 'full' : ratio !== undefined && ratio >= 0.8 ? 'high' : undefined}
      aria-label={label}
    />
  )
  const tooltip = (
    <Tooltip>
      <TooltipTrigger render={onCompact ? <DropdownMenuTrigger render={button} /> : button}>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true" className="size-4">
          <circle cx="10" cy="10" r={PIE_RADIUS} fill="currentColor" opacity="0.22" />
          {share >= 1 ? <circle cx="10" cy="10" r={PIE_RADIUS} fill="currentColor" /> : share > 0 && <path d={pieSlice(share)} fill="currentColor" />}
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
