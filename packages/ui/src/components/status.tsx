// Adapted from Kibo UI's shadcn registry Status component:
// https://github.com/shadcnblocks/kibo/blob/main/packages/status/index.tsx
// Uses our Base UI Badge; pulse can be disabled for terminal states and respects reduced motion.
import type { ComponentProps, HTMLAttributes } from 'react'
import { Badge } from './badge'
import { cn } from '@monkeyai/ui/lib/utils'

export type StatusProps = ComponentProps<typeof Badge> & {
  status: 'online' | 'offline' | 'maintenance' | 'degraded'
}

export function Status({ className, status, ...props }: StatusProps) {
  return <Badge variant="secondary" className={cn('group/status inline-flex items-center gap-2 overflow-visible', status, className)} {...props} />
}

const colors = 'group-[.online]/status:bg-emerald-500 group-[.offline]/status:bg-red-500 group-[.maintenance]/status:bg-blue-500 group-[.degraded]/status:bg-amber-500'

export function StatusIndicator({ className, pulse = true, ...props }: HTMLAttributes<HTMLSpanElement> & { pulse?: boolean }) {
  return <span aria-hidden="true" className={cn('relative flex size-2 shrink-0', className)} {...props}>
    {pulse && <span className={cn('absolute inline-flex size-full rounded-full opacity-75 motion-safe:animate-ping motion-reduce:hidden', colors)} />}
    <span className={cn('relative inline-flex size-full rounded-full', colors)} />
  </span>
}

export function StatusLabel({ className, children, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('text-muted-foreground', className)} {...props}>{children ?? <>
    <span className="hidden group-[.online]/status:block">Online</span>
    <span className="hidden group-[.offline]/status:block">Offline</span>
    <span className="hidden group-[.maintenance]/status:block">Maintenance</span>
    <span className="hidden group-[.degraded]/status:block">Degraded</span>
  </>}</span>
}
