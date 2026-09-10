import type { ComponentProps, ReactNode } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@monkeyai/ui/components/item'

export function ResourcePage({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 max-w-3xl flex-col gap-6">{children}</div>
}

export function ResourceList({ children }: { children: ReactNode }) {
  return <ItemGroup className="gap-2 has-data-[size=sm]:gap-2">{children}</ItemGroup>
}

export function ResourceRow({
  icon,
  name,
  description,
  metadata,
  badges,
  actions,
  onOpen,
}: {
  icon: ComponentProps<typeof HugeiconsIcon>['icon']
  name: string
  description?: ReactNode
  metadata?: ReactNode
  badges?: ReactNode
  actions?: ReactNode
  onOpen?: () => void
}) {
  return (
    <Item role="listitem" variant="outline" size="sm" className="min-w-0 flex-nowrap">
      <ItemMedia variant="icon" className="self-start translate-y-0.5 text-muted-foreground">
        <HugeiconsIcon icon={icon} size={16} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full min-w-0 overflow-visible">
          {onOpen ? (
            <button
              type="button"
              className="min-w-0 truncate text-left outline-none hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring"
              title={name}
              onClick={onOpen}
            >
              {name}
            </button>
          ) : (
            <span className="min-w-0 truncate" title={name}>
              {name}
            </span>
          )}
          {badges && <span className="flex shrink-0 items-center gap-1">{badges}</span>}
        </ItemTitle>
        {description && <ItemDescription className="line-clamp-2 break-words text-xs leading-5">{description}</ItemDescription>}
        {metadata && <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs leading-5 wrap-anywhere text-muted-foreground">{metadata}</div>}
      </ItemContent>
      {actions && <ItemActions className="shrink-0 self-center">{actions}</ItemActions>}
    </Item>
  )
}

export function ResourceCreateButton({ label, onClick, disabled = false }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <Button type="button" size="sm" disabled={disabled} onClick={onClick}>
      <HugeiconsIcon icon={PlusSignIcon} size={14} />
      {label}
    </Button>
  )
}
