// 运行时本机 HTTP 面的连接约定，客户端（页面、main、能力进程、契约套件）共用一处定义；服务端是 Go 内核的 internal/httpserver。
// 见 docs/RUNTIME-ARCHITECTURE.md 第 3 节。

/** ACP over WebSocket 的路径：一帧一条 JSON-RPC 文本消息 */
export const RUNTIME_ACP_PATH = '/acp'
/** 服务端唯一回选的子协议 */
export const RUNTIME_ACP_SUBPROTOCOL = 'monkeyai.v1'
/** 浏览器的 WebSocket 不能带自定义头，token 以这个前缀放进子协议列表 */
export const RUNTIME_TOKEN_SUBPROTOCOL_PREFIX = 'monkeyai.token.'

/** 运行时本机 HTTP 面的地址与 token，只会是回环地址 */
export interface RuntimeEndpoint {
  /** 如 http://127.0.0.1:52011 */
  httpBase: string
  token: string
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
