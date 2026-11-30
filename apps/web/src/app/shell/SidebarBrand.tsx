/**
 * [INPUT]: 依赖当前账号的品牌状态、图标、侧栏折叠控件，以及调用方给的行尾按钮。
 * [OUTPUT]: 提供顶部对齐的品牌 Logo、产品名与团队名；团队名为空时只显示产品名，行尾是调用方给的按钮（搜索）加折叠按钮。
 * [POS]: 工作台品牌展示入口；临时预览使用完整品牌行，窄栏 Logo 可用鼠标或键盘固定展开。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { SidebarHeader, SidebarTrigger, useSidebar } from '@monkeyai/ui/components/sidebar'
import { useBranding } from '@/entities/branding/useBranding'
import { BrandLogo } from '@/entities/branding/BrandLogo'
import { IconButtonTip } from '@/shared/ui/IconButtonTip'

export function SidebarBrand({ compact, children }: { compact: boolean; children?: ReactNode }) {
  const branding = useBranding()
  const { t } = useTranslation()
  const { toggleSidebar, open, isMobile, openMobile } = useSidebar()
  const expanded = isMobile ? openMobile : open
  return (
    <SidebarHeader className="sidebar-brand h-12 flex-row items-center gap-2 px-3">
      {compact ? (
        <IconButtonTip label={t('nav.showSidebar')}>
          <button type="button" className="sidebar-compact-expand" aria-label={t('nav.showSidebar')} aria-expanded={false} onClick={toggleSidebar}>
            <BrandLogo alt="" draggable={false} />
          </button>
        </IconButtonTip>
      ) : <BrandLogo alt="" className="size-8 shrink-0 self-start" draggable={false} />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-base font-semibold leading-5" title={branding.productName}>{branding.productName}</span>
        {branding.workspaceName && <span className="truncate text-[11px] font-normal leading-4 text-muted-foreground" title={branding.workspaceName}>{branding.workspaceName}</span>}
      </span>
      <div className="sidebar-brand-actions flex shrink-0 items-center gap-0.5">
        {children}
        <SidebarTrigger className="shrink-0" aria-expanded={expanded} aria-label={t(expanded ? 'nav.hideSidebar' : 'nav.showSidebar')} />
      </div>
    </SidebarHeader>
  )
}
