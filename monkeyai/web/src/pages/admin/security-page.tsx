import { createContext, useContext, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Navigate } from "react-router-dom"

import { NetworkSettingsCard } from "@/components/network-settings-card"
import { TableLoading } from "@/components/table-loading"
import { useAppToast } from "@/components/animated-toast-provider"
import { LocalizedMessage } from "@/components/localized-message"
import { uiError } from "@/lib/ui-message"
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
import { api } from "@/lib/api"
import { Button } from "@/components/ui/button"

type MemberPolicy = "allow" | "approval" | "deny"
type MemberResource =
  "models" | "knowledgeBases" | "skills" | "experts" | "mcp" | "rules"

const resourceKeys = {
  models: "model",
  knowledgeBases: "kb",
  skills: "skill",
  experts: "expert",
  mcp: "connector",
  rules: "rule",
} as const
type Policies = Record<
  (typeof resourceKeys)[MemberResource],
  Record<"write" | "share", MemberPolicy>
>
const endpoint = "/api/admin/v1/settings/member_resource_policy"
const PolicyContext = createContext<{
  value: Policies
  busy: boolean
  save: (
    kind: keyof Policies,
    operation: "write" | "share",
    mode: MemberPolicy
  ) => Promise<void>
} | null>(null)
function MemberPolicyOption({
  resource,
  action,
}: {
  resource: MemberResource
  action: "addition" | "sharing"
}) {
  const { t } = useTranslation()
  const settings = useContext(PolicyContext)!
  const kind = resourceKeys[resource]
  const operation = action === "addition" ? "write" : "share"
  const policy = settings.value[kind][operation]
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
            disabled={settings.busy}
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
              void settings.save(kind, operation, pendingPolicy)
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
  const { user } = useAuth()
  if (user?.role !== "admin")
    return <Navigate to={DEFAULT_CONSOLE_PATH} replace />

  return <SecuritySettings />
}

function SecuritySettings() {
  const { t } = useTranslation()
  const { showToast } = useAppToast()
  const [value, setValue] = useState<Policies | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const c = new AbortController()
    api<{ value: Policies }>(endpoint, { signal: c.signal })
      .then((r) => {
        if (!c.signal.aborted) {
          setValue(r.value)
          setLoadFailed(false)
        }
      })
      .catch((e) => {
        if (c.signal.aborted) return
        setLoadFailed(true)
        showToast({
          status: "error",
          title: (
            <LocalizedMessage message={uiError(e, "webUi.requestFailed")} />
          ),
        })
      })
    return () => c.abort()
  }, [refresh, showToast])
  async function save(
    kind: keyof Policies,
    operation: "write" | "share",
    mode: MemberPolicy
  ) {
    setBusy(true)
    try {
      const r = await api<{ value: Policies }>(endpoint, {
        method: "PATCH",
        body: JSON.stringify({ resource_type: kind, operation, mode }),
      })
      setValue(r.value)
    } catch (e) {
      setValue(null)
      setLoadFailed(true)
      showToast({
        status: "error",
        title: <LocalizedMessage message={uiError(e, "webUi.requestFailed")} />,
      })
    } finally {
      setBusy(false)
    }
  }
  function retry() {
    setLoadFailed(false)
    setRefresh((n) => n + 1)
  }
  function policyOptions(resource: MemberResource) {
    if (!value)
      return (
        <div className="flex min-h-40 items-center justify-center">
          {loadFailed ? (
            <Button variant="outline" onClick={retry}>
              {t("statistics.retry")}
            </Button>
          ) : (
            <TableLoading />
          )}
        </div>
      )
    return (
      <>
        <MemberPolicyOption resource={resource} action="addition" />
        <MemberPolicyOption resource={resource} action="sharing" />
      </>
    )
  }
  return (
    <PolicyContext.Provider value={value ? { value, busy, save } : null}>
      <section className="flex flex-1 flex-col gap-4 p-4 pt-0">
        <NetworkSettingsCard settingKey="model_network">
          {policyOptions("models")}
        </NetworkSettingsCard>
        {(["knowledgeBases", "skills", "experts", "mcp", "rules"] as const).map(
          (resource) =>
            resource === "mcp" ? (
              <NetworkSettingsCard key={resource} settingKey="mcp">
                {policyOptions("mcp")}
              </NetworkSettingsCard>
            ) : (
              <Card key={resource}>
                <CardHeader>
                  <CardTitle>{t(`pages.${resource}.title`)}</CardTitle>
                </CardHeader>
                <CardContent>{policyOptions(resource)}</CardContent>
              </Card>
            )
        )}
      </section>
    </PolicyContext.Provider>
  )
}
