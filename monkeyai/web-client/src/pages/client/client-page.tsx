import { useEffect, useRef, useState } from "react"
import { useMatch, useNavigate } from "react-router-dom"
import { DeviceConnectionPage } from "./device-connection-page"
import { WorkspaceSettings } from "./workspace-settings"
import { WorkspaceIdentity } from "./workspace-identity"
import { WorkspacePreferenceMenus } from "./workspace-preference-menus"
import { useCloudPower } from "./use-cloud-power"
import { CloudApplication } from "./cloud-application"
import {
  environments,
  isDeviceTransitioning,
  workspaceDeviceList,
  CloudError,
  type Environment,
} from "@/lib/workspace-cloud"
import { CloudIcon, LaptopIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { BrandLogo } from "@/components/brand-logo"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Card, CardContent } from "@/components/ui/card"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { useAuth } from "@/hooks/use-auth"
import { useBranding } from "@/hooks/use-branding"
import {
  beginDeviceAuthorization,
  CALLBACK_PATH,
  clearDeviceGrant,
  completeDeviceAuthorization,
  restoreDeviceGrant,
  saveDeviceGrant,
  type DeviceGrant,
  type DeviceTarget,
  validMachineId,
} from "@/lib/workspace-oauth"
import {
  DirectoryError,
  deviceStatus,
  isDeviceOnline,
  listWorkspaceDevices,
  type WorkspaceDevice,
} from "@/lib/workspace-devices"

const platforms: Record<string, string> = {
  darwin: "macOS",
  macos: "macOS",
  windows: "Windows",
  win32: "Windows",
  linux: "Linux",
}

export function ClientPage() {
  const { user } = useAuth()
  const device = useMatch("/client/devices/:machineId")
  if (user && device?.params.machineId)
    return (
      <DeviceConnectionPage
        key={user.id + device.params.machineId}
        user={user.id}
        machine={device.params.machineId}
      />
    )
  return user ? <Workspace key={user.id} user={user.id} /> : null
}

