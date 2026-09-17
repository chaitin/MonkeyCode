/** 诊断和错误只展示地址、路径，不包含用户名、密码或查询参数中的凭证。 */
export function diagnosticUrl(value: string): string {
  const url = new URL(value)
  url.username = ''
  url.password = ''
  url.hash = ''
  url.search = ''
  return url.toString()
}

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** OAuth 用于配置管理；这个客户端不负责模型调用的网关鉴权。 */
export class AgentApi {
  private readonly abort = new AbortController()

  readonly serverUrl: string
  private readonly token: () => Promise<string | null>
  constructor(serverUrl: string, token: () => Promise<string | null>) {
    this.serverUrl = serverUrl
    this.token = token
  }

  stop(): void {
    this.abort.abort()
  }

  async fetch(path: string, options: RequestInit = {}): Promise<Response> {
    const token = await this.token()
    if (!token) throw new ApiError(401, '需要重新登录')
    if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Invalid API path')
    const headers = new Headers(options.headers)
    headers.set('authorization', `Bearer ${token}`)
    headers.set('accept', 'application/json')
    if (options.body && !(options.body instanceof FormData) && !headers.has('content-type')) headers.set('content-type', 'application/json')
    const url = `${this.serverUrl.replace(/\/+$/, '')}${path}`
    const method = (options.method ?? 'GET').toUpperCase()
    const safeUrl = diagnosticUrl(url)
    let response: Response
    try {
      response = await fetch(url, {
        ...options,
        headers,
        signal: AbortSignal.any([this.abort.signal, options.signal ?? AbortSignal.timeout(20_000)]),
      })
    } catch {
      throw new ApiError(0, `${method} ${safeUrl}: network request failed`)
    }
    if (!response.ok && response.status !== 304) {
      // 不把服务端可能回显的请求体（含上游密钥）拼进日志或错误。
      throw new ApiError(response.status, `${method} ${safeUrl}: HTTP ${response.status}`)
    }
    return response
  }

  async request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    const response = await this.fetch(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return (response.status === 204 ? undefined : await response.json()) as T
  }
}

/** ETag 和对应正文一起驻留内存；冷启动始终获取完整正文。 */
export class Catalog<T extends { version: string }> {
  value: T | null = null
  fetchedAt: string | null = null
  private etag: string | null = null

  /**
   * 冷启动种子：用上次成功拉取的正文垫底，服务端暂时不可达时不至于变成"什么都不知道"。
   * 不带 ETag，所以下一次刷新照样是完整 GET；拉到就被覆盖，只在失败时才留着用。
   */
  seed(value: T): void {
    if (this.value) return
    this.value = value
  }

  async refresh(api: AgentApi, path: string, validate: (value: unknown) => T): Promise<boolean> {
    const response = await api.fetch(path, { headers: this.value && this.etag ? { 'if-none-match': this.etag } : {} })
    if (response.status === 304) {
      if (!this.value) throw new Error(`${path}: 304 without a cached response`)
      this.fetchedAt = new Date().toISOString()
      return false
    }
    const next = validate(await response.json())
    const changed = JSON.stringify(this.value) !== JSON.stringify(next)
    this.value = next
    this.etag = response.headers.get('etag')
    this.fetchedAt = new Date().toISOString()
    return changed
  }
}
