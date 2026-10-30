/**
 * [INPUT]: 依赖当前账号的品牌状态、宿主版本、图标、侧栏折叠控件，以及调用方给的行尾按钮。
 * [OUTPUT]: 提供侧栏产品名与当前版本，图标与两行文字等高，产品名 16px、版本 11px，行尾是调用方的按钮（搜索）加折叠按钮。
 * [POS]: 工作台品牌展示入口；长名称截断，完整内容保留在提示中。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ReactNode } from 'react'
import { SidebarHeader, SidebarTrigger } from '@monkeyai/ui/components/sidebar'
import { useBranding } from '@/entities/branding/useBranding'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { host } from '@/services/host'

export function SidebarBrand({ children }: { children?: ReactNode }) {
  const branding = useBranding()
  const [version, setVersion] = useState('')
  useEffect(() => {
    let active = true
    void host.getAppInfo().then(info => { if (active) setVersion(info.version) }).catch(() => {})
    return () => { active = false }
  }, [])
  return (
    <SidebarHeader className="sidebar-brand h-12 flex-row items-center gap-2 px-3">
      <BrandLogo alt="" className="size-9 shrink-0 rounded-[7px]" draggable={false} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-base font-semibold leading-5" title={branding.productName}>{branding.productName}</span>
        <span className="truncate text-[11px] font-normal leading-4 text-muted-foreground" title={version || undefined}>{version ? `v${version}` : '—'}</span>
      </span>
      <div className="sidebar-brand-actions flex shrink-0 items-center gap-0.5">
        {children}
        <SidebarTrigger className="shrink-0" />
      </div>
    </SidebarHeader>
  )
}
