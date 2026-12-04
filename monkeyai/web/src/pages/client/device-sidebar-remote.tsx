import { useEffect, useState, type RefObject } from "react"
import { useNavigate } from "react-router-dom"
import { ComputerIcon, Tick02Icon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { DevicePlatformIcon } from "@/components/device-platform-icon"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  deviceStatus,
  isDeviceOnline,
  DirectoryError,
  listWorkspaceDevices,
  type WorkspaceDevice,
} from "@/lib/workspace-devices"
import { restoreDeviceGrant, validMachineId } from "@/lib/workspace-oauth"

export type DeviceDirectorySnapshot = { token: string; rows: WorkspaceDevice[] }
type DirectoryCache = RefObject<DeviceDirectorySnapshot | null>

export function SidebarRemoteConnection({
  cache,
  user,
  machine,
  name,
  platform,
  compact,
  busy,
}: {
  cache: DirectoryCache
  user: string
  machine: string
  name: string
  platform: string
  compact: boolean
  busy: boolean
}) {
  const [resolved, setResolved] = useState<{ user: string; device: WorkspaceDevice }>()
  useEffect(() => {
    if (platform) return
    const grant = restoreDeviceGrant(user)
    if (!grant?.canReadSessions) return
    const controller = new AbortController()
    void listWorkspaceDevices(grant.token, controller.signal).then((rows) => {
      if (controller.signal.aborted || restoreDeviceGrant(user)?.token !== grant.token) return
      const device = rows.find((row) => row.machine_id === machine)
      if (device) setResolved({ user, device })
    }).catch(() => { /* 目录不可用时保留路由中的设备名称。 */ })
    return () => controller.abort()
  }, [user, machine, platform])
  const device = !platform && resolved?.user === user && resolved.device.machine_id === machine
    ? resolved.device : undefined
  const label = device?.display_name || name
  const devicePlatform = platform || device?.platform
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        className="dw-shortcut"
        aria-label="远程连接"
        title="远程连接"
        disabled={busy}
      >
        <HugeiconsIcon
          icon={ComputerIcon}
          size={compact ? 17 : 16}
          strokeWidth={compact ? 1.65 : 1.6}
          aria-hidden="true"
        />
        {!compact && (
          <>
            <span>远程连接</span>
            <small className="dw-selected-device" title={label}>
              {devicePlatform && <DevicePlatformIcon platform={devicePlatform} size={14} />}
              <span className="truncate">{label}</span>
            </small>
          </>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label="切换设备"
        side="right"
        align="start"
        className="w-64 max-w-[calc(100vw-1rem)]"
      >
        <DeviceChoices
          cache={cache}
          user={user}
          machine={machine}
          busy={busy}
        />
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled>管理设备…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function DeviceChoices({
  cache,
  user,
  machine,
  busy,
}: {
  cache: DirectoryCache
  user: string
  machine: string
  busy: boolean
}) {
  const navigate = useNavigate()
  const [revision, setRevision] = useState(0)
  const [devices, setDevices] = useState<WorkspaceDevice[] | null>(() => {
    const grant = restoreDeviceGrant(user),
      snapshot = cache.current
    return grant?.canReadSessions && snapshot?.token === grant.token
      ? snapshot.rows
      : null
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const grant = restoreDeviceGrant(user)
        if (!grant?.canReadSessions || cache.current?.token !== grant.token) {
          cache.current = null
          setDevices(null)
        }
        if (!grant?.canReadSessions)
          throw new DirectoryError(
            401,
            "请前往我的设备，确认工作台授权后再连接。"
          )
        const rows = await listWorkspaceDevices(grant.token, controller.signal)
        if (controller.signal.aborted) return
        const current = restoreDeviceGrant(user)
        if (!current?.canReadSessions || current.token !== grant.token)
          throw new DirectoryError(401, "工作台授权已变化，请刷新设备列表。")
        cache.current = { token: grant.token, rows }
        setDevices(rows)
      } catch (e) {
        if (controller.signal.aborted) return
        if (
          e instanceof DirectoryError &&
          (e.status === 401 || e.status === 403)
        ) {
          cache.current = null
          setDevices(null)
        }
        setError(e instanceof Error ? e.message : "无法获取设备列表。")
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [user, revision, cache])
  function connect(d: WorkspaceDevice) {
    if (
      busy ||
      loading ||
      !!error ||
      d.machine_id === machine ||
      !isDeviceOnline(d) ||
      !validMachineId(d.machine_id)
    )
      return
    const grant = restoreDeviceGrant(user)
    if (!grant?.canReadSessions || grant.token !== cache.current?.token) {
      cache.current = null
      setDevices(null)
      setError("授权已失效，请前往我的设备重新授权。")
      return
    }
    navigate("/client/devices/" + d.machine_id, {
      state: { name: d.display_name || d.machine_id, platform: d.platform },
    })
  }
  return (
    <>
      <div
        className="max-h-[42vh] overflow-y-auto overscroll-contain"
        aria-label="设备列表区域"
        aria-busy={loading}
      >
        {loading && devices === null && (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            正在获取设备列表…
          </p>
        )}
        {error && (
          <p role="alert" className="p-3 text-sm text-destructive">
            {error}
            {devices !== null && " 当前显示上次获取的结果。"}
          </p>
        )}
        {devices?.length === 0 && (
          <p className="p-3 text-sm text-muted-foreground">
            当前账号还没有已登记的执行设备。
          </p>
        )}
        {devices?.map((d) => {
          const current = d.machine_id === machine
          const label = d.display_name || d.machine_id
          return (
            <DropdownMenuItem
              key={d.machine_id}
              disabled={!isDeviceOnline(d) || (!current && (busy || loading || !!error || !validMachineId(d.machine_id)))}
              onClick={() => connect(d)}
            >
              <DevicePlatformIcon platform={d.platform} size={16} />
              <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
              {current ? (
                <HugeiconsIcon icon={Tick02Icon} aria-label="当前设备" />
              ) : (
                <small className="text-muted-foreground">{deviceStatus(d.status)}</small>
              )}
            </DropdownMenuItem>
          )
        })}
      </div>
      {error && (
        <DropdownMenuItem closeOnClick={false} onClick={() => {
          setLoading(true)
          setError("")
          setRevision((v) => v + 1)
        }}>重试</DropdownMenuItem>
      )}
    </>
  )
}
