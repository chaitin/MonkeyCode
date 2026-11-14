/**
 * [INPUT]: 依赖调用方的标题、用途说明与操作，以及共享 Tooltip 和按钮。
 * [OUTPUT]: 导出 ResourceHeader，统一资源页标题、按需说明及右侧操作布局。
 * [POS]: 设置资源页的展示组件；不读取目录、不发起刷新或创建操作。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { InformationCircleIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import './resource-layout.css'

export function ResourceHeader({ title, hint, actions }: { title: string; hint?: string; actions?: ReactNode }) {
  const { t } = useTranslation()
  return <header className="resource-header">
    <div className="resource-heading">
      <h2 className="settings-section-title">{title}</h2>
      {hint && <Tooltip>
        <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={t('settings.resources.help', { name: title })} />}>
          <HugeiconsIcon icon={InformationCircleIcon} className="size-4" aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent side="bottom" align="start" sideOffset={8} className="max-w-[min(22rem,calc(100vw-2rem))] leading-relaxed">{hint}</TooltipContent>
      </Tooltip>}
    </div>
    {actions && <div className="resource-header-actions">{actions}</div>}
  </header>
}
