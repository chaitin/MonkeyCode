import type { ReactNode } from 'react'
import { SidebarTrigger } from '@monkeyai/ui/components/sidebar'
import { cn } from '@monkeyai/ui/lib/utils'
import { usePrefs } from '@/shared/prefs/store'

interface PageHeaderProps {
  title?: ReactNode
  /** 标题前的项目或上级信息 */
  breadcrumb?: ReactNode
  subtitle?: ReactNode
  /** 标题后面的内容（状态、徽章） */
  children?: ReactNode
  /** 右侧内容（操作） */
  right?: ReactNode
  className?: string
  /** 侧栏收起后，是否在页头放回收起聊天列表的按钮。设计对话栏不需要这个入口。 */
  sidebarTrigger?: boolean
}

// 每个页面的头部行。左端可展开导航，右侧操作由具体页面提供。
export function PageHeader({ title, breadcrumb, subtitle, children, right, className, sidebarTrigger = true }: PageHeaderProps) {
  const sidebarOpen = usePrefs((s) => s.sidebarOpen)

  return (
    <header data-slot="page-header" className={cn('flex h-12 min-w-0 shrink-0 items-center gap-3 border-b border-border/50 px-4', subtitle && 'h-14', className)}>
      {sidebarTrigger && !sidebarOpen && <SidebarTrigger className="-ml-1.5" />}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          {title && (
            <>
              {breadcrumb && (
                <>
                  <div className="min-w-[min(3ch,35%)] max-w-[min(35%,12rem)] text-xs text-muted-foreground">{breadcrumb}</div>
                  <span aria-hidden="true" className="shrink-0 text-muted-foreground/40">/</span>
                </>
              )}
              <div className="min-w-0 font-medium">
                {typeof title === 'string' ? <span className="block truncate" title={title}>{title}</span> : title}
              </div>
            </>
          )}
          {children && <div className="ml-1 flex shrink-0 items-center gap-2">{children}</div>}
        </div>
        {subtitle && <div className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {right}
      </div>
    </header>
  )
}
