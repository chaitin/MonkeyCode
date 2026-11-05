/**
 * [INPUT]: 依赖全局 fetch 与日志回调。
 * [OUTPUT]: 仅为 HTTP 失败、网络异常或至少 1 秒的请求输出单条结束日志；字段白名单固定、不含 query 与凭据。
 * [POS]: development 构建的网络观测点；生产构建不创建，零开销。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

const SLOW_REQUEST_MS = 1_000

/** 只用于日志的请求字段；包装时会从 init 上摘掉，不会发给服务端。 */
export interface DesignFetchInit extends RequestInit {
  /** 本次请求是第几次尝试：401 强制刷新后重试为 2 */
  attempt?: number
}

/** 带日志字段的 fetch 形态；与全局 fetch 兼容，只是 init 可带 attempt。 */
export type DesignFetch = (input: string | URL | Request, init?: DesignFetchInit) => Promise<Response>

export interface DesignFetchTraceOptions {
  /** 每行一条 `[design-fetch] {...}` */
  log(line: string): void
  now?(): number
}

export function createDesignFetchTrace(fetch: typeof globalThis.fetch, options: DesignFetchTraceOptions): DesignFetch {
  const now = options.now ?? Date.now
  // 每个包装实例独立编号，静默的成功请求同样占用编号。
  let nextId = 1
  return async function traced(input: string | URL | Request, init?: DesignFetchInit): Promise<Response> {
    const target = resolve(input)
    // 解析不了的地址原样透传，不记录可能带凭据的原文
    if (!target) return fetch(input, init)
    const { attempt = 1, ...rest } = init ?? {}
    const id = nextId++
    const method = (rest.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const base = { id, method, origin: target.origin, pathname: target.pathname, attempt }
    const started = now()
    try {
      const response = await fetch(input, rest)
      const duration = now() - started
      if (!response.ok || duration >= SLOW_REQUEST_MS) {
        const bytes = size(response)
        options.log(JSON.stringify({
          ...base,
          event: 'end',
          phase: 'headers',
          status: response.status,
          duration_ms: duration,
          ...(bytes !== undefined ? { size_bytes: bytes } : {}),
        }))
      }
      return response
    } catch (error) {
      // 失败只给安全分类；原始异常可能带完整地址
      options.log(JSON.stringify({ ...base, event: 'end', phase: 'error', reason: error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network', duration_ms: now() - started }))
      throw error
    }
  }
}

function resolve(input: string | URL | Request): URL | null {
  try {
    const value = input instanceof Request ? input.url : String(input)
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

function size(response: Response): number | undefined {
  const header = response.headers.get('content-length')
  if (!header?.trim()) return undefined
  const value = Number(header)
  return Number.isFinite(value) && value >= 0 ? value : undefined
}
