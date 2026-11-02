/**
 * [INPUT]: 依赖共享表格、资源头像与固定配色兜底、资源归属摘要和国际化文案。
 * [OUTPUT]: 导出资源列表、列表行、创建者与创建按钮组件。
 * [POS]: 设置资源列表的展示层；操作由分区组件注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ComponentProps, ReactNode } from 'react'
import type { ResourceImageKind, UserSummary } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { ItemMedia } from '@monkeyai/ui/components/item'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@monkeyai/ui/components/table'
import { cn } from '@monkeyai/ui/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { resourceOwnerSummary } from '@/features/settings/resources'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'

export function ResourcePage({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-4">{children}</div>
}

export function ResourceList({ children, label, defaults = false, empty, emptyText }: { children: ReactNode; label: string; defaults?: boolean; empty?: boolean; emptyText?: string }) {
  const { t } = useTranslation()
  return <Table className="table-fixed" aria-label={label}>
    <TableHeader className="bg-muted/50">
      <TableRow className="hover:bg-transparent">
        <TableHead scope="col" className="px-3 text-xs text-muted-foreground">{label}</TableHead>
        <TableHead scope="col" className="w-20 px-2 text-xs text-muted-foreground lg:w-32 lg:px-3">{t('settings.resources.owner')}</TableHead>
        {/* 操作列按内容定宽：共享按钮在 md 起带文字，带启用开关的页还要多放一个开关，宽度跟着文字出现的断点一起变 */}
        <TableHead scope="col" className={cn('px-3 text-right text-xs whitespace-normal text-muted-foreground', defaults ? 'w-36 md:w-48' : 'w-28 md:w-36')}>{t(defaults ? 'settings.resources.defaultUse' : 'settings.resources.operations')}</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {children}
      {empty && <TableRow className="hover:bg-transparent"><TableCell colSpan={3} className="py-12 text-center text-sm whitespace-normal text-muted-foreground">{emptyText ?? t('settings.resources.noMatches')}</TableCell></TableRow>}
    </TableBody>
  </Table>
}

export function ResourceRow({ icon, image, name, description, metadata, user, badges, actions, onOpen }: {
  icon: ComponentProps<typeof HugeiconsIcon>['icon']
  /** 专家头像、连接器图标；取不到时退回 icon */
  image?: { kind: ResourceImageKind; id: string; path?: string }
  name: string
  description?: ReactNode
  metadata?: ReactNode
  user?: UserSummary | null
  badges?: ReactNode
  actions?: ReactNode
  onOpen?: () => void
}) {
  const { t } = useTranslation()
  return <TableRow data-resource-row>
    <TableCell className="px-3 py-3 whitespace-normal">
      <div className="flex min-w-0 items-start gap-3">
        <ItemMedia variant="icon" className="size-9 overflow-hidden rounded-lg bg-muted/60 text-muted-foreground">
          {image ? <ResourceAvatar {...image} className="size-full object-cover" fallback={image.kind === 'expert' ? <ExpertAvatarFallback id={image.id} className="size-full" /> : <HugeiconsIcon icon={icon} className="size-4" />} /> : <HugeiconsIcon icon={icon} className="size-4" />}
        </ItemMedia>
        <div className="min-w-0 flex-1 space-y-1">
          {onOpen
            ? <Button variant="link" className="h-auto max-w-full min-w-0 justify-start p-0 text-left text-foreground" title={name} onClick={onOpen}><span className="truncate">{name}</span></Button>
            : <span className="block truncate font-medium" title={name}>{name}</span>}
          {description && <p className="line-clamp-2 text-xs leading-5 break-words text-muted-foreground">{description}</p>}
          {(metadata || badges) && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 pt-1 text-xs leading-5 text-muted-foreground">
            {badges}
            {metadata && <span className="min-w-0 truncate" title={typeof metadata === 'string' ? metadata : undefined}>{metadata}</span>}
          </div>}
        </div>
      </div>
    </TableCell>
    <TableCell className="px-2 py-3 lg:px-3">
      {user !== undefined ? <ResourceOwner user={user} /> : <span className="text-muted-foreground">—</span>}
    </TableCell>
    <TableCell className="px-3 py-3 text-right">
      <div className="flex items-center justify-end gap-3">
        {actions || (onOpen && <Button size="sm" variant="ghost" onClick={onOpen}>{t('settings.resources.viewDetails')}</Button>)}
      </div>
    </TableCell>
  </TableRow>
}

export function ResourceOwner({ user }: { user?: UserSummary | null }) {
  const { t } = useTranslation()
  const name = user?.name?.trim() || user?.email?.trim() || t('settings.resources.ownerUnknown')
  const email = user?.email?.trim()
  const label = t('settings.resources.ownerLabel', { name: resourceOwnerSummary(user) || name })
  return <Tooltip>
    <TooltipTrigger render={<span tabIndex={0} aria-label={label} className="block max-w-full cursor-default truncate rounded-sm text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />}>{name}</TooltipTrigger>
    <TooltipContent align="start" className="block space-y-1 break-words">
      <p className="font-medium">{t('settings.resources.ownerLabel', { name })}</p>
      {email && email !== name && <p className="break-all opacity-80">{email}</p>}
    </TooltipContent>
  </Tooltip>
}

export function ResourceCreateButton({ label, onClick, disabled = false }: { label: string; onClick: () => void; disabled?: boolean }) {
  return <Button type="button" size="sm" disabled={disabled} onClick={onClick}>
    <HugeiconsIcon icon={PlusSignIcon} size={14} />{label}
  </Button>
}
