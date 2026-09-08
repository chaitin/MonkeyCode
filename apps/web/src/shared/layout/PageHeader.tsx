import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { SidebarRightIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { SidebarTrigger } from '@monkeyai/ui/components/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { cn } from '@monkeyai/ui/lib/utils'
import { Shortcut } from '@/shared/hotkeys/Shortcut'
import { usePrefs } from '@/shared/prefs/store'
import { useContextPanel } from './useContextPanel'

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
}

// 每个页面的头部行。侧栏收起时左端出现侧栏开关，右栏收起时右端出现右栏开关，
// 占的是头部自己的位置，不会压到内容上。
export function PageHeader({ title, breadcrumb, subtitle, children, right, className }: PageHeaderProps) {
  const { t } = useTranslation()
  const sidebarOpen = usePrefs((s) => s.sidebarOpen)
  const context = useContextPanel()

  return (
    <header data-slot="page-header" className={cn('flex h-12 min-w-0 shrink-0 items-center gap-3 border-b border-border/50 px-4', subtitle && 'h-14', className)}>
      {!sidebarOpen && <SidebarTrigger className="-ml-1.5" />}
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
        {subtitle && <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{subtitle}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {right}
        {context.available && !context.visible && (
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon-sm" className="-mr-1.5 text-muted-foreground hover:text-foreground" aria-label={t('nav.toggleContext')} onClick={context.show} />}>
              <HugeiconsIcon icon={SidebarRightIcon} size={16} />
            </TooltipTrigger>
            <TooltipContent className="flex items-center gap-2">
              {t('nav.toggleContext')}
              <Shortcut combo="mod+shift+b" />
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </header>
  )
}
