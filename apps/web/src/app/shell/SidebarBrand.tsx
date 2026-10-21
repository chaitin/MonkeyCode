/**
 * [INPUT]: 依赖当前账号的品牌状态、图标、侧栏折叠控件，以及调用方给的行尾按钮和搜索框。
 * [OUTPUT]: 提供侧栏产品名与团队名，行尾是调用方的按钮加折叠按钮；给了搜索框时整行让给它。
 * [POS]: 工作台品牌展示入口；长名称截断，完整内容保留在提示中。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { SidebarHeader, SidebarTrigger } from '@monkeyai/ui/components/sidebar'
import { useBranding } from '@/entities/branding/useBranding'
import { BrandLogo } from '@/shared/ui/BrandLogo'

export function SidebarBrand({ search, children }: { search?: ReactNode; children?: ReactNode }) {
  const branding = useBranding()
  return (
    <SidebarHeader className="sidebar-brand h-12 flex-row items-center gap-2 px-3" data-searching={search ? '' : undefined}>
      <BrandLogo alt="" className="size-5 shrink-0 rounded-[5px]" draggable={false} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-semibold" title={branding.productName}>{branding.productName}</span>
        {branding.workspaceName && <span className="truncate text-[11px] font-normal text-muted-foreground" title={branding.workspaceName}>{branding.workspaceName}</span>}
      </span>
      <div className="sidebar-brand-actions flex shrink-0 items-center gap-0.5">
        {children}
        <SidebarTrigger className="shrink-0" />
      </div>
      {search}
    </SidebarHeader>
  )
}
