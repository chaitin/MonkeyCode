import type { WorkspaceDevice } from "./workspace-devices"

export type Environment = {
  id: string
  name: string
  phase: string
  reason?: string
  connectable: boolean
  machine_id: string | null
  desired: string
  generation: number
  observed_generation: number
  spec?: { runtime_package?: { architecture?: string } }
  creationFailed?: boolean
  billing_stop_reason?: string
}
export type Specification = {
  id: string
  version: number
  cpu_millis: number
  memory_bytes: number
}
type Image = {
  id: string
  display_name: string
  architectures: string[]
  is_default: boolean
}
type Host = {
  id: string
  name: string
  architecture: string
  available: boolean
  billing: {
    cpu_credits_per_core_hour: string
    memory_credits_per_gib_hour: string
  }
}
export type Application = {
  name: string
  specification_id: string
  specification_version: number
  image_id: string
  host_id?: string
  request_key: string
}

const messages: Record<string, string> = {
  insufficient_credits:
    "积分不足，无法预付一小时。请联系管理员补充积分后重试。",
  specification_changed: "规格已变更，请重新选择。",
  specification_unavailable: "规格已下架，请重新选择。",
  image_unavailable: "系统镜像已下架，请刷新配置后重选。",
  image_architecture_mismatch: "镜像与宿主机架构不匹配。",
  host_access_denied: "当前账号没有该宿主机的使用权限，请联系管理员。",
  host_unavailable: "宿主机不可用，请刷新配置。",
  capacity_unavailable: "当前没有可用容量，请稍后重试或联系管理员。",
  configuration_unavailable: "云电脑配置未就绪，请联系管理员。",
}
export class CloudError extends Error {
  status: number
  code: string
  authorization: boolean
  constructor(status: number, code: string) {
    const authorization =
      status === 401 || (status === 403 && code !== "host_access_denied")
    super(
      authorization
        ? "当前授权缺少云电脑权限或已过期，请重新授权。"
        : messages[code] || "无法完成云电脑请求，请重试。"
    )
    this.status = status
    this.code = code
    this.authorization = authorization
  }
}
async function request(
  token: string,
  path: string,
  signal?: AbortSignal,
  body?: Application
) {
  const r = await fetch("/api/v1/" + path, {
    signal,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: {
      Authorization: "Bearer " + token,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  })
  if (!r.ok) {
    const e = await r.json().catch(() => null)
    throw new CloudError(r.status, e?.error?.code || e?.code || "")
  }
  return r.json()
}
async function items<T extends { id: string }>(
  token: string,
  path: string,
  signal: AbortSignal,
  paged = false
) {
  const result = new Map<string, T>()
  for (let page = 1; ; page++) {
    const data = await request(
      token,
      path + (paged ? "?page=" + page + "&page_size=100" : ""),
      signal
    )
    if (!Array.isArray(data.items) || (paged && data.page !== page))
      throw new Error("目录响应无效，请重试。")
    for (const row of data.items) {
      if (!row?.id) throw new Error("目录记录无效，请重试。")
      result.set(row.id, row)
    }
    if (!paged || data.items.length < 100) return [...result.values()]
  }
}
export async function environments(
  token: string,
  signal: AbortSignal,
  failedCreates: Set<string>
) {
  const result = await items<Environment>(token, "environments", signal, true)
  return Promise.all(
    result.map(async (env) => {
      // 初次启动后发生的运行故障也可能处于第一代；只有创建操作失败才移除卡片。
      if (
        env.phase !== "failed" ||
        env.desired !== "running" ||
        env.generation !== 1 ||
        env.observed_generation !== env.generation
      )
        return env
      if (failedCreates.has(env.id)) return { ...env, creationFailed: true }
      const ops = await items<{
        id: string
        kind?: string
        generation: number
        desired: string
        status: string
      }>(
        token,
        "environments/" + encodeURIComponent(env.id) + "/operations",
        signal,
        true
      ).catch((error: unknown) => {
        if (signal.aborted) throw error
        return null
      })
      if (!ops) return env
      const creationFailed = ops.some(
        (op) =>
          (!op.kind || op.kind === "create") &&
          op.generation === 1 &&
          op.desired === "running" &&
          op.status === "failed"
      )
      if (creationFailed) failedCreates.add(env.id)
      return { ...env, creationFailed }
    })
  )
}

export function workspaceDeviceList(
  devices: WorkspaceDevice[],
  clouds: Environment[]
) {
  const byMachine = new Map(
    clouds.filter((c) => c.machine_id).map((c) => [c.machine_id, c])
  )
  const registered = new Set(devices.map((d) => d.machine_id))
  function cloudRow(c: Environment, d?: WorkspaceDevice) {
    const pending =
      c.desired === "running" &&
      c.generation === 1 &&
      !c.connectable &&
      (["pending", "preparing", "starting"].includes(c.phase) ||
        (c.phase === "running" && (!d || d.status === "online")))
    const status =
      c.connectable && c.machine_id
        ? "online"
        : pending
          ? "applying"
          : c.phase === "running"
            ? d?.status === "offline"
              ? "offline"
              : "waiting"
            : c.phase
    return {
      key: "cloud:" + c.id,
      machine_id: c.machine_id || "",
      display_name: d?.display_name || c.name,
      platform: d?.platform || "linux",
      arch: d?.arch || c.spec?.runtime_package?.architecture || "",
      status,
      cloud: true,
      note:
        c.billing_stop_reason === "insufficient_credits"
          ? "积分不足以续费，请联系管理员"
          : ["stopped", "failed"].includes(c.phase)
            ? "如需处理，请联系管理员"
            : "",
    }
  }
  const rows = devices.flatMap((d) => {
    const c = byMachine.get(d.machine_id)
    if (!c)
      return [{ ...d, key: "device:" + d.machine_id, cloud: false, note: "" }]
    return c.creationFailed ? [] : [cloudRow(c, d)]
  })
  for (const c of clouds)
    if (!c.creationFailed && (!c.machine_id || !registered.has(c.machine_id)))
      rows.push(cloudRow(c))
  const online = rows.filter((d) => d.status === "online").length
  const applying = rows.filter((d) => d.status === "applying").length
  const summary = [
    "共 " + rows.length + " 台设备",
    ...(online || !applying ? [online + " 台在线"] : []),
    ...(applying ? [applying + " 台申请中"] : []),
  ].join(" · ")
  return { rows, summary, applying }
}
export async function cloudCatalog(token: string, signal: AbortSignal) {
  const [specs, images, hosts] = await Promise.all([
    items<Specification>(token, "environment-specifications", signal),
    items<Image>(token, "system-images", signal),
    items<Host>(token, "environment-hosts", signal, true),
  ])
  return { specs, images: images.filter((i) => i.architectures?.length), hosts }
}
export function estimate(spec: Specification, host: Host) {
  const cpu = host.billing?.cpu_credits_per_core_hour,
    mem = host.billing?.memory_credits_per_gib_hour
  if (
    ![cpu, mem].every(
      (v) => typeof v === "string" && /^\d+(\.\d{1,6})?$/.test(v)
    )
  )
    return null
  const rate =
    (Number(cpu) * spec.cpu_millis) / 1000 +
    (Number(mem) * spec.memory_bytes) / 1024 ** 3
  return Number.isFinite(rate) ? rate : null
}
export async function createEnvironment(token: string, body: Application) {
  const data = await request(token, "environments", undefined, body)
  if (
    !data.environment?.id ||
    !data.operation?.id ||
    data.operation.environment_id !== data.environment.id
  )
    throw new Error("未能确认申请结果。")
  return data.environment as Environment
}
