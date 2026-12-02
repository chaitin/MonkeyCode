import { BanIcon, CheckmarkCircle02Icon, CircleQuestionMarkIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { createContext, useContext, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Navigate } from "react-router-dom"

import { NetworkSettingsCard } from "@/components/network-settings-card"
import { AdminTokenCard } from "@/components/admin-token-card"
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
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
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

const policyIcons = {
  allow: { icon: CheckmarkCircle02Icon, color: "!text-green-700 dark:!text-green-400" },
  approval: { icon: CircleQuestionMarkIcon, color: "!text-yellow-700 dark:!text-yellow-400" },
  deny: { icon: BanIcon, color: "!text-red-700 dark:!text-red-400" },
} as const

function MemberPolicyLabel({ policy, label }: { policy: MemberPolicy; label: string }) {
  const { icon, color } = policyIcons[policy]
  return (
    <span className="inline-flex items-center gap-1.5">
      <HugeiconsIcon aria-hidden="true" icon={icon} strokeWidth={2} className={color} />
      {label}
    </span>
  )
}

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
              <SelectValue>
                <MemberPolicyLabel policy={policy} label={t(`${policyLabels}.${policy}`)} />
              </SelectValue>
            </SelectTrigger>
            <SelectContent
              align="end"
              alignItemWithTrigger={false}
              className="w-max min-w-[var(--anchor-width)]"
            >
              <SelectGroup>
                {items.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    <MemberPolicyLabel policy={item.value} label={item.label} />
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

const clientOptions = [
  ["monkeyai-desktop", "landing.downloads.desktopClients"],
  ["monkeyai-mobile", "landing.downloads.mobileClients"],
  ["monkeyai-web", "app.webClient"],
  ["monkeyai-runtime", "pages.security.clientRestrictions.runtime"],
] as const
type LoginClient = (typeof clientOptions)[number][0]
type ClientPolicy = { clients: Record<LoginClient, boolean> }
const clientPolicyEndpoint = "/api/admin/v1/settings/client_access_policy"

function ClientRestrictionsCard() {
  const { t } = useTranslation()
  const labels = "pages.security.clientRestrictions"
  const { showToast } = useAppToast()
  const [policy, setPolicy] = useState<ClientPolicy>()
  const [available, setAvailable] = useState<string[]>([])
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    const c = new AbortController()
    const options = { signal: c.signal }
    Promise.all([
      api<ClientPolicy>(clientPolicyEndpoint, options),
      api<{ clients: { client_id: string }[] }>(
        "/api/auth/v1/clients",
        options
      ),
    ])
      .then(([p, cap]) => {
        if (!c.signal.aborted) {
          setAvailable(cap.clients.map((x) => x.client_id))
          setPolicy(p)
          setFailed(false)
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          setFailed(true)
          showToast({
            status: "error",
            title: (
              <LocalizedMessage message={uiError(e, "webUi.requestFailed")} />
            ),
          })
        }
      })
    return () => c.abort()
  }, [refresh, showToast])
  const selected = clientOptions.filter(
    ([id]) => available.includes(id) && policy?.clients[id]
  ).length
  async function save(id: LoginClient, enabled: boolean) {
    setSaving(true)
    try {
      setPolicy(
        await api<ClientPolicy>(clientPolicyEndpoint, {
          method: "PATCH",
          body: JSON.stringify({ client_id: id, enabled }),
        })
      )
    } catch (e) {
      showToast({
        status: "error",
        title: <LocalizedMessage message={uiError(e, "webUi.requestFailed")} />,
      })
    } finally {
      setSaving(false)
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t(labels + ".title")}</CardTitle>
        <CardDescription>{t(labels + ".description")}</CardDescription>
      </CardHeader>
      <CardContent>
        {!policy &&
          (failed ? (
            <Button
              variant="outline"
              onClick={() => {
                setFailed(false)
                setRefresh((n) => n + 1)
              }}
            >
              {t("statistics.retry")}
            </Button>
          ) : (
            <TableLoading />
          ))}
        {policy &&
          clientOptions.map(([id, label]) => (
            <ClientAccessOption
              key={id}
              id={id}
              label={t(label)}
              checked={policy.clients[id]}
              available={available.includes(id)}
              saving={saving}
              lastAllowed={selected === 1 && policy.clients[id]}
              onConfirm={(checked) => void save(id, checked)}
            />
          ))}
      </CardContent>
    </Card>
  )
}

function ClientAccessOption({
  id,
  label,
  checked,
  available,
  saving,
  lastAllowed,
  onConfirm,
}: {
  id: string
  label: string
  checked: boolean
  available: boolean
  saving: boolean
  lastAllowed: boolean
  onConfirm: (checked: boolean) => void
}) {
  const { t } = useTranslation()
  const [pending, setPending] = useState<boolean | null>(null)
  const switchRef = useRef<HTMLButtonElement>(null)
  return (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null)
      }}
    >
      <Item variant="outline">
        <ItemContent>
          <ItemTitle id={"security-client-" + id}>{label}</ItemTitle>
          {!available && (
            <span className="text-sm text-muted-foreground">
              {t("pages.security.clientRestrictions.unavailable")}
            </span>
          )}
        </ItemContent>
        <ItemActions>
          <Switch
            ref={switchRef}
            aria-labelledby={"security-client-" + id}
            checked={checked}
            disabled={!available || saving}
            onCheckedChange={setPending}
          />
        </ItemActions>
      </Item>
      <AlertDialogContent finalFocus={switchRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("pages.security.clientRestrictions.confirmTitle")}
          </AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogDescription>
          {t(
            pending
              ? "pages.security.clientRestrictions.enable"
              : "pages.security.clientRestrictions.disable",
            { client: label }
          )}
          {lastAllowed && pending === false && (
            <> {t("pages.security.clientRestrictions.lastClient")}</>
          )}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>
            {t("pages.security.additionPolicy.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (pending !== null) onConfirm(pending)
              setPending(null)
            }}
          >
            {t("pages.security.additionPolicy.confirm")}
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
        <ClientRestrictionsCard />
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
        <AdminTokenCard />
      </section>
    </PolicyContext.Provider>
  )
}
