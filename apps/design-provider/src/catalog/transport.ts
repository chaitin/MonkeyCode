/**
 * [INPUT]: 依赖 ACP 请求通道、runtime 本机 HTTP 面与协议方法表。
 * [OUTPUT]: 提供 config/token/本机桥接/hub 四种传输，组装设计资源客户端。
 * [POS]: design-provider 与 runtime、hub 之间的唯一网络出口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { runtimeDesignResourcesUrl, type DesignResourcesConfig, type DesignShortToken, type RuntimeEndpoint } from '@monkeyai/protocol'
import type { RuntimeRequest } from '../layers.ts'
import { createResourceClient, type DesignResourceClient, type ResourceTransport } from './resource-client.ts'
import { createDesignFetchTrace, type DesignFetch } from './design-fetch.ts'
import { signRespubToken, type DesignDebugConfig } from '../config.ts'

export interface DesignTransportOptions {
  /** 经能力连接向 runtime 发 ACP 请求 */
  request: RuntimeRequest
  /** runtime 本机 HTTP 面；未连接时返回 null */
  endpoint(): RuntimeEndpoint | null
  fetch?: typeof globalThis.fetch
  /** 非生产调试：直接用本地 secret 访问线上 respub，绕过服务端 config/token */
  debug?: DesignDebugConfig | null
  /** development 构建：为每次设计资源请求输出一行 start/end 日志 */
  development?: boolean
  /** 日志出口；缺省写 stderr */
  log?(line: string): void
  /** 状态类诊断（缓存命中、失效）；缺省写 stderr */
  note?(line: string): void
}

/** 建传输；config 与 token 走 ACP，本地 JSON/ZIP 走 runtime 桥接，hub 直连。 */
export function createDesignTransport(options: DesignTransportOptions): ResourceTransport {
  const baseFetch: DesignFetch = options.fetch ?? globalThis.fetch
  const log = options.log ?? ((line: string) => process.stderr.write(`[design-fetch] ${line}\n`))
  // 只有 development 构建才包一层；生产直接透传，零额外开销。
  const fetcher: DesignFetch = options.development ? createDesignFetchTrace(baseFetch, { log }) : baseFetch
  const debug = options.debug ?? null
  const note = options.note ?? ((line: string) => process.stderr.write(`[design] ${line}\n`))

  // config 与 token 只缓存在进程内存：config 端点抖动时仍能用缓存连上它指定的 hub。
  // 只有 hub 明确回 401/403 才作废，避免把权限问题掩盖成"继续用旧配置"。
  const cache: { config: DesignResourcesConfig | null; tokens: Map<string, { token: string; expiresAt: number }> } = { config: null, tokens: new Map() }
  const invalidate = (reason: string) => {
    if (!cache.config && cache.tokens.size === 0) return
    cache.config = null
    cache.tokens.clear()
    note(`design resource cache cleared: ${reason}`)
  }
  const TOKEN_SKEW_MS = 30_000

  const debugConfig = async (): Promise<DesignResourcesConfig> => {
    // 调试只替换 respub：本地 base 与快照仍用服务端配置；取不到配置时按不可用处理。
    let server: DesignResourcesConfig | null = null
    try {
      server = await options.request<DesignResourcesConfig>(M.designResourcesConfig.name, {})
    } catch {
      server = null
    }
    const baseUrl = debug!.baseUrl
    const { token } = signRespubToken(debug!)
    const snapshot = await fetcher(new URL('catalog/snapshot', baseUrl + '/').href, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    if (!snapshot.ok) throw new Error(`debug respub snapshot failed: HTTP ${snapshot.status}`)
    const body: unknown = await snapshot.json().catch(() => null)
    const data = body && typeof body === 'object' && 'data' in body ? (body as { data?: unknown }).data : body
    const publisherId = data && typeof data === 'object' && typeof (data as { publisher_id?: unknown }).publisher_id === 'string' ? (data as { publisher_id: string }).publisher_id : ''
    if (!publisherId) throw new Error('debug respub snapshot is missing publisher_id')
    return {
      schema_version: 1,
      publisher_id: publisherId,
      respub: { base_url: baseUrl },
      monkeyai: server?.monkeyai ?? { base_url: '', available: false, snapshot: null },
    }
  }
  const requestConfig = async (): Promise<DesignResourcesConfig> => {
    try {
      const value = await options.request<DesignResourcesConfig>(M.designResourcesConfig.name, {})
      cache.config = value
      return value
    } catch (error) {
      // 端点不可达时用缓存配置继续；缓存里没有就照原样失败。
      if (!cache.config) throw error
      note(`design resources config unavailable, using cached config: ${messageOf(error)}`)
      return cache.config
    }
  }

  const requestToken = async (target: 'respub' | 'monkeyai-media', refresh: boolean): Promise<DesignShortToken> => {
    const cached = cache.tokens.get(target)
    if (cached && !refresh && cached.expiresAt - Date.now() > TOKEN_SKEW_MS) {
      return { token: cached.token, expires_at: new Date(cached.expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z') }
    }
    try {
      const value = await options.request<DesignShortToken>(M.designResourcesToken.name, { target, ...(refresh ? { refresh: true } : {}) })
      const expiresAt = Date.parse(value.expires_at)
      if (Number.isFinite(expiresAt)) cache.tokens.set(target, { token: value.token, expiresAt })
      return value
    } catch (error) {
      if (!cached) throw error
      note(`design resources token unavailable, using cached ${target} token: ${messageOf(error)}`)
      return { token: cached.token, expires_at: new Date(cached.expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z') }
    }
  }

  return {
    config: () => debug ? debugConfig() : requestConfig(),
    token: (target, refresh) => debug && target === 'respub'
      ? Promise.resolve(signRespubToken(debug))
      : requestToken(target, refresh ?? false),
    async monkeyAI(path, init) {
      const endpoint = options.endpoint()
      if (!endpoint) throw new Error('runtime endpoint unavailable')
      const query = path.includes('?') ? path.slice(path.indexOf('?')) : ''
      const suffix = path.split('?')[0] ?? path
      const url = runtimeDesignResourcesUrl(endpoint, suffix, query)
      const headers = new Headers(init?.headers)
      headers.set('Authorization', `Bearer ${endpoint.token}`)
      return fetcher(url, { ...init, headers })
    },
    async remote(url, init) {
      const response = await fetcher(url, init)
      // hub 认不出凭据或拒绝访问：缓存配置与 token 一并作废，下次重新问 config 端点。
      if (response.status === 401 || response.status === 403) invalidate(`hub HTTP ${response.status}`)
      return response
    },
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createDesignResourceClient(options: DesignTransportOptions): DesignResourceClient {
  return createResourceClient(createDesignTransport(options))
}
