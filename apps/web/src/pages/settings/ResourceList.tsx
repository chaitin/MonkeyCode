/**
 * [INPUT]: 依赖作者清单、设备目录状态、共享页头、布局状态、资源头像与归属摘要和国际化文案。
 * [OUTPUT]: 提供资源页头、卡片与新建按钮。个人资源按策略锁定新建；目录首次读取时显示加载提示，失败后展示作者清单。
 * [POS]: 设置资源列表的展示层；操作由分区组件注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DraftRowsContext, DraftRows, DraftStatus, OwnerInventoryFallback } from './ResourceReviews'
import { useContext, type ComponentProps, type ReactNode } from 'react'
import type { MemberResourceItem } from '@monkeyai/protocol/resource-reviews'
import type { ResourceImageKind, UserSummary } from '@monkeyai/protocol'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { LockKeyIcon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { useResourcePolicy } from './ResourcePolicy'
import { Button } from '@monkeyai/ui/components/button'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@monkeyai/ui/components/empty'
import { ItemMedia } from '@monkeyai/ui/components/item'
import { cn } from '@monkeyai/ui/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { resourceOwnerSummary } from '@/features/settings/resources'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'
import { ResourceHeader } from './ResourceHeader'
import { ResourceLayout } from './ResourceLayout'
import { SectionHint, SectionLoading } from './shared'

export function ResourcePage({ section, actions, children }: { section: 'models' | 'experts' | 'rules' | 'skills' | 'tools'; actions?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation()
  return <ResourceLayout className="resource-page">
    <ResourceHeader title={t(`settings.sections.${section}`)} hint={t(`settings.${section}.hint`)} actions={actions} />
    {children}
  </ResourceLayout>
}

export function ResourceCatalogStatus({ error }: { error: string | null }) {
  if (error == null) return <SectionLoading />
  return <><SectionHint>{error}</SectionHint><OwnerInventoryFallback /></>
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

export function ResourceList({ children, label, empty, emptyText, emptyIcon, drafts, onEditDraft }: { onEditDraft?: (id: string) => void; drafts?: MemberResourceItem[]; children: ReactNode; label: string; empty?: boolean; emptyText?: string; emptyIcon?: ReactNode }) {
  const { t } = useTranslation()
  const grouped = useContext(DraftRowsContext)
  const rows = drafts ?? grouped
  if (empty && !rows.length) return <ResourceEmpty title={emptyText ?? t('settings.resources.noMatches')} icon={emptyIcon} />
  return <ul className="resource-list" aria-label={label}><DraftRows rows={rows} onEdit={onEditDraft} />{children}</ul>
}

export function ResourceRow({ icon, image, reviewId, name, nameContent, description, metadata, user, badges, status, actions, toggle, onOpen, className, ...props }: Omit<ComponentProps<'li'>, 'children'> & {
  icon: ComponentProps<typeof HugeiconsIcon>['icon']
  /** 专家头像、连接器图标；取不到时退回 icon */
  image?: { kind: ResourceImageKind; id: string; path?: string }
  name: string
  reviewId?: string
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
      <div className="resource-card-name review-card-heading">
        <h3>{onOpen
          ? <Button variant="link" className="resource-item-title" title={name} aria-label={name} onClick={onOpen}><span>{nameContent ?? name}</span></Button>
          : <span className="resource-item-title" title={name}>{nameContent ?? name}</span>}</h3>
        {reviewId && <DraftStatus id={reviewId} name={name} />}
      </div>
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

export function ResourceCreateButton({ label, onClick, disabled = false, memberWrite = false }: { label: string; onClick: () => void; disabled?: boolean; memberWrite?: boolean }) {
  const { t } = useTranslation()
  const { rule, canWrite } = useResourcePolicy()
  const denied = memberWrite && rule?.write === 'deny'
  return <Button type="button" size="sm" disabled={disabled || (memberWrite && !canWrite)} aria-description={denied ? t('settings.resources.sharing.writeDenied') : undefined} onClick={onClick}>
    <HugeiconsIcon icon={denied ? LockKeyIcon : PlusSignIcon} size={14} aria-hidden="true" />{label}
  </Button>
}
