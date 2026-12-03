"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { NavLink } from "react-router-dom"

import { BrandLogo } from "@/components/brand-logo"
import paidLicenseLogo from "@/assets/paid-license-logo.webp"
import { NavMain } from "@/components/nav-main"
import { NavUser } from "@/components/nav-user"
import { VersionUpgradeButton } from "@/components/version-upgrade-button"
import { SidebarCommunityButton } from "@/components/sidebar-community-button"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ChartRingIcon,
  Clock01Icon,
  RoboticIcon,
  Settings05Icon,
  Wallet01Icon,
} from "@hugeicons/core-free-icons"
import { CONSOLE_ROUTES, DEFAULT_CONSOLE_PATH } from "@/lib/routes"
import { useAuth } from "@/hooks/use-auth"
import { useLicenseStatus } from "@/hooks/use-license-status"

export function AppSidebar({
  onLogout,
  productName,
  ...props
}: React.ComponentProps<typeof Sidebar> & {
  onLogout: () => void
  productName: string
}) {
  const { i18n, t } = useTranslation()
  const { user } = useAuth()
  const license = useLicenseStatus()
  const navMain = [
    {
      title: t("sections.statistics"),
      url: CONSOLE_ROUTES.realtimeStatus,
      icon: <HugeiconsIcon icon={ChartRingIcon} strokeWidth={2} />,
      items: [
        {
          title: t("pages.overview.title"),
          url: CONSOLE_ROUTES.overview,
        },
        {
          title: t("pages.realtimeStatus.title"),
          url: CONSOLE_ROUTES.realtimeStatus,
        },
        ...(
          [
            ["memberAnalysis", CONSOLE_ROUTES.memberAnalysis],
            ["taskAnalysis", CONSOLE_ROUTES.taskAnalysis],
            ["clientAnalysis", CONSOLE_ROUTES.clientAnalysis],
            ["resourceAnalysis", CONSOLE_ROUTES.resourceAnalysis],
          ] as const
        ).map(([name, url]) => ({
          title: t(`pages.sessionReporting.${name}.title`),
          url,
        })),
      ],
    },
    {
      title: t("sections.usageRecords"),
      url: CONSOLE_ROUTES.taskHistory,
      icon: <HugeiconsIcon icon={Clock01Icon} strokeWidth={2} />,
      items: [
        {
          title: t("pages.taskHistory.title"),
          url: CONSOLE_ROUTES.taskHistory,
        },
        {
          title: t("pages.conversationHistory.title"),
          url: CONSOLE_ROUTES.conversationHistory,
        },
      ],
    },
    {
      title: t("sections.aiResources"),
      url: CONSOLE_ROUTES.models,
      disabled: user?.role === "group_admin",
      icon: <HugeiconsIcon icon={RoboticIcon} strokeWidth={2} />,
      items: [
        {
          title: t("pages.models.title"),
          url: CONSOLE_ROUTES.models,
        },
        {
          title: t("pages.knowledgeBases.title"),
          url: CONSOLE_ROUTES.kb,
        },
        {
          title: t("pages.skills.title"),
          url: CONSOLE_ROUTES.skills,
        },
        {
          title: t("pages.experts.title"),
          url: CONSOLE_ROUTES.experts,
        },
        {
          title: t("pages.tools.title"),
          url: CONSOLE_ROUTES.tools,
        },
        {
          title: t("pages.rules.title"),
          url: CONSOLE_ROUTES.rules,
        },
        {
          title: t("pages.resourceImports.title"),
          url: CONSOLE_ROUTES.resourceImports,
        },
        {
          title: t("environmentAdmin.cloudHostsTitle"),
          url: CONSOLE_ROUTES.cloudHosts,
        },
      ],
    },
    {
      title: t("sections.billingManagement"),
      url: CONSOLE_ROUTES.billingSettings,
      icon: <HugeiconsIcon icon={Wallet01Icon} strokeWidth={2} />,
      items: [
        {
          title: t("pages.billingSettings.title"),
          url: CONSOLE_ROUTES.billingSettings,
          disabled: user?.role === "group_admin",
        },
        {
          title: t("pages.billingDetails.title"),
          url: CONSOLE_ROUTES.billingDetails,
        },
      ],
    },
    {
      title: t("sections.systemSettings"),
      url: CONSOLE_ROUTES.membersAndGroups,
      icon: <HugeiconsIcon icon={Settings05Icon} strokeWidth={2} />,
      items: [
        {
          title: t("pages.membersAndGroups.title"),
          url: CONSOLE_ROUTES.membersAndGroups,
        },
        {
          title: t("pages.feedback.title"),
          url: CONSOLE_ROUTES.feedback,
        },
        {
          title: t("pages.operationLogs.title"),
          url: CONSOLE_ROUTES.operationLogs,
        },
        {
          title: t("pages.approvals.title"),
          url: CONSOLE_ROUTES.approvals,
          disabled: user?.role !== "admin",
        },
        {
          title: t("pages.security.title"),
          url: CONSOLE_ROUTES.security,
          disabled: user?.role !== "admin",
        },
        {
          title: t("pages.otherSettings.title"),
          url: CONSOLE_ROUTES.otherSettings,
          disabled: user?.role === "group_admin",
        },
      ],
    },
  ]

  return (
    <Sidebar
      variant="inset"
      side={i18n.dir() === "rtl" ? "right" : "left"}
      dir={i18n.dir()}
      {...props}
    >
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              render={<NavLink to={DEFAULT_CONSOLE_PATH} />}
            >
              <div className="size-8 shrink-0 overflow-hidden rounded-lg">
                <BrandLogo
                  alt=""
                  className="size-full object-contain"
                  fallback={
                    license?.state === "valid" ? (
                      <img
                        src={paidLicenseLogo}
                        alt=""
                        className="size-full object-contain"
                      />
                    ) : (
                      <>
                        <img
                          src="/logo-light.png"
                          alt=""
                          className="size-full object-contain dark:hidden"
                        />
                        <img
                          src="/logo-dark.png"
                          alt=""
                          className="hidden size-full object-contain dark:block"
                        />
                      </>
                    )
                  }
                />
              </div>
              <div className="grid flex-1 text-start text-sm leading-tight">
                <span className="truncate font-medium">{productName}</span>
                <span className="truncate text-xs">
                  {t("app.adminConsole")}
                </span>
              </div>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={navMain} />
      </SidebarContent>
      <SidebarFooter>
        <VersionUpgradeButton className="w-full" variant="outline" showIcon />
        <SidebarCommunityButton />
        <NavUser
          key={user?.id ?? "anonymous"}
          user={{
            name: user?.name ?? "MonkeyAI Admin",
            email: user?.email ?? "",
            avatar_url: user?.avatar_url,
          }}
          onLogout={onLogout}
        />
      </SidebarFooter>
    </Sidebar>
  )
}
