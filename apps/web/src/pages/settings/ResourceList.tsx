/**
 * [INPUT]: 依赖共享页头、布局状态、Empty 空态、资源头像与归属摘要和国际化文案。
 * [OUTPUT]: 资源页头下展示该类资源的操作限制。 导出资源页面、语义列表、资源卡片、独立空态、创建者与创建按钮；名称、描述、标签依次展示，管理菜单与默认开关分区。
 * [POS]: 设置资源列表的展示层；操作由分区组件注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ComponentProps, ReactNode } from 'react'
import type { ResourceImageKind, UserSummary } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@monkeyai/ui/components/empty'
import { ItemMedia } from '@monkeyai/ui/components/item'
import { cn } from '@monkeyai/ui/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { resourceOwnerSummary } from '@/features/settings/resources'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'
import { ResourcePolicyNotice } from './ResourcePolicy'
import { ResourceHeader } from './ResourceHeader'
import { ResourceLayout } from './ResourceLayout'

export function ResourcePage({ section, actions, children }: { section: 'models' | 'experts' | 'rules' | 'skills' | 'tools'; actions?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation()
  return <ResourceLayout className="resource-page">
    <ResourceHeader title={t(`settings.sections.${section}`)} hint={t(`settings.${section}.hint`)} actions={actions} />
    <ResourcePolicyNotice />
    {children}
  </ResourceLayout>
}

export function ResourceEmpty({ title, icon, actions }: { title: string; icon?: ReactNode; actions?: ReactNode }) {
  return <Empty role="status" className="resource-empty">
    <EmptyHeader>
      {icon && <EmptyMedia variant="icon" className="text-muted-foreground">{icon}</EmptyMedia>}
      <EmptyTitle className="text-sm font-normal text-muted-foreground">{title}</EmptyTitle>
    </EmptyHeader>
    {actions}
  </Empty>
}

export function ResourceList({ children, label, empty, emptyText, emptyIcon }: { children: ReactNode; label: string; empty?: boolean; emptyText?: string; emptyIcon?: ReactNode }) {
  const { t } = useTranslation()
  if (empty) return <ResourceEmpty title={emptyText ?? t('settings.resources.noMatches')} icon={emptyIcon} />
  return <ul className="resource-list" aria-label={label}>{children}</ul>
}

export function ResourceRow({ icon, image, name, nameContent, description, metadata, user, badges, status, actions, toggle, onOpen, className, ...props }: Omit<ComponentProps<'li'>, 'children'> & {
  icon: ComponentProps<typeof HugeiconsIcon>['icon']
  /** 专家头像、连接器图标；取不到时退回 icon */
  image?: { kind: ResourceImageKind; id: string; path?: string }
  name: string
  nameContent?: ReactNode
  description?: ReactNode
  metadata?: ReactNode
  user?: UserSummary | null
  badges?: ReactNode
  status?: ReactNode
  actions?: ReactNode
  toggle?: ReactNode
  onOpen?: () => void
}) {
  return <li {...props} className={cn('resource-card', className)} data-resource-row>
    <div className="resource-card-heading">
      <ItemMedia variant="icon" className="resource-item-media overflow-hidden">
        {image ? <ResourceAvatar {...image} className="size-full object-cover" fallback={image.kind === 'expert' ? <ExpertAvatarFallback id={image.id} className="size-full" /> : <HugeiconsIcon icon={icon} className="size-5" />} /> : <HugeiconsIcon icon={icon} className="size-5" />}
      </ItemMedia>
      <h3 className="resource-card-name">
        {onOpen
          ? <Button variant="link" className="resource-item-title" title={name} aria-label={name} onClick={onOpen}><span>{nameContent ?? name}</span></Button>
          : <span className="resource-item-title" title={name}>{nameContent ?? name}</span>}
      </h3>
    </div>
    <div className="resource-card-content">
      {description && <div className="resource-card-description">{description}</div>}
      {badges && <div className="resource-card-badges">{badges}</div>}
      {status && <div className="resource-card-status">{status}</div>}
    </div>
    {actions && <div className="resource-card-actions">{actions}</div>}
    {(user !== undefined || metadata || toggle) && <div className="resource-card-footer">
      <div className="resource-card-meta">
        {user !== undefined && <ResourceOwner user={user} />}
        {metadata && <span className="resource-card-metadata" title={typeof metadata === 'string' ? metadata : undefined}>{metadata}</span>}
      </div>
      {toggle && <div className="resource-card-default">{toggle}</div>}
    </div>}
  </li>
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
