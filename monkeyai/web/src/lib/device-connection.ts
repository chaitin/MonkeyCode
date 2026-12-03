import { validMachineId, type DeviceGrant } from "./workspace-oauth"
import { deviceQuoteLimit } from "./device-message-quotes"
import { createDeviceInteractions } from "./device-interactions"
import {
  uploadFile,
  uploadLimits,
  type UploadLimits,
  type UploadedFile,
} from "./device-uploads"
import { catalogModel, isRecord, type ChatModel } from "./device-models"

export class DeviceConnectionError extends Error {
  readonly needsAuthorization: boolean
  constructor(message: string, needsAuthorization = false) {
    super(message)
    this.needsAuthorization = needsAuthorization
  }
}

export type ConnectionPhase = "connecting" | "connected" | "failed"
export type ConnectionStatus = {
  phase: ConnectionPhase
  detail: string
  needsAuthorization?: boolean
}

// 只缓存不具备鉴权能力的连接 ID；刷新时轮换票据，避免反复占用设备连接名额。
async function connectionTicket(
  user: string,
  machine: string,
  grant: DeviceGrant,
  signal: AbortSignal
) {
  if (!validMachineId(machine)) throw new Error("设备地址无效。")
  if (!grant.canReadSessions || grant.expiresAt <= Date.now())
    throw new DeviceConnectionError("需要重新授权才能连接。", true)
  const path = "/api/v1/endpoints/" + machine
  const readFolders = grant.canControlSessions && grant.canReadFiles
  const key =
    "monkeyai.web.connection-id:" +
    user +
    ":" +
    machine +
    (grant.canControlSessions ? ":control" : "") +
    (readFolders ? ":files" : "") +
    (grant.canControlSessions && grant.canUploadFiles ? ":upload" : "")
  const scopes = grant.canControlSessions
    ? [
        "session:read",
        "session:control",
        ...(grant.canUploadFiles ? ["files:write"] : []),
      ]
    : ["session:read"]
  if (readFolders) scopes.push("files:read")
  const prior = sessionStorage.getItem(key)
  const request = (id?: string) =>
    fetch(path + "/connections", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        Authorization: "Bearer " + grant.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        connection_id: id,
        scopes,
        supported_protocols: { acp: [1], runtime_api: [1] },
      }),
    })
  let response = await request(
    prior && validMachineId(prior) ? prior : undefined
  )
  if (
    prior &&
    response.status === 401 &&
    (
      await response
        .clone()
        .json()
        .catch(() => null)
    )?.error?.code === "connection_expired"
  ) {
    sessionStorage.removeItem(key)
    response = await request()
  }
  const body = await response.json().catch(() => null)
  if (!response.ok)
    throw new DeviceConnectionError(
      body?.error?.message || "无法获取设备连接票据。",
      response.status === 401 || body?.error?.code === "permission_denied"
    )
  if (
    !body ||
    body.machine_id !== machine ||
    typeof body.connection_id !== "string" ||
    !validMachineId(body.connection_id) ||
    typeof body.ticket !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(body.ticket) ||
    typeof body.http_base !== "string" ||
    !Array.isArray(body.scopes) ||
    !scopes.every((s) => body.scopes.includes(s)) ||
    !Number.isFinite(body.expires_in) ||
    body.expires_in <= 0 ||
    body.protocol?.acp !== 1 ||
    body.protocol?.runtime_api !== 1
  )
    throw new Error("设备连接票据与请求不匹配。")
  const base = new URL(body.http_base)
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.pathname !== path + "/proxy/" ||
    base.search ||
    base.hash ||
    base.username ||
    base.password
  )
    throw new Error("设备代理地址无效。")
  sessionStorage.setItem(key, body.connection_id)
  // 始终经过工作台自己的受信代理，不向响应中提供的其他主机发送票据。
  const endpoint = new URL(base.pathname + "acp", location.origin)
  endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:"
  return {
    endpoint,
    ticket: body.ticket as string,
    expiresIn: body.expires_in as number,
  }
}

