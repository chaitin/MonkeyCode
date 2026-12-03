import { useState } from "react"
import { ArrowRight01Icon, DotIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { NavLink, useLocation } from "react-router-dom"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar"
import { CONSOLE_ROUTES, getConsolePage } from "@/lib/routes"
import { cn } from "@/lib/utils"

const mainItemClassName =
  "h-11 text-sm text-foreground hover:bg-sidebar-foreground/[0.03] hover:text-foreground data-open:hover:bg-sidebar-foreground/[0.03] data-active:bg-sidebar-accent data-active:font-normal data-active:text-foreground data-active:hover:bg-sidebar-accent data-active:hover:text-foreground"

export function NavMain({
  items,
}: {
  items: {
    title: string
    url: string
    icon: React.ReactNode
    disabled?: boolean
    items?: {
      title: string
      url: string
      disabled?: boolean
    }[]
  }[]
}) {
  const location = useLocation()
  const [expanded, setExpanded] = useState<{
    pathname: string
    section: string | null
  }>(() => ({
    pathname: location.pathname,
    section:
      getConsolePage(location.pathname)?.sectionPath ??
      items.find((item) => item.items?.length)?.url ??
      null,
  }))
  const openSection =
    expanded.pathname === location.pathname
      ? expanded.section
      : (getConsolePage(location.pathname)?.sectionPath ?? null)
  const isActiveSubItem = (url: string) =>
    location.pathname === url ||
    (url === CONSOLE_ROUTES.taskHistory &&
      location.pathname.startsWith(
        CONSOLE_ROUTES.sessionDetail.replace(":sessionId", "")
      ))

  return (
    <SidebarGroup>
      <SidebarMenu>
        {items.map((item) => item.disabled ? (
          <SidebarMenuItem key={item.title}>
            <SidebarMenuButton className={mainItemClassName} disabled>
              {item.icon}
              <span>{item.title}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ) : (
          <Collapsible
            key={item.title}
            open={openSection === item.url}
            onOpenChange={(open) => {
              setExpanded({
                pathname: location.pathname,
                section: open
                  ? item.url
                  : openSection === item.url
                    ? null
                    : openSection,
              })
            }}
            render={<SidebarMenuItem />}
          >
            {item.items?.length ? (
              <>
                <CollapsibleTrigger
                  render={
                    <SidebarMenuButton
                      className={mainItemClassName}
                      isActive={
                        location.pathname === item.url ||
                        item.items.some((subItem) =>
                          isActiveSubItem(subItem.url)
                        )
                      }
                    />
                  }
                >
                  {item.icon}
                  <span>{item.title}</span>
                  <HugeiconsIcon
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none ms-auto size-4 transition-transform motion-reduce:transition-none",
                      openSection === item.url
                        ? "rotate-90"
                        : "[[dir=rtl]_&]:rotate-180"
                    )}
                    icon={ArrowRight01Icon}
                    strokeWidth={2}
                  />
                </CollapsibleTrigger>
                <CollapsibleContent className="h-[var(--collapsible-panel-height)] overflow-hidden transition-[height,opacity] duration-200 ease-out data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 motion-reduce:transition-none">
                  <SidebarMenuSub className="mx-0 translate-x-0 border-s-0 px-0 pb-0 pt-1 [[dir=rtl]_&]:translate-x-0">
                    {item.items.map((subItem) => (
                      <SidebarMenuSubItem key={subItem.title}>
                        <SidebarMenuSubButton
                          className="min-h-10 translate-x-0 py-1 text-sidebar-foreground/65 hover:bg-sidebar-foreground/[0.03] hover:text-sidebar-foreground/85 data-active:bg-sidebar-accent data-active:font-medium data-active:text-foreground data-active:hover:bg-sidebar-accent data-active:hover:text-foreground [&>svg]:text-sidebar-foreground/40 data-active:[&>svg]:text-foreground [[dir=rtl]_&]:translate-x-0"
                          isActive={isActiveSubItem(subItem.url)}
                          size="md"
                          render={
                            subItem.disabled ? (
                              <button type="button" disabled />
                            ) : (
                              <NavLink to={subItem.url} />
                            )
                          }
                        >
                          <HugeiconsIcon
                            aria-hidden="true"
                            icon={DotIcon}
                            strokeWidth={2}
                          />
                          <span>{subItem.title}</span>
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    ))}
                  </SidebarMenuSub>
                </CollapsibleContent>
              </>
            ) : (
              <SidebarMenuButton
                className={mainItemClassName}
                isActive={location.pathname === item.url}
                render={<NavLink to={item.url} />}
              >
                {item.icon}
                <span>{item.title}</span>
              </SidebarMenuButton>
            )}
          </Collapsible>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  )
}
