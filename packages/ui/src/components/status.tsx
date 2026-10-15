/**
 * [INPUT]: 依赖 React、共享组件与类名工具。
 * [OUTPUT]: 复用 Badge 显示状态、脉冲和可翻译标签。
 * [POS]: 共享 UI 组合组件，页面提供数据与事件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Adapted from Kibo UI's shadcn registry Status component:
// https://github.com/shadcnblocks/kibo/blob/main/packages/status/index.tsx
// Uses our Base UI Badge; pulse can be disabled for terminal states and respects reduced motion.
import type { ComponentProps, HTMLAttributes } from 'react'
import { Badge } from './badge'
import { cn } from '@monkeyai/ui/lib/utils'

export type StatusProps = ComponentProps<typeof Badge> & {
  status: 'online' | 'offline' | 'maintenance' | 'degraded' | 'paused'
}

export function Status({ className, status, ...props }: StatusProps) {
  return <Badge variant="secondary" className={cn('group/status inline-flex items-center gap-2 overflow-visible', status, className)} {...props} />
}

const colors = 'group-[.online]/status:bg-emerald-500 group-[.offline]/status:bg-red-500 group-[.maintenance]/status:bg-blue-500 group-[.degraded]/status:bg-amber-500 group-[.paused]/status:bg-zinc-400'

export function StatusIndicator({ className, pulse = true, ...props }: HTMLAttributes<HTMLSpanElement> & { pulse?: boolean }) {
  return <span aria-hidden="true" className={cn('relative flex size-2 shrink-0', className)} {...props}>
    {pulse && <span className={cn('absolute inline-flex size-full rounded-full opacity-75 motion-safe:animate-ping motion-reduce:hidden', colors)} />}
    <span className={cn('relative inline-flex size-full rounded-full', colors)} />
  </span>
}

export type StatusLabels = Partial<Record<StatusProps['status'], string>>

const DEFAULT_LABELS: Required<StatusLabels> = { online: 'Online', offline: 'Offline', maintenance: 'Maintenance', degraded: 'Degraded', paused: 'Paused' }

/** 没有传 children 时按状态显示文案；应用层通过 labels 传入翻译，默认是英文 */
export function StatusLabel({ className, children, labels, ...props }: HTMLAttributes<HTMLSpanElement> & { labels?: StatusLabels }) {
  const text = { ...DEFAULT_LABELS, ...labels }
  return <span className={cn('text-muted-foreground', className)} {...props}>{children ?? <>
    <span className="hidden group-[.online]/status:block">{text.online}</span>
    <span className="hidden group-[.offline]/status:block">{text.offline}</span>
    <span className="hidden group-[.maintenance]/status:block">{text.maintenance}</span>
    <span className="hidden group-[.degraded]/status:block">{text.degraded}</span>
    <span className="hidden group-[.paused]/status:block">{text.paused}</span>
  </>}</span>
}