type SessionListener = (
  method: string,
  sessionId: string,
  params: Record<string, unknown>
) => void
export interface DeviceChannel {
  interactions: Pick<ReturnType<typeof createDeviceInteractions>,
    "current" | "subscribe" | "reported" | "revision" | "applyList" | "watchSession">
  models(): Promise<ChatModel[]>
  canWrite: boolean
  quoteLimit?: number
  fileGrant?: boolean
  uploads?: UploadLimits
  upload?(
    sessionId: string,
    file: File,
    progress: (offset: number) => void
  ): Promise<UploadedFile>
  queue(sessionId: string): Promise<unknown>
  canBrowseFolders: boolean
  download?(sessionId: string, path: string): Promise<Blob>
  canCreateFolders: boolean
  request(method: string, params?: Record<string, unknown>): Promise<unknown>
  history(sessionId: string, cursor?: string): Promise<unknown>
  listen(listener: SessionListener): () => void
}

function folderSupport(result: Record<string, unknown>) {
  const record = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object"
  const caps = result.agentCapabilities
  return (
    record(caps) &&
    record(caps._meta) &&
    record(caps._meta.directories) &&
    caps._meta.directories.version === 1
  ) ? caps._meta.directories : undefined
}

export function connectWorkspaceDevice(
  user: string,
  machine: string,
  grant: DeviceGrant,
  update: (status: ConnectionStatus, channel?: DeviceChannel) => void
) {
  const controller = new AbortController()
  const { signal } = controller
  let socket: WebSocket | undefined
  let connected = false,
    seq = 0,
    ticket = ""
  let renewal: ReturnType<typeof setTimeout> | undefined
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >()
  const listeners = new Set<SessionListener>()
  const stop = () => {
    controller.abort()
    clearTimeout(timer)
    clearTimeout(renewal)
    listeners.clear()
    interactions.clear()
    for (const p of pending.values())
      p.reject(new Error("设备连接已中断，请先核对会话记录。"))
    pending.clear()
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close()
  }
  const fail = (detail: string, needsAuthorization = false) => {
    if (signal.aborted) return
    stop()
    update({ phase: "failed", detail, needsAuthorization })
  }
  const onError = (error: unknown) =>
    fail(
      error instanceof Error ? error.message : "设备连接失败。",
      error instanceof DeviceConnectionError && error.needsAuthorization
    )
  const timer = setTimeout(
    () => fail("设备未在规定时间内完成握手，请重试。"),
    20000
  )
  const request: DeviceChannel["request"] = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (signal.aborted || socket?.readyState !== WebSocket.OPEN)
        return reject(new Error("未连接设备。"))
      const id = ++seq
      const timeout = setTimeout(() => {
        pending.delete(id)
        reject(new Error("设备响应超时，请核对会话记录。"))
      }, 120000)
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timeout)
          resolve(value)
        },
        reject: (e) => {
          clearTimeout(timeout)
          reject(e)
        },
      })
      try {
        socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }))
      } catch {
        pending.get(id)?.reject(new Error("请求未能送达设备。"))
        pending.delete(id)
      }
    })
  async function readDevice(route: "session" | "interaction", method: string, params: Record<string, unknown>, readSignal = signal) {
    const response = await fetch(
      "/api/v1/endpoints/" + machine + "/proxy/read/" + route,
      {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: readSignal,
        headers: {
          Authorization: "Bearer " + ticket,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ method, params }),
      }
    )
    const body = await response.json().catch(() => null)
    if (response.status === 403)
      throw new Error(
        "会话读取未获许可。请检查设备授权，以及服务端是否允许当前工作台来源。"
      )
    if (route === "interaction" && ["interaction_not_found", "already_resolved"].includes(body?.error?.code))
      throw new Error(body.error.code)
    if (!response.ok || body?.error)
      throw new Error(body?.error?.message || (route === "interaction" ? "未能读取交互请求。" : "无法读取会话消息。"))
    if (body?.target?.machineId !== machine || body.target.userId !== user)
      throw new Error("设备返回的会话与当前目标不符。")
    return body.result
  }
  const interactions = createDeviceInteractions({
    read: (reference, readSignal) => readDevice("interaction", "_monkeyai/session/interaction/get", reference, readSignal),
    request,
    reply(id, result) {
      if (signal.aborted || socket?.readyState !== WebSocket.OPEN) throw new Error("设备连接已中断。")
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }))
    },
  })
  const channel: DeviceChannel = {
    interactions,
    async models() {
      const models: ChatModel[] = []
      for (let page = 1, seen = 0; ; page++) {
        const res = await fetch(
          "/api/v1/models?page=" + page + "&page_size=100",
          {
            headers: { Authorization: "Bearer " + grant.token },
            signal,
            credentials: "omit",
            redirect: "error",
            cache: "no-store",
          }
        )
        if (!res.ok)
          throw new Error("无法读取账号模型目录（" + res.status + "）。")
        const data: unknown = await res.json()
        if (
          !isRecord(data) ||
          !Array.isArray(data.models) ||
          typeof data.total_count !== "number"
        )
          throw new Error("模型目录响应无效。")
        // 和客户端一致：上游型号没有匹配项时，按网关主机查找思考档位。
        let gatewayHost: string | undefined
        if (
          isRecord(data.model_gateway) &&
          typeof data.model_gateway.base_url === "string"
        ) {
          try {
            gatewayHost = new URL(
              data.model_gateway.base_url
            ).hostname.toLowerCase()
          } catch {
            /* 缺少有效地址时只按型号匹配。 */
          }
        }
        models.push(
          ...data.models.flatMap((m) => catalogModel(m, user, gatewayHost))
        )
        seen += data.models.length
        if (seen >= data.total_count) return models
        if (!data.models.length) throw new Error("模型目录分页不完整。")
      }
    },
    canWrite: grant.canControlSessions === true,
    canBrowseFolders: false,
    canCreateFolders: false,
    fileGrant: grant.canUploadFiles === true,
    async upload(sessionId, file, progress) {
      if (
        !channel.canWrite ||
        !channel.fileGrant ||
        !channel.uploads ||
        signal.aborted
      )
        throw new Error("设备未授权或不支持上传附件。")
      return uploadFile(
        {
          user,
          machine,
          limits: channel.uploads,
          rpc: request,
          chunk: async (id, s, offset, body) => {
            const controller = new AbortController()
            const abort = () => controller.abort()
            if (signal.aborted) abort()
            else signal.addEventListener("abort", abort)
            const timer = setTimeout(abort, 35000)
            try {
              return await fetch(
                "/api/v1/endpoints/" + machine + "/proxy/uploads/" + id,
                {
                  method: "PUT",
                  body,
                  redirect: "error",
                  credentials: "omit",
                  cache: "no-store",
                  signal: controller.signal,
                  headers: {
                    Authorization: "Bearer " + ticket,
                    "Content-Type": "application/octet-stream",
                    "Upload-Session-ID": s,
                    "Upload-Offset": String(offset),
                  },
                }
              )
            } finally {
              clearTimeout(timer)
              signal.removeEventListener("abort", abort)
            }
          },
        },
        sessionId,
        file,
        progress
      )
    },
    request,
    listen(fn) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    queue(sessionId) {
      return readDevice("session", "_monkeyai/session/queue", {
        sessionId,
        action: "get",
      })
    },
    async history(sessionId, cursor) {
      const page = await readDevice("session", "_monkeyai/session/messages", {
        sessionId,
        limit: 30,
        ...(cursor ? { cursor, direction: "older" } : {}),
      })
      if (page?.session?.id !== sessionId)
        throw new Error("设备返回的会话与当前目标不符。")
      return page
    },
  }
  async function issue() {
    const result = await connectionTicket(user, machine, grant, signal)
    if (!signal.aborted) {
      ticket = result.ticket
      renewal = setTimeout(
        () => {
          void issue().catch(onError)
        },
        Math.max(
          1000,
          Math.min(result.expiresIn * 800, grant.expiresAt - Date.now())
        )
      )
    }
    return result.endpoint
  }
  void Promise.resolve()
    .then(async () => {
      if (signal.aborted) return
      const endpoint = await issue()
      if (signal.aborted) return
      const ws = new WebSocket(endpoint.href, [
        "monkeyai.v1",
        "monkeyai.token." + ticket,
      ])
      socket = ws
      ws.onmessage = ({ data }) => {
        if (signal.aborted) return
        let msg
        try {
          msg = JSON.parse(data)
        } catch {
          return fail("设备返回了无效的数据。")
        }
        if (msg?.jsonrpc !== "2.0") return
        if (typeof msg.method === "string") {
          if (msg.id != null) {
            if (channel.canWrite && interactions.receive(msg.id, msg.method, msg.params)) return
            // 只读连接、未识别或格式无效的请求一律不放行。
            ws.send(
              JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32601, message: "Method not supported" },
              })
            )
          } else if (typeof msg.params?.sessionId === "string") {
            if (msg.method === "_monkeyai/session/state") interactions.observeState(msg.params)
            if (msg.method === "_monkeyai/session/request_cancelled") interactions.cancel(msg.params)
            for (const fn of listeners)
              fn(msg.method, msg.params.sessionId, msg.params)
          }
          return
        }
        const p = pending.get(msg.id)
        if (!p) return
        pending.delete(msg.id)
        if (msg.error)
          p.reject(
            Object.assign(
              new Error(
                msg.error.data?.reason || msg.error.message || "设备请求失败。"
              ),
              { code: msg.error.code }
            )
          )
        else p.resolve(msg.result)
      }
      ws.onopen = () => {
        if (ws.protocol !== "monkeyai.v1")
          return fail("设备未协商受支持的连接协议。")
        void request("initialize", {
          protocolVersion: 1,
          clientCapabilities: {
            _meta: {
              historyHTTP: true,
              messageSnapshots: true,
              historyRefresh: true,
              ...(channel.canWrite && { interactionReplies: true, interactionHTTP: true }),
            },
          },
          clientInfo: { name: "monkeyai-web", version: "0.0.1" },
        })
          .then((result) => {
            if (signal.aborted) return
            if (
              !result ||
              typeof result !== "object" ||
              !("protocolVersion" in result) ||
              result.protocolVersion !== 1
            )
              return fail("设备协议版本不兼容。")
            const folders = folderSupport(result)
            channel.canBrowseFolders =
              channel.canWrite &&
              grant.canReadFiles === true &&
              !!folders
            channel.canCreateFolders = channel.canBrowseFolders && grant.canUploadFiles === true && folders?.canCreate === true
            channel.quoteLimit = deviceQuoteLimit(result)
            const caps = "agentCapabilities" in result && result.agentCapabilities
            const links = isRecord(caps) && isRecord(caps._meta) && caps._meta.fileLinks
            if (channel.canWrite && grant.canReadFiles && isRecord(links) && links.version === 1 && Array.isArray(links.purposes) && links.purposes.includes("download")) {
              channel.download = async (sessionId, path) => {
                const parts = path.split("/")
                if (parts.some(p => !p || p === "." || p === "..") || /[\\\p{Cc}]/u.test(path) || /^[a-z]:/i.test(path)) throw new Error("请输入工作区内的相对文件路径。")
                const link = await request("_monkeyai/workspace/link", { sessionId, path, purpose: "download" })
                if (!isRecord(link) || !isRecord(link.fileRef) || link.fileRef.userId !== user || link.fileRef.machineId !== machine || link.fileRef.sessionId !== sessionId || link.fileRef.path !== path || typeof link.url !== "string") throw new Error("文件下载凭据与当前会话不匹配。")
                const segments = new URL(link.url).pathname.split("/")
                const token = segments[segments.length - parts.length - 1]
                if (!/^fg1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/.test(token)) throw new Error("设备返回了无效的文件凭据。")
                // 只提取签名凭据，绝不向设备回传的 URL 发送连接票据。
                const response = await fetch("/api/v1/endpoints/" + machine + "/proxy/files/" + token + "/" + parts.map(encodeURIComponent).join("/"), { signal, credentials: "omit", redirect: "error", cache: "no-store", headers: { Authorization: "Bearer " + ticket } })
                if (!response.ok) throw new Error(response.status === 404 ? "文件不存在或已移动。" : "下载失败（HTTP " + response.status + "）。")
                return response.blob()
              }
            }
            channel.uploads = uploadLimits(result)
            connected = true
            clearTimeout(timer)
            update({ phase: "connected", detail: "已连接" }, channel)
          })
          .catch(onError)
      }
      ws.onerror = () => fail("无法打开设备通道，请检查设备状态和访问权限。")
      ws.onclose = () =>
        fail(
          connected ? "与设备的连接已断开。" : "设备在握手完成前关闭了连接。"
        )
    })
    .catch(onError)
  return stop
}
