/**
 * [INPUT]: 依赖 ACP 请求通道、runtime 本机 HTTP 面与协议方法表。
 * [OUTPUT]: 提供 config/token/本机桥接/hub 四种传输，组装设计资源客户端；签发被拒时清除旧凭据，暂时故障时可复用有效 token。
 * [POS]: design-provider 与 runtime、hub 之间的唯一网络出口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { runtimeDesignResourcesUrl, type DesignResourcesConfig, type DesignShortToken, type RuntimeEndpoint } from '@monkeyai/protocol'
import type { RuntimeRequest } from '../layers.ts'
import { createResourceClient, type DesignResourceClient, type ResourceTransport } from './resource-client.ts'
import { createDesignFetchTrace, type DesignFetch } from './design-fetch.ts'
import { signRespubToken, type DesignDebugConfig } from '../config.ts'
import { isDesignAccessDenied } from './resource-errors.ts'
import { errorDetail } from '../errors.ts'

export interface DesignTransportOptions {
  /** 经能力连接向 runtime 发 ACP 请求 */
  request: RuntimeRequest
  /** runtime 本机 HTTP 面；未连接时返回 null */
  endpoint(): RuntimeEndpoint | null
  fetch?: typeof globalThis.fetch
  /** 非生产调试：直接用本地 secret 访问线上 respub，绕过服务端 config/token */
  debug?: DesignDebugConfig | null
  /** development 构建：仅记录设计资源请求失败或至少 1 秒的响应 */
  development?: boolean
  /** 日志出口；缺省写 stderr */
  log?(line: string): void
  /** 状态类诊断（签发、失效与失败）；缺省写 stderr */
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
  // 每次作废都推进代次：切换账号时仍在途的旧身份请求回来后不能再写进缓存。
  let generation = 0
  const invalidate = (reason: string) => {
    generation += 1
    if (!cache.config && cache.tokens.size === 0) return
    cache.config = null
    cache.tokens.clear()
    note(`design resource cache cleared: ${reason}`)
  }
  const TOKEN_SKEW_MS = 30_000

  const requestConfig = async (): Promise<DesignResourcesConfig> => {
    const started = generation
    try {
      const value = await options.request<DesignResourcesConfig>(M.designResourcesConfig.name, {})
      // 期间换了账号：这份配置属于旧身份，丢弃即可，下一次重新读取。
      if (generation === started) cache.config = value
      return value
    } catch (error) {
      // 端点不可达时用缓存配置继续；缓存里没有就照原样失败。
      if (generation !== started) throw error
      if (isDesignAccessDenied(error)) {
        invalidate('config access denied')
        throw error
      }
      if (!cache.config) throw error
      note(`design resources config unavailable, using cached config: ${errorDetail(error)}`)
      return cache.config
    }
  }

  const requestToken = async (target: 'respub' | 'monkeyai-media', refresh: boolean): Promise<DesignShortToken> => {
    const cached = cache.tokens.get(target)
    if (cached && !refresh && cached.expiresAt - Date.now() > TOKEN_SKEW_MS) {
      return { token: cached.token, expires_at: new Date(cached.expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z') }
    }
    note(`design resources token ${target} request started (${refresh ? 'forced refresh' : cached ? 'expiring soon' : 'cache miss'})`)
    const started = Date.now()
    const startedGeneration = generation
    try {
      const value = await options.request<DesignShortToken>(M.designResourcesToken.name, { target, ...(refresh ? { refresh: true } : {}) })
      const expiresAt = Date.parse(value.expires_at)
      // 期间换了账号：旧身份签发的 token 不能进缓存，调用方这次照常拿到它也无妨。
      if (generation === startedGeneration && Number.isFinite(expiresAt)) cache.tokens.set(target, { token: value.token, expiresAt })
      note(`design resources token ${target} issued in ${Date.now() - started}ms, expires_at=${value.expires_at}`)
      return value
    } catch (error) {
      // ACP 的报错文案是固定的 "Invalid request"，真正的原因码在 data.reason 里。
      const reason = errorDetail(error)
      // 期间换了账号：旧 token 属于上一个身份，不能再拿来兜底。
      if (generation !== startedGeneration) {
        note(`design resources token ${target} request failed after ${Date.now() - started}ms: ${reason} (credentials changed)`)
        throw error
      }
      if (isDesignAccessDenied(error)) {
        invalidate('token access denied')
        note(`design resources token ${target} request failed after ${Date.now() - started}ms: ${reason}`)
        throw error
      }
      // 旧 token 已过期就不能再拿来用：宁可失败，也不要发一个注定 401 的请求。
      if (!cached || cached.expiresAt <= Date.now()) {
        note(`design resources token ${target} request failed after ${Date.now() - started}ms: ${reason}`)
        throw error
      }
      note(`design resources token ${target} unavailable, using cached token (expires in ${remaining(cached.expiresAt)}): ${reason}`)
      return { token: cached.token, expires_at: new Date(cached.expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z') }
    }
  }

  return {
    // 账号或凭据切换：旧 token 属于上一个身份，必须重新签发。
    reset: () => invalidate('credentials changed'),
    // config 只在云端探测失败时才需要：此时才向服务端要本地 base 与快照身份。
    config: () => requestConfig(),
    token: (target, refresh) => {
      if (!(debug && target === 'respub')) return requestToken(target, refresh ?? false)
      // 调试模式的 token 在本地签发，不经过服务端；同样只记事件，不记 secret。
      const signed = signRespubToken(debug)
      note(`design resources token ${target} signed locally (debug), expires_at=${signed.expires_at}`)
      return Promise.resolve(signed)
    },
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
      // hub 认不出凭据或拒绝访问：作废缓存的 token（与 config），下一次重新签发并探测。
      if (response.status === 401 || response.status === 403) invalidate(`hub HTTP ${response.status}`)
      return response
    },
  }
}

/** 剩余有效期的粗粒度描述，只用于诊断日志。 */
function remaining(expiresAt: number): string {
  return `${Math.max(0, Math.round((expiresAt - Date.now()) / 1000))}s`
}

export function createDesignResourceClient(options: DesignTransportOptions): DesignResourceClient {
  return createResourceClient(createDesignTransport(options), {
    // debug 可覆盖云端 base 便于联调其它部署；生产用内置常量。
    ...(options.debug ? { respubBaseUrl: options.debug.baseUrl } : {}),
    note: options.note ?? ((line: string) => process.stderr.write(`[design] ${line}\n`)),
  })
}
