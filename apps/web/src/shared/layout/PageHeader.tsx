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
  /** 标题后面的内容（状态、徽章） */
  children?: ReactNode
  /** 右侧内容（操作） */
  right?: ReactNode
  className?: string
}

// 每个页面的头部行。侧栏收起时左端出现侧栏开关，右栏收起时右端出现右栏开关，
// 占的是头部自己的位置，不会压到内容上。
export function PageHeader({ title, children, right, className }: PageHeaderProps) {
  const { t } = useTranslation()
  const sidebarOpen = usePrefs((s) => s.sidebarOpen)
  const context = useContextPanel()

  return (
    <div className={cn('flex h-12 shrink-0 items-center gap-2 border-b px-4', className)}>
      {!sidebarOpen && <SidebarTrigger className="-ml-1.5" />}
      {title && <span className="truncate text-sm font-medium">{title}</span>}
      {children}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {right}
        {context.available && !context.visible && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="-mr-1.5"
                  aria-label={t('nav.toggleContext')}
                  onClick={context.show}
                />
              }
            >
              <HugeiconsIcon icon={SidebarRightIcon} size={16} />
            </TooltipTrigger>
            <TooltipContent className="flex items-center gap-2">
            {t('nav.toggleContext')}
            <Shortcut combo="mod+shift+b" />
          </TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  )
}
