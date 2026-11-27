import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Navigate } from "react-router-dom"

import { NetworkSettingsCard } from "@/components/network-settings-card"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useAuth } from "@/hooks/use-auth"
import { DEFAULT_CONSOLE_PATH } from "@/lib/routes"

type MemberPolicy = "allow" | "approval" | "deny"
type MemberResource =
  "models" | "knowledgeBases" | "skills" | "experts" | "mcp" | "rules"

// 仅用于界面预览；选项状态不持久化，也不影响实际权限。
function MemberPolicyOption({
  resource,
  action,
}: {
  resource: MemberResource
  action: "addition" | "sharing"
}) {
  const { t } = useTranslation()
  const [policy, setPolicy] = useState<MemberPolicy>("allow")
  const [pendingPolicy, setPendingPolicy] = useState<MemberPolicy | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const label = t(
    `pages.security.${action === "addition" ? "userCreation" : "userSharing"}.${resource}`
  )
  const policyLabels =
    action === "addition"
      ? "pages.security.additionPolicy"
      : "pages.security.sharingPolicy"
  const items = (["allow", "approval", "deny"] as const).map((value) => ({
    value,
    label: t(`${policyLabels}.${value}`),
  }))

  return (
    <AlertDialog
      open={pendingPolicy !== null}
      onOpenChange={(open) => {
        if (!open) setPendingPolicy(null)
      }}
    >
      <Item variant="outline">
        <ItemContent className="min-w-0 basis-40">
          <ItemTitle className="line-clamp-none break-words">{label}</ItemTitle>
        </ItemContent>
        <ItemActions className="ms-auto max-w-full">
          <Select<MemberPolicy>
            items={items}
            value={policy}
            onValueChange={(value) => {
              if (value !== null && value !== policy) setPendingPolicy(value)
            }}
          >
            <SelectTrigger
              ref={triggerRef}
              className="min-w-28"
              aria-label={label}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              align="end"
              alignItemWithTrigger={false}
              className="w-max min-w-[var(--anchor-width)]"
            >
              <SelectGroup>
                {items.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </ItemActions>
      </Item>
      <AlertDialogContent finalFocus={triggerRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t(`${policyLabels}.confirmTitle`)}
          </AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogDescription>
          {t(`${policyLabels}.confirmDescription`, {
            setting: label,
            from: t(`${policyLabels}.${policy}`),
            to: t(`${policyLabels}.${pendingPolicy ?? policy}`),
          })}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>{t(`${policyLabels}.cancel`)}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (pendingPolicy === null) return
              setPolicy(pendingPolicy)
              setPendingPolicy(null)
            }}
          >
            {t(`${policyLabels}.confirm`)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function SecurityPage() {
  const { t } = useTranslation()
  const { user } = useAuth()
  if (user?.role !== "admin")
    return <Navigate to={DEFAULT_CONSOLE_PATH} replace />

  return (
    <section className="flex flex-1 flex-col gap-4 p-4 pt-0">
      <NetworkSettingsCard settingKey="model_network">
        <MemberPolicyOption resource="models" action="addition" />
        <MemberPolicyOption resource="models" action="sharing" />
      </NetworkSettingsCard>
      {(["knowledgeBases", "skills", "experts", "mcp", "rules"] as const).map(
        (resource) =>
          resource === "mcp" ? (
            <NetworkSettingsCard key={resource} settingKey="mcp">
              <MemberPolicyOption resource="mcp" action="addition" />
              <MemberPolicyOption resource="mcp" action="sharing" />
            </NetworkSettingsCard>
          ) : (
            <Card key={resource}>
              <CardHeader>
                <CardTitle>{t(`pages.${resource}.title`)}</CardTitle>
              </CardHeader>
              <CardContent>
                <MemberPolicyOption resource={resource} action="addition" />
                <MemberPolicyOption resource={resource} action="sharing" />
              </CardContent>
            </Card>
          )
      )}
    </section>
  )
}