function Workspace({ user }: { user: string }) {
  const navigate = useNavigate()
  const { branding } = useBranding()
  const [grant, setGrant] = useState<DeviceGrant | null>(() =>
    location.pathname === CALLBACK_PATH ? null : restoreDeviceGrant(user)
  )
  const [busy, setBusy] = useState(() => location.pathname === CALLBACK_PATH)
  const [error, setError] = useState(() =>
    !grant &&
    location.pathname !== CALLBACK_PATH &&
    new URLSearchParams(location.search).get("authorization") === "cancelled"
      ? "未完成设备授权，可重新授权。"
      : ""
  )
  const [rows, setRows] = useState<WorkspaceDevice[] | null>(null)
  const [manualRefresh, setManualRefresh] = useState(false)
  const [revision, setRevision] = useState(0)
  const [clouds, setClouds] = useState<Environment[] | null>(null)
  const [cloudIssue, setCloudIssue] = useState<
    "unsupported" | "auth" | "error" | null
  >(null)
  const [form, setForm] = useState(false)
  const seenKey = "monkeyai.web.cloud-failures:" + user
  const [dismissed, setDismissed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(sessionStorage.getItem(seenKey) || "[]"))
    } catch {
      return new Set()
    }
  })
  const failedCreates = useRef(new Set<string>())
  const activePoll = useRef<AbortController | null>(null)
  const list = workspaceDeviceList(rows ?? [], clouds ?? [])
  const canApply =
    rows !== null &&
    clouds !== null &&
    !error &&
    !cloudIssue
  const failures =
    clouds?.filter((c) => c.creationFailed && !dismissed.has(c.id)) ?? []
  const power = useCloudPower({
    user, clouds, enabled: canApply && !busy && !!grant && grant.canManageEnvironments !== false,
    beforeSend: () => activePoll.current?.abort(),
    onUpdated: updated => setClouds(previous => previous?.map(env => env.id === updated.id && env.generation <= updated.generation ? updated : env) ?? null),
    refresh: () => setRevision(n => n + 1),
  })
  function dismissFailures() {
    const next = new Set([...dismissed, ...failures.map((c) => c.id)])
    setDismissed(next)
    try {
      sessionStorage.setItem(seenKey, JSON.stringify([...next]))
    } catch {
      /* 同一页面仍只提示一次。 */
    }
  }
  const resumeForm = useRef(false)
  const exchange = useRef<ReturnType<
    typeof completeDeviceAuthorization
  > | null>(null)
  const initialAuthorization = useRef<Promise<string> | null>(null)

  useEffect(() => {
    if (!exchange.current && location.pathname === CALLBACK_PATH) {
      const query = new URLSearchParams(location.search)
      history.replaceState(history.state, "", "/client")
      exchange.current = completeDeviceAuthorization(user, query)
    }
    if (!exchange.current) return
    let active = true
    exchange.current
      .then((value) => {
        if (active) {
          saveDeviceGrant(user, value)
          resumeForm.current = !!value.cloud
          setGrant(value)
          if (value.target)
            navigate(
              "/client/devices/" +
                value.target.machineId +
                (value.target.sessionId
                  ? "?" +
                    new URLSearchParams({ session: value.target.sessionId })
                  : ""),
              {
                replace: true,
                state: {
                  name: value.target.name,
                  projectId: value.target.projectId,
                },
              }
            )
        }
      })
      .catch((reason: unknown) => {
        if (active) {
          setGrant(restoreDeviceGrant(user))
          setError(
            reason instanceof Error
              ? reason.message
              : "未能完成当前账号的授权，请重新授权。"
          )
        }
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [user, navigate])

  useEffect(() => {
    if (grant || busy || error || exchange.current) return
    let active = true
    // React 重跑 effect 时复用同一请求，避免覆盖待回调的 PKCE 状态。
    initialAuthorization.current ??= beginDeviceAuthorization(user)
    initialAuthorization.current
      .then((url) => {
        if (active) location.replace(url)
      })
      .catch((reason: unknown) => {
        if (active)
          setError(
            reason instanceof Error ? reason.message : "暂时无法发起授权。"
          )
      })
    return () => {
      active = false
    }
  }, [user, grant, busy, error])

  useEffect(() => {
    if (!grant) return
    const controller = new AbortController()
    activePoll.current = controller
    let timer: ReturnType<typeof setTimeout>
    async function poll(current: DeviceGrant) {
      if (controller.signal.aborted) return
      setBusy(true)
      let delay = 30_000
      try {
        if (Date.now() >= current.expiresAt)
          throw new DirectoryError(401, "授权已到期，请重新授权。")
        const devices = await listWorkspaceDevices(
          current.token,
          controller.signal
        )
        if (controller.signal.aborted) return
        try {
          const result = await environments(
            current.token,
            controller.signal,
            failedCreates.current
          )
          if (controller.signal.aborted) return
          setClouds(result)
          setCloudIssue(null)
          const directory = workspaceDeviceList(devices, result)
          if (directory.rows.some(d => d.cloud && isDeviceTransitioning(d.status))) delay = 3000
          if (resumeForm.current) {
            resumeForm.current = false
            setForm(true)
          }
        } catch (e) {
          if (controller.signal.aborted) return
          setCloudIssue(
            e instanceof CloudError && e.status === 404
              ? "unsupported"
              : e instanceof CloudError && e.authorization
                ? "auth"
                : "error"
          )
        }
        setRows(devices)
        setError("")
      } catch (e) {
        if (controller.signal.aborted) return
        setError(e instanceof Error ? e.message : "无法获取设备列表。")
        if (
          e instanceof DirectoryError &&
          (e.status === 401 || e.status === 403)
        ) {
          setRows(null)
          clearDeviceGrant()
          setGrant(null)
          return
        }
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false)
          setManualRefresh(false)
        }
      }
      if (!controller.signal.aborted)
        timer = setTimeout(() => void poll(current), delay)
    }
    void poll(grant)
    return () => {
      controller.abort()
      clearTimeout(timer)
      activePoll.current = null
    }
  }, [grant, revision])

  async function authorize(target?: DeviceTarget, cloud = false) {
    setBusy(true)
    setError("")
    try {
      location.assign(await beginDeviceAuthorization(user, target, cloud))
    } catch (e) {
      setBusy(false)
      setError(e instanceof Error ? e.message : "暂时无法发起授权。")
    }
  }
  if (!grant && !error)
    return (
      <main
        role="status"
        className="workspace-device-shell fixed inset-0 grid place-items-center bg-muted text-sm text-muted-foreground"
      >
        正在处理设备授权…
      </main>
    )
  return (
    <main className="workspace-device-shell fixed inset-0 grid grid-cols-[minmax(0,32rem)] grid-rows-[minmax(max-content,1fr)_minmax(0,auto)_minmax(0,1fr)] justify-center overflow-hidden bg-muted p-4">
      <WorkspacePreferenceMenus />
      <Card className="min-h-0 min-w-0 py-6 sm:py-8">
        <CardContent className="min-h-0 min-w-0 gap-6 overflow-y-auto overscroll-contain px-6 sm:px-8 [scrollbar-width:thin] [scrollbar-color:color-mix(in_oklab,var(--foreground)_22%,transparent)_transparent]">
          <header className="flex flex-col items-center gap-2 text-center">
            <BrandLogo
              alt={branding.product_name}
              className="mb-2 size-14 rounded-2xl object-contain shadow-sm"
            />
            <div className="grid min-h-8 w-full grid-cols-[1fr_auto_1fr] items-center gap-x-1">
              <h1 className="col-start-2 text-xl font-semibold tracking-tight">我的设备</h1>
              {grant && (rows !== null || error) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="justify-self-start text-muted-foreground"
                  title="刷新设备列表"
                  aria-label="刷新设备列表"
                  aria-busy={manualRefresh}
                  disabled={busy || manualRefresh}
                  onClick={() => {
                    setManualRefresh(true)
                    setRevision((n) => n + 1)
                  }}
                >
                  <HugeiconsIcon
                    icon={RefreshIcon}
                    aria-hidden="true"
                    className={manualRefresh ? "motion-safe:animate-spin" : undefined}
                  />
                </Button>
              )}
            </div>
          </header>
          {grant && error && (
            <p
              role="alert"
              className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          {!grant ? (
            <Item variant="outline" className="flex-nowrap">
              <ItemMedia variant="icon" aria-hidden="true">
                <HugeiconsIcon icon={LaptopIcon} />
              </ItemMedia>
              <ItemContent className="min-w-0" role="alert">
                <ItemTitle>设备授权未完成</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {error}
                </ItemDescription>
              </ItemContent>
              <Button
                size="sm"
                className="shrink-0"
                disabled={busy}
                onClick={() => void authorize()}
              >
                {busy ? "正在授权…" : "重新授权"}
              </Button>
            </Item>
          ) : (
            <>
              {rows === null && !error && (
                <p role="status" className="p-5 text-sm text-muted-foreground">
                  正在获取设备列表…
                </p>
              )}
              {error && !list.rows.length && <p>未能确认设备列表，请重试。</p>}
              {failures.length > 0 && (
                <Dialog
                  open
                  onOpenChange={(open) => {
                    if (!open) dismissFailures()
                  }}
                >
                  <DialogContent closeLabel="关闭">
                    <DialogHeader>
                      <DialogTitle>云电脑申请失败</DialogTitle>
                      <DialogDescription>
                        {failures.map((c) => "「" + c.name + "」").join("、")}
                        未能创建。
                        {canApply
                          ? "可以重新申请；只有确认配置后才会提交。"
                          : "如需帮助，请联系管理员。"}
                      </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                      <Button variant="outline" onClick={dismissFailures}>
                        关闭
                      </Button>
                      {canApply && (
                        <Button
                          onClick={() => {
                            dismissFailures()
                            setForm(true)
                          }}
                        >
                          重新申请
                        </Button>
                      )}
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              )}
              {form && canApply && failures.length === 0 && (
                <CloudApplication
                  user={user}
                  token={grant.token}
                  close={() => setForm(false)}
                  authorize={() => void authorize(undefined, true)}
                  accepted={(env) => {
                    setClouds((previous) => [...(previous ?? []).filter((c) => c.id !== env.id), env])
                    setForm(false)
                    setRevision((n) => n + 1)
                  }}
                />
              )}
              {(list.rows.length > 0 || (rows !== null && !error)) && (
                <ItemGroup aria-label="我的设备">
                  {list.rows.map((d) => (
                    <Item
                      key={d.key}
                      role="listitem"
                      variant="outline"
                      className="flex-nowrap"
                    >
                      <ItemMedia variant="icon">
                        <HugeiconsIcon icon={LaptopIcon} aria-hidden="true" />
                      </ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle className="max-w-full">
                          <span
                            className="truncate"
                            title={d.display_name || d.machine_id}
                          >
                            {d.display_name || d.machine_id}
                          </span>
                        </ItemTitle>
                        <ItemDescription>
                          {[platforms[d.platform] || d.platform, d.arch]
                            .filter(Boolean)
                            .join(" · ") || "系统未知"}
                          {d.note && " · " + d.note}
                        </ItemDescription>
                      </ItemContent>
                      <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                        <span
                          aria-hidden="true"
                          className={
                            "size-1.5 rounded-full " +
                            (d.status === "online"
                              ? "bg-emerald-600"
                              : d.status === "applying"
                                ? "bg-amber-500"
                                : "bg-muted-foreground/50")
                          }
                        />
                        {deviceStatus(d.status)}
                      </span>
                      {d.startTarget && (
                        <Button size="sm" variant="outline" disabled={!power.canChange}
                          aria-label={"启动 " + d.display_name}
                          onClick={event => { if (d.startTarget) power.ask(d.startTarget, "start", event.currentTarget) }}>
                          启动
                        </Button>
                      )}
                      {isDeviceOnline(d) &&
                        (!d.cloud || (!cloudIssue && !error)) &&
                        validMachineId(d.machine_id) && (
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={
                              "连接 " + (d.display_name || d.machine_id)
                            }
                            onClick={() => {
                              if (
                                grant.canReadSessions &&
                                grant.expiresAt > Date.now()
                              ) {
                                navigate("/client/devices/" + d.machine_id, {
                                  state: { name: d.display_name, platform: d.platform },
                                })
                              } else {
                                void authorize({
                                  machineId: d.machine_id,
                                  name: d.display_name || d.machine_id,
                                })
                              }
                            }}
                          >
                            连接
                          </Button>
                        )}
                    </Item>
                  ))}
                  {rows !== null && !error && (
                    <Item role="listitem" variant="outline" className="flex-nowrap border-dashed">
                      <ItemMedia variant="icon" aria-hidden="true">
                        <HugeiconsIcon icon={CloudIcon} />
                      </ItemMedia>
                      <ItemContent className="min-w-0">
                        <ItemTitle>云电脑</ItemTitle>
                        <ItemDescription className="line-clamp-none">
                          {cloudIssue === "auth" ? "申请云电脑需要重新授权。"
                            : cloudIssue === "unsupported" ? "当前服务器未开通云电脑，请联系管理员。"
                            : cloudIssue === "error" ? "未能确认云电脑状态，请重试。"
                            : clouds === null ? "正在确认云电脑状态…"
                            : "在浏览器中使用一台新的云电脑。"}
                        </ItemDescription>
                      </ItemContent>
                      {cloudIssue === "auth" ? (
                        <Button size="sm" disabled={busy} onClick={() => void authorize(undefined, true)}>重新授权</Button>
                      ) : canApply && (
                        <Button size="sm" onClick={() => setForm(true)}>申请云电脑</Button>
                      )}
                    </Item>
                  )}
                </ItemGroup>
              )}
              {power.dialog}
            </>
          )}
          <footer className="flex min-w-0 items-center justify-between gap-3 border-t pt-3">
            <WorkspaceIdentity />
            <WorkspaceSettings />
          </footer>
        </CardContent>
      </Card>
    </main>
  )
}
