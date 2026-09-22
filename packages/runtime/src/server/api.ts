import { createHash } from 'node:crypto'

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
  private pages = new Map<number, { value: T; etag: string | null }>()

  /** Page ETags cover only their own slice. Publish a complete, validated catalog atomically. */
  async refreshList(api: AgentApi, path: string, key: string, validate: (value: unknown) => T, signal?: AbortSignal): Promise<boolean> {
    const pending = new Map<number, { value: T; etag: string | null }>()
    const abort = new AbortController()
    const requestSignal = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal
    type Page = T & { total_count?: number; page?: number; page_size?: number; [key: string]: unknown }
    const read = async (page: number): Promise<Page> => {
      const cached = this.pages.get(page)
      const response = await api.fetch(`${path}${path.includes('?') ? '&' : '?'}page=${page}&page_size=100`, {
        headers: cached?.etag ? { 'if-none-match': cached.etag } : {}, signal: AbortSignal.any([requestSignal, AbortSignal.timeout(20_000)]),
      })
      let entry: { value: T; etag: string | null }
      if (response.status === 304) {
        if (!cached) throw new Error('Catalog page has no cached response')
        entry = cached
      } else entry = { value: validate(await response.json()), etag: response.headers.get('etag') }
      if (!Array.isArray((entry.value as Page)[key])) throw new Error('Invalid catalog collection')
      pending.set(page, entry)
      return entry.value as Page
    }
    const first = await read(1)
    const paged = first.total_count !== undefined || first.page !== undefined || first.page_size !== undefined
    const items: unknown[] = []
    if (paged) {
      const total = first.total_count, size = first.page_size
      if (!Number.isSafeInteger(total) || total! < 0 || !Number.isSafeInteger(size) || size! < 1 || size! > 100 || first.page !== 1) throw new Error('Invalid catalog pagination')
      // The server's requested page size is part of the cache key; do not combine slices from another size.
      if (size !== 100) throw new Error('Unexpected catalog page size')
      const count = Math.max(1, Math.ceil(total! / size))
      if (count > 10000) throw new Error('Catalog exceeds supported size')
      let next = 2
      const workers = Array.from({ length: Math.min(4, count - 1) }, async () => {
        try {
          while (next <= count) { requestSignal.throwIfAborted(); await read(next++) }
        } catch (error) { abort.abort(); throw error }
      })
      const settled = await Promise.allSettled(workers)
      const failed = settled.find(result => result.status === 'rejected')
      if (failed?.status === 'rejected') throw failed.reason
      const ids = new Set<string>()
      for (let page = 1; page <= count; page++) {
        const value = pending.get(page)!.value as Page, rows = value[key] as { id?: unknown }[]
        if (value.page !== page || value.page_size !== size || value.total_count !== total || rows.length !== Math.min(size, total! - (page - 1) * size)) throw new Error('Catalog changed during pagination; retry refresh')
        for (const row of rows) {
          if (!row || typeof row.id !== 'string' || ids.has(row.id)) throw new Error('Invalid or duplicate catalog identity')
          ids.add(row.id)
          items.push(row)
        }
      }
    } else items.push(...first[key] as unknown[]) // Older servers return a complete unpaged document.
    requestSignal.throwIfAborted()
    const versions = [...pending].sort(([a], [b]) => a - b).map(([, page]) => page.value.version)
    const version = paged ? 'sha256:' + createHash('sha256').update(JSON.stringify(versions)).digest('hex') : first.version
    const { total_count: _total, page: _page, page_size: _size, ...document } = first
    const value = validate({ ...document, [key]: items, version })
    const changed = this.value?.version !== value.version
    this.pages = pending
    this.value = value
    this.fetchedAt = new Date().toISOString()
    return changed
  }

  /**
   * 冷启动种子：用上次成功拉取的正文垫底，服务端暂时不可达时不至于变成"什么都不知道"。
   * 不带 ETag，所以下一次刷新照样是完整 GET；拉到就被覆盖，只在失败时才留着用。
   */
  seed(value: T): void {
    if (this.value) return
    this.value = value
  }

  async refresh(api: AgentApi, path: string, validate: (value: unknown) => T, signal?: AbortSignal): Promise<boolean> {
    const response = await api.fetch(path, { headers: this.value && this.etag ? { 'if-none-match': this.etag } : {}, ...(signal ? { signal } : {}) })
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
