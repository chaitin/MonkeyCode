export type WorkspaceDevice = {
  machine_id: string
  display_name: string
  platform: string
  arch: string
  status: string
  deployment_mode?: string
  execution_supported?: boolean
  remote_access_state?: string
}

const states: Record<string, string> = {
  applying: "申请中",
  online: "在线",
  offline: "离线",
  auth_required: "需要授权",
  connecting: "连接中",
  degraded: "运行受限",
  starting: "启动中",
}
export const deviceStatus = (status: string) =>
  states[status] || status || "状态未知"
export const isDeviceOnline = (device: { status: string }) => device.status === "online"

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
