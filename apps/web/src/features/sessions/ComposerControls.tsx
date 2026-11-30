/**
 * [INPUT]: 依赖国际化、共享按钮与浮层组件，接收权限投影。
 * [OUTPUT]: 提供单击切换的 PermissionControl 与带文字的 PermissionMenu；会话底栏按输入框宽度显示模式文字或仅留 16px 图标，悬浮提示对照模式并按确认值展示；创建任务的卡片底边显示当前模式名，下拉列出各模式说明。上下文用量已移入模型弹窗（widgets/session-controls）。
 * 会话中切到完全信任时，提示复用审批卡对待审请求和后续操作的说明。
 * [POS]: 输入框底栏的权限控件；动作由调用方注入，不读取会话仓库。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, FlashIcon, ShieldPlusIcon } from '@hugeicons/core-free-icons'
import type { SessionPermissionMode } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'

const modeIcon = (mode: string) => (mode === 'bypassPermissions' ? FlashIcon : ShieldPlusIcon)
/** 可切换的两档始终列出；会话里已有的其他模式（逐项确认、仅规划）保留在最前，不被悄悄丢掉。 */
const modeRows = (mode: string) => (mode === 'auto' || mode === 'bypassPermissions' ? ['auto', 'bypassPermissions'] : [mode, 'auto', 'bypassPermissions'])

/** 创建任务的卡片底边：权限是执行环境的一部分，和项目并列显示文字，下拉里逐项说明。 */
export function PermissionMenu({ mode, disabled, fixed, onChange }: { mode: string; disabled?: boolean; fixed?: boolean; onChange(mode: SessionPermissionMode): void }) {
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
          {(fixed ? [mode] : modeRows(mode)).map(item => <DropdownMenuRadioItem key={item} value={item} closeOnClick label={t('mode.' + item, { defaultValue: item })}>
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
        <span className="composer-permission-label">{label}</span>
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
          <dd className="opacity-80">{item === 'bypassPermissions' && item === nextMode ? t('session.trustConversationHint') : t('composer.modeHelp.' + item, { defaultValue: '' })}</dd>
        </div>)}
      </dl>
      <p className="opacity-60">{t('composer.switchMode', { mode: t('mode.' + nextMode) })}</p>
    </div>
  )
}
