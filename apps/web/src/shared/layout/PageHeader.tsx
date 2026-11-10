/**
 * [INPUT]: 依赖侧栏上下文、共享 SidebarTrigger、翻译与调用方提供的标题和操作。
 * [OUTPUT]: 提供 PageHeader，以 data-slot="page-header" 标记统一页头；窄屏始终保留抽屉入口，桌面入口由调用方控制。
 * [POS]: shared/layout 的页面标题行；会话圆角由 workspace 样式继承，组件不区分创建与加载状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { SidebarTrigger, useSidebar } from '@monkeyai/ui/components/sidebar'
import { cn } from '@monkeyai/ui/lib/utils'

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
  /** 桌面侧栏收起后是否显示入口；窄屏抽屉始终保留入口。 */
  sidebarTrigger?: boolean
}

// 每个页面的头部行。左端可展开导航，右侧操作由具体页面提供。
export function PageHeader({ title, breadcrumb, subtitle, children, right, className, sidebarTrigger = true }: PageHeaderProps) {
  const { open, isMobile } = useSidebar()
  const { t } = useTranslation()

  return (
    <header data-slot="page-header" className={cn('flex h-12 min-w-0 shrink-0 items-center gap-3 border-b border-border/50 px-4', subtitle && 'h-14', className)}>
      {(isMobile || sidebarTrigger && !open) && <SidebarTrigger className="-ml-1.5" aria-label={t('nav.showSidebar')} title={t('nav.showSidebar')} />}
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
