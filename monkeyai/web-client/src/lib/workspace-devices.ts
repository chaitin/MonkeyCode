import type { Environment } from "./workspace-cloud"

export type WorkspaceDevice = {
  machine_id: string
  display_name: string
  platform: string
  arch: string
  status: string
  deployment_mode?: string
  execution_supported?: boolean
  remote_access_state?: string
  protocols?: { acp?: number[]; runtime_api?: number[] }
}

export type WorkspaceDirectory = { devices: WorkspaceDevice[]; clouds: Environment[] | null }
const directoryKey = "monkeyai.web.device-directory.v1"

export function lastDeviceDirectory(user: string): WorkspaceDirectory | null {
  try {
    const raw = sessionStorage.getItem(directoryKey)
    if (!raw) return null
    const saved = JSON.parse(raw)
    if (saved?.user !== user || !Array.isArray(saved.devices) ||
      !saved.devices.every((d: WorkspaceDevice | null) => d && typeof d.machine_id === "string" && typeof d.status === "string") ||
      !(saved.clouds === null || (Array.isArray(saved.clouds) && saved.clouds.every((e: Environment | null) => e && typeof e.id === "string" && typeof e.name === "string")))) return null
    return { devices: saved.devices, clouds: saved.clouds }
  } catch { return null }
}

export function rememberDeviceDirectory(snapshot: (WorkspaceDirectory & { user: string }) | null) {
  try {
    if (snapshot) sessionStorage.setItem(directoryKey, JSON.stringify(snapshot))
    else sessionStorage.removeItem(directoryKey)
  } catch { /* 缓存不可用时仍正常读取设备。 */ }
}

const states: Record<string, string> = {
  applying: "申请中",
  online: "在线",
  offline: "离线",
  auth_required: "需要重新登录",
  connecting: "连接中",
  degraded: "运行受限",
  starting: "启动中",
  stopping: "停止中",
  stopped: "已停止",
  deleting: "删除中",
  failed: "操作失败",
  waiting: "等待连接",
  disabled: "未开启远程访问",
  revoked: "远程访问已关闭",
  draining: "正在退出",
  updating: "正在更新",
  incompatible: "需要更新应用",
  unsupported: "不支持远程执行",
  unknown: "状态未知",
}
export const deviceStatus = (status: string) =>
  Object.hasOwn(states, status) ? states[status] : "状态未知"
export const isDeviceOnline = (device: { status: string }) => device.status === "online"

export function endpointStatus(device: WorkspaceDevice) {
  if (device.remote_access_state === "disabled" || device.remote_access_state === "revoked") return device.remote_access_state
  if (device.status !== "online") return device.status
  if (device.execution_supported === false) return "unsupported"
  if (device.remote_access_state !== "enabled" || device.execution_supported !== true) return "unknown"
  const protocols = device.protocols
  return Array.isArray(protocols?.acp) && protocols.acp.includes(1) &&
    Array.isArray(protocols.runtime_api) && protocols.runtime_api.includes(1) ? "online" : "incompatible"
}

export class DirectoryError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function listWorkspaceDevices(token: string, signal: AbortSignal) {
  const devices = new Map<string, WorkspaceDevice>()
  const size = 100
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({
      capability: "execute",
      page: String(page),
      page_size: String(size),
    })
    const response = await fetch("/api/v1/endpoints?" + query, {
      headers: { Authorization: "Bearer " + token },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal,
    })
    if (!response.ok)
      throw new DirectoryError(
        response.status,
        response.status === 401
          ? "授权已失效，请重新授权。"
          : response.status === 403
            ? "当前授权不允许查看设备。"
            : "暂时无法更新设备列表，请稍后重试。"
      )
    const body = await response.json()
    if (
      !Array.isArray(body.items) ||
      !Number.isSafeInteger(body.total) ||
      body.total < 0 ||
      body.page !== page
    )
      throw new Error("设备目录响应无效，请重试。")
    for (const device of body.items) {
      if (
        !device ||
        typeof device.machine_id !== "string" ||
        !device.machine_id ||
        typeof device.status !== "string"
      )
        throw new Error("设备信息格式无效，请重试。")
      devices.set(device.machine_id, device)
    }
    if (body.items.length < size || page * size >= body.total)
      return [...devices.values()]
  }
}
