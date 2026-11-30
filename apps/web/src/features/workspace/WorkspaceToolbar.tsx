/**
 * [INPUT]: 依赖共享 UI、完整值复制按钮、Sonner 通知、工作区路径函数与宿主文件定位接口。
 * [OUTPUT]: 提供路径导航或紧凑文件标题；悬停或聚焦标题显示工作区相对路径，工作区外保留完整路径；路径按原顺序呈现，复制结果使用完成时的语言。
 * [POS]: workspace 文件及改动页共用工具栏；读取和刷新动作由调用方注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowLeft01Icon, ArrowRight01Icon, Download04Icon, Folder01Icon, FolderOpenIcon, MoreHorizontalIcon, RefreshIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { host } from '@/services/host'
import { ToolCopyButton } from '@/shared/ui/ToolCopyButton'
import { notifyError } from '@/shared/notify-error'
import { workspaceAbsolutePath, workspaceBreadcrumbs, workspaceRelativePath } from './workspace-path'

function IconAction({ label, icon, onClick, disabled, busy }: { label: string; icon: ComponentProps<typeof HugeiconsIcon>['icon']; onClick(): void; disabled?: boolean; busy?: boolean }) {
  return <Tooltip>
    <TooltipTrigger render={<Button variant="ghost" size="icon-sm" className="workspace-toolbar-action" aria-label={label} aria-busy={busy || undefined} disabled={disabled} onClick={onClick} />}>
      <HugeiconsIcon icon={icon} size={15} className={busy ? 'motion-safe:animate-spin' : icon === ArrowLeft01Icon ? 'rtl:-scale-x-100' : undefined} />
    </TooltipTrigger>
    <TooltipContent side="bottom">{label}</TooltipContent>
  </Tooltip>
}

export function WorkspaceToolbar({ cwd, path = '', current = true, currentLabel, onNavigate, onBack, backLabel, backDisabled, onRefresh, loading = false, revealPath, copyPath, onDownload, downloading, actions, compact = false }: {
  cwd: string
  compact?: boolean
  actions?: ReactNode
  onDownload?(): void
  downloading?: boolean
  path?: string
  /** The last segment is the displayed file/folder, rather than a link to Files. */
  current?: boolean
  /** 当前文件的展示名（如附件原名）；不给就用路径最后一段 */
  currentLabel?: string
  onNavigate(path: string): void
  onBack?: () => void
  backLabel?: string
  backDisabled?: boolean
  onRefresh(): void
  loading?: boolean
  revealPath?: string
  copyPath?: string
}) {
  const { t, i18n } = useTranslation()
  const absolutePath = workspaceAbsolutePath(copyPath ?? path, cwd)
  const displayPath = workspaceRelativePath(absolutePath, cwd) ?? absolutePath
  const parts = workspaceBreadcrumbs(path, cwd)
  const hidden = parts && parts.length > 4 ? parts.slice(1, -2) : []
  const visible = hidden.length ? [parts![0], ...parts!.slice(-2)] : parts
  const folderLabel = (name: string) => t('workspace.files.openDirectory', { name: name || t('workspace.title') })
  return <div className="workspace-toolbar">
    {onBack && <IconAction icon={ArrowLeft01Icon} label={backLabel || t('workspace.files.up')} disabled={backDisabled} onClick={onBack} />}
    <nav className="workspace-breadcrumb" aria-label={t('workspace.files.location')}>
      {compact ? <Tooltip>
        <TooltipTrigger render={<span className="workspace-file-title" tabIndex={0} />}><span><bdi>{currentLabel || path.replaceAll('\\', '/').split('/').at(-1)}</bdi></span></TooltipTrigger>
        <TooltipContent side="bottom" align="start" className="workspace-file-path-tooltip"><bdi dir="ltr" className="min-w-0">{displayPath}</bdi></TooltipContent>
      </Tooltip> : visible ? <ol>
        {visible.map((part, index) => <li key={part.path}>
          {index > 0 && <HugeiconsIcon icon={ArrowRight01Icon} size={10} className="workspace-breadcrumb-separator rtl:-scale-x-100" aria-hidden="true" />}
          {current && part === parts!.at(-1)
            ? <span className="workspace-breadcrumb-current" aria-current="page" title={workspaceAbsolutePath(part.path, cwd)}>{index === 0 && <HugeiconsIcon icon={Folder01Icon} size={14} />}<span><bdi>{currentLabel || part.label || t('workspace.title')}</bdi></span></span>
            : <Button variant="ghost" size="xs" className="workspace-breadcrumb-link" title={workspaceAbsolutePath(part.path, cwd)} aria-label={folderLabel(part.label)} onClick={() => onNavigate(part.path)}>{index === 0 && <HugeiconsIcon icon={Folder01Icon} size={14} />}<span>{part.label || t('workspace.title')}</span></Button>}
          {index === 0 && hidden.length > 0 && <>
            <HugeiconsIcon icon={ArrowRight01Icon} size={10} className="workspace-breadcrumb-separator rtl:-scale-x-100" aria-hidden="true" />
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={t('workspace.files.ancestors')} />}><HugeiconsIcon icon={MoreHorizontalIcon} size={14} /></DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-w-80">
                {hidden.map(ancestor => <DropdownMenuItem key={ancestor.path} onClick={() => onNavigate(ancestor.path)}><HugeiconsIcon icon={Folder01Icon} size={14} /><bdi dir="ltr" className="truncate">{ancestor.path}</bdi></DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
          </>}
        </li>)}
      </ol> : <span className="workspace-breadcrumb-current" title={path}><bdi dir="ltr">{path}</bdi></span>}
      {copyPath !== undefined && <ToolCopyButton key={absolutePath} className="workspace-toolbar-action" tooltipSide="bottom" text={absolutePath} label={t('files.copyFullPath')}
        onCopyResult={copied => { if (copied) toast.success(i18n.t('files.pathCopied')); else toast.error(i18n.t('files.reference.copyFailed')) }} />}
    </nav>
    <div className="workspace-toolbar-actions">
      {actions}
      {onDownload && <IconAction icon={Download04Icon} label={t('files.download')} disabled={downloading} onClick={onDownload} />}
      {host.kind === 'electron' && revealPath !== undefined && <IconAction icon={FolderOpenIcon} label={t('files.reveal')} onClick={() => void host.revealInFolder(workspaceAbsolutePath(revealPath, cwd)).catch(error => notifyError(error))} />}
      <IconAction icon={RefreshIcon} label={t('files.refresh')} busy={loading} disabled={loading} onClick={onRefresh} />
    </div>
  </div>
}

export function WorkspaceViewModes({ value, options, label, onChange }: { value: string; options: { value: string; label: string; count?: number }[]; label: string; onChange(value: string): void }) {
  if (options.length === 1) return <div className="workspace-view-caption">{options[0].label}{options[0].count !== undefined && <span className="workspace-mode-count">{options[0].count}</span>}</div>
  return <div className="workspace-view-modes" role="group" aria-label={label}>
    {options.map(option => <Button key={option.value} variant="ghost" size="xs" aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
      {option.label}{option.count !== undefined && <span className="workspace-mode-count">{option.count}</span>}
    </Button>)}
  </div>
}
