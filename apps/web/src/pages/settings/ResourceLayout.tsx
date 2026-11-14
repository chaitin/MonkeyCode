/**
 * [INPUT]: 依赖 React 局部状态、共享按钮与 Tooltip。
 * [OUTPUT]: 导出 ResourceLayout 与 ResourceLayoutToggle；默认双列卡片，可切换紧凑列表。
 * [POS]: 设置资源目录的展示状态；切换布局不重建条目、不改变查询与默认启用顺序。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createContext, useContext, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { GridViewIcon, Menu01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@monkeyai/ui/components/tooltip'

type Layout = 'grid' | 'list'
const LayoutContext = createContext<{ layout: Layout; setLayout(value: Layout): void } | null>(null)

export function ResourceLayout({ className, children }: { className: string; children: ReactNode }) {
  const [layout, setLayout] = useState<Layout>('grid')
  return <LayoutContext.Provider value={{ layout, setLayout }}><div className={className} data-resource-layout={layout}>{children}</div></LayoutContext.Provider>
}

export function ResourceLayoutToggle() {
  const { t } = useTranslation()
  const state = useContext(LayoutContext)
  if (!state) throw new Error('ResourceLayoutToggle requires ResourceLayout')
  return <div className="resource-layout-toggle" role="group" aria-label={t('settings.resources.layout')}>
    {(['list', 'grid'] as const).map(layout => <Tooltip key={layout}>
      <TooltipTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label={t('settings.resources.' + layout)} aria-pressed={state.layout === layout} onClick={() => state.setLayout(layout)} />}>
        <HugeiconsIcon icon={layout === 'grid' ? GridViewIcon : Menu01Icon} size={16} />
      </TooltipTrigger>
      <TooltipContent>{t('settings.resources.' + layout)}</TooltipContent>
    </Tooltip>)}
  </div>
}
