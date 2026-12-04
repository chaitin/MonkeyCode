import { endpointStatus, type WorkspaceDevice } from "./workspace-devices.ts"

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
  spec?: { runtime_package?: { architecture?: string }; resource?: { cpu_millis: number; memory_bytes: number } }
  runtime_version?: string
  creationFailed?: boolean
  billing_stop_reason?: string
  billing?: { state: string; hourly_credits: string }
}
export type Specification = {
  id: string
  version: number
  cpu_millis: number
  memory_bytes: number
}

export function environmentState(env: Environment) {
  if (env.observed_generation === env.generation && (env.phase === env.desired || env.phase === "failed")) return env.phase
  return env.desired === "running" ? "starting" : env.desired === "stopped" ? "stopping" : "deleting"
}

export type CloudMenuAction = "details" | "runtime" | "stop" | "delete"
export type PowerAction = "start" | "stop"

export function canPowerChange(env: Environment, action: PowerAction) {
  const state = environmentState(env)
  return action === "start" ? state === "stopped" : env.desired === "running" || (env.desired === "stopped" && state === "failed")
}

export function cloudMenuItems(env: Environment, canChange: boolean) {
  const state = environmentState(env)
  const removed = env.desired === "deleted"
  const items: { action: CloudMenuAction; disabled: boolean }[] = []
  if (state === "deleted") return items
  items.push({ action: "details", disabled: false })
  if (!removed) {
    items.push({ action: "runtime", disabled: false })
    if (state !== "stopped") items.push({ action: "stop", disabled: !canChange || !canPowerChange(env, "stop") })
  }
  if (!removed || state === "failed") items.push({ action: "delete", disabled: !canChange })
  return items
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
  generation_conflict: "云电脑状态已变化，请关闭窗口，核对最新状态后重新操作。",
  environment_must_stop: "请等待宿主确认停止后再启动。",
  idempotency_conflict: "操作请求与已有记录冲突，请刷新确认设备状态。",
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
  body?: Application | { generation: number; request_key: string }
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

export async function changeEnvironmentPower(token: string, env: Environment, action: PowerAction): Promise<Environment> {
  if (!canPowerChange(env, action)) throw new Error("云电脑状态已变化，请刷新后重新确认。")
  const result = await request(token, "environments/" + encodeURIComponent(env.id) + "/" + action, undefined, {
    // 接受变更后代次递增；同一代的同一操作在回执丢失、重开页面后仍以原键重试。
    generation: env.generation, request_key: "web-" + action + "-" + env.id + "-" + env.generation,
  })
  const updated = result?.environment
  const op = result?.operation
  if (!updated || updated.id !== env.id || !Number.isSafeInteger(updated.generation) || updated.generation < env.generation ||
    typeof updated.phase !== "string" || !Number.isSafeInteger(updated.observed_generation) || !op?.id || op.environment_id !== env.id ||
    op.desired !== (action === "start" ? "running" : "stopped")) {
    throw new Error("未能确认启停回执，请刷新设备状态。")
  }
  return updated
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
type CloudOperation = { id: string; desired: string; kind?: string; status: string; created_at: string; target_version?: string }
export async function cloudOperations(token: string, id: string, page: number, signal: AbortSignal): Promise<CloudOperation[]> {
  const data = await request(token, "environments/" + encodeURIComponent(id) + "/operations?page=" + page + "&page_size=20", signal)
  if (data.page !== page || !Array.isArray(data.items)) throw new Error("无法读取操作记录，请重试。")
  return data.items
}

export function cloudRuntime(token: string, id: string, signal: AbortSignal): Promise<{
  current_version: string; latest_version: string; update_available: boolean; can_update: boolean; reason?: string; operation?: CloudOperation
}> {
  return request(token, "environments/" + encodeURIComponent(id) + "/runtime", signal)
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

export function isDeviceTransitioning(status: string) {
  return ["applying", "starting", "stopping", "deleting"].includes(status)
}

export function workspaceDeviceList(
  devices: WorkspaceDevice[],
  clouds: Environment[]
) {
  const byMachine = new Map(
    clouds.filter((c) => c.machine_id).map((c) => [c.machine_id, c])
  )
  const registered = new Set(devices.map((d) => d.machine_id))
  const visible = (c: Environment) => !c.creationFailed && environmentState(c) !== "deleted"
  function cloudStatus(c: Environment, d?: WorkspaceDevice) {
    const state = environmentState(c)
    if (state === "starting" && c.generation === 1) return "applying"
    if (state !== "running") return state
    if (d && d.status !== "online") return d.status
    if (c.connectable && c.machine_id) return "online"
    return c.generation === 1 ? "applying" : "waiting"
  }
  function cloudRow(c: Environment, d?: WorkspaceDevice) {
    const status = cloudStatus(c, d)
    return {
      key: "cloud:" + c.id,
      machine_id: c.machine_id || "",
      display_name: d?.display_name || c.name,
      platform: d?.platform || "linux",
      arch: d?.arch || c.spec?.runtime_package?.architecture || "",
      status,
      cloud: true,
      startTarget: canPowerChange(c, "start") ? c : null,
      note:
        c.billing_stop_reason === "insufficient_credits"
          ? "积分不足以续费，请联系管理员"
          : status === "failed"
            ? "如需处理，请联系管理员"
            : "",
    }
  }
  const rows = devices.flatMap((raw) => {
    const d = { ...raw, status: endpointStatus(raw) }
    const c = byMachine.get(d.machine_id)
    if (!c)
      return [{ ...d, key: "device:" + d.machine_id, cloud: false, startTarget: null, note: "" }]
    return visible(c) ? [cloudRow(c, d)] : []
  })
  for (const c of clouds)
    if (visible(c) && (!c.machine_id || !registered.has(c.machine_id)))
      rows.push(cloudRow(c))
  const applying = rows.filter((d) => d.status === "applying").length
  return { rows, applying }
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
