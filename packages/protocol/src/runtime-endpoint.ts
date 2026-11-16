/**
 * [INPUT]: 依赖可信运行时 HTTP 基址、连接 token 与标准 URL API。
 * [OUTPUT]: 提供 RuntimeEndpoint、ACP 地址和远程请求帧预算；文件域名仅用于签发链接校验。
 * [POS]: 界面、宿主、能力进程和契约测试共用的传输地址定义。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// 运行时本机 HTTP 面的连接约定，客户端（页面、main、能力进程、契约套件）共用一处定义；服务端是 Go 内核的 internal/httpserver。
// 见 docs/RUNTIME-ARCHITECTURE.md 第 3 节。
import type { DeviceTarget } from './devices.ts'
import { ErrorCode } from './errors.ts'

/** ACP over WebSocket 的路径：一帧一条 JSON-RPC 文本消息 */
export const RUNTIME_ACP_PATH = '/acp'
/** 服务端唯一回选的子协议 */
export const RUNTIME_ACP_SUBPROTOCOL = 'monkeyai.v1'
/** 浏览器的 WebSocket 不能带自定义头，token 以这个前缀放进子协议列表 */
export const RUNTIME_TOKEN_SUBPROTOCOL_PREFIX = 'monkeyai.token.'

/** 与 Go tunnel.FrameLimit 一致；限制 JSON-RPC 文本帧的 UTF-8 字节。 */
export const REMOTE_ACP_FRAME_BYTES = 1024 * 1024

/** 在交给 SDK 或持久操作日志前检查；为 SDK 的递增数字 ID 保留最大长度。 */
export function assertRemoteAcpRequestSize(method: string, params?: unknown): void {
  const frame = JSON.stringify({ jsonrpc: '2.0', id: Number.MAX_SAFE_INTEGER, method, params })
  if (new TextEncoder().encode(frame).byteLength > REMOTE_ACP_FRAME_BYTES) throw new Error(ErrorCode.remoteRequestTooLarge)
}

/** 经过宿主确认的运行时地址；本机使用回环 token，远程使用目标票据。 */
export interface RuntimeEndpoint {
  /** 如 http://127.0.0.1:52011 */
  httpBase: string
  token: string
  target?: DeviceTarget
  connectionId?: string
  scopes?: string[]
  /** 可选签发链接域名；文件字节统一从 httpBase 的 files/ 路径读取。 */
  filesOrigin?: string
}

/** 设计资源桥接的固定前缀；只代理 catalog JSON/ZIP，媒体不经过它 */
export const RUNTIME_DESIGN_RESOURCES_PATH = '/design-resources'

/**
 * 设计资源桥接地址：path 是相对 catalog 后缀（如 /catalog/snapshot），由 runtime 追加到 config 返回的 base。
 * 请求带 Authorization: Bearer <token>。
 */
export function runtimeDesignResourcesUrl(endpoint: RuntimeEndpoint, path: string, query = ''): string {
  const base = endpoint.httpBase.endsWith('/') ? endpoint.httpBase : endpoint.httpBase + '/'
  const url = new URL(RUNTIME_DESIGN_RESOURCES_PATH.slice(1) + (path.startsWith('/') ? path : '/' + path), base)
  url.search = query
  return url.href
}

/** 能力服务经 runtime 转发的 MCP 地址；请求带 Authorization: Bearer <token> */
export function runtimeCapabilityUrl(endpoint: RuntimeEndpoint, server: string): string {
  return new URL(`cap/${encodeURIComponent(server)}/mcp`, endpoint.httpBase.endsWith('/') ? endpoint.httpBase : endpoint.httpBase + '/').href
}

/** 连接 /acp 用的地址与子协议列表；子协议名在前，服务端按它回选。httpBase 带路径前缀（经反向代理）时保留前缀 */
export function runtimeAcpTarget(endpoint: RuntimeEndpoint): { url: string; protocols: string[] } {
  const url = new URL(RUNTIME_ACP_PATH.slice(1), endpoint.httpBase.endsWith('/') ? endpoint.httpBase : endpoint.httpBase + '/')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return { url: url.href, protocols: [RUNTIME_ACP_SUBPROTOCOL, RUNTIME_TOKEN_SUBPROTOCOL_PREFIX + endpoint.token] }
}
