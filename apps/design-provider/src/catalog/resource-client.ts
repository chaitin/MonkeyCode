/**
 * [INPUT]: 依赖协议类型与显式注入的传输（config/token/本机桥接/hub）。
 * [OUTPUT]: 提供三源（respub、monkeyai、ohmyinspire）快照、列表、详情、下载、媒体与 taxonomy；respub 探测失败后按退避自动重试。风格静图支持无扩展名地址；所有来源的系统列表按快照缓存补全详情或资源包 metadata.json 中的色板与分类。
 * [POS]: design-provider 的远程资源客户端；网络与身份全部由调用方注入，不读全局配置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createHash } from 'node:crypto'
import { readZipAsync } from '../task/zip.ts'
import { DEFAULT_OHMYINSPIRE_BASE_URL, DEFAULT_RESPUB_BASE_URL } from '../config.ts'
import { errorDetail } from '../errors.ts'
import type {
  DesignCatalogItem, DesignFileRef, DesignResourceKind, DesignResourceRef, DesignResourceSnapshot,
  DesignResourcesConfig, DesignShortToken, DesignSourceKind, DesignTaxonomy, DesignTaxonomyTerm,
} from '@monkeyai/protocol'

/** 匿名目录没有发布者，固定值只用于物化目录名与清单，不参与校验。 */
const ANONYMOUS_PUBLISHER = 'ohmyinspire'
const DIGEST = /^sha256:[a-f0-9]{64}$/
const BARE_DIGEST = /^[a-f0-9]{64}$/
const REVISION = /^[a-f0-9]{64}$/
/** 匿名公开目录的快照身份，直接作为 ref.version 使用。 */
const ASSET_SNAPSHOT = /^asset-snapshot:[a-f0-9]{64}$/
/** 匿名目录的封面图放在对象存储上，既不在 API base 下也不是我们自己的 origin。 */
const ANONYMOUS_MEDIA_HOSTS = new Set(['storage.baizhi.cloud'])
const LIST_TIMEOUT = 20_000
const ZIP_TIMEOUT = 60_000
const MEDIA_TIMEOUT = 15_000
/** 云端探测失败后的退避重试：2s、4s、8s……最长一分钟，成功前持续重试。 */
const RESPUB_RETRY_BASE_MS = 2_000
const RESPUB_RETRY_MAX_MS = 60_000

export type DesignResourceErrorCode =
  | 'invalid_argument' | 'unauthorized' | 'forbidden' | 'snapshot_not_found' | 'resource_not_found'
  | 'resource_version_mismatch' | 'unavailable' | 'invalid_response'

export class DesignResourceError extends Error {
  readonly code: DesignResourceErrorCode
  readonly status: number

  constructor(code: DesignResourceErrorCode, status: number, message?: string) {
    super(message ?? code)
    this.name = 'DesignResourceError'
    this.code = code
    this.status = status
  }
}

/** 由 runtime/provider 提供；测试替换这份实现即可离线跑通。 */
import type { DesignFetchInit } from './design-fetch.ts'

export interface ResourceTransport {
  config(): Promise<DesignResourcesConfig>
  token(target: 'respub' | 'monkeyai-media', refresh?: boolean): Promise<DesignShortToken>
  /** 本地 JSON/ZIP：经 runtime 桥接，相对路径以 / 开头；OAuth 由 runtime 注入 */
  monkeyAI(path: string, init?: DesignFetchInit): Promise<Response>
  /** hub 请求：完整 URL；Authorization 由本客户端加 */
  remote(url: string, init?: DesignFetchInit): Promise<Response>
  /** 账号或凭据切换：丢弃进程内存里的 config 与 token 缓存；实现可省略 */
  reset?(): void
}

export interface ListParams {
  page?: number
  pageSize?: number
  q?: string
  mode?: string
  category?: string
  templateKind?: 'bundle' | 'prompt'
  context?: string
  variant?: string
  recommended?: boolean
}

export interface DesignResourceClient {
  snapshot(source: DesignSourceKind): Promise<DesignResourceSnapshot>
  list(source: DesignSourceKind, kind: DesignResourceKind, params?: ListParams): Promise<DesignCatalogItem[]>
  /** 带 digest 时校验内容摘要；不带时只返回详情 */
  detail(source: DesignSourceKind, kind: DesignResourceKind, id: string, digest?: string): Promise<DesignCatalogItem>
  /** ZIP 字节与容器 ETag；调用方负责大小与逐文件校验 */
  download(source: DesignSourceKind, ref: DesignResourceRef, signal?: AbortSignal): Promise<{ bytes: ArrayBuffer; etag?: string }>
  /** 带短期 token 的完整媒体地址；token 只出现在 URL 里，不写日志 */
  media(source: DesignSourceKind, ref: DesignResourceRef, path: string, refresh?: boolean): Promise<{ url: string; expiresAt: string }>
  taxonomy(source: DesignSourceKind): Promise<DesignTaxonomy>
  /** 给服务端已生成的媒体地址补一个短期 token；只接受已配置来源下的地址 */
  mediaUrl(url: string, refresh?: boolean): Promise<{ url: string; expiresAt: string }>
  /** 媒体地址是否位于某个已配置来源的 base 之下 */
  isTrustedUrl(url: string): Promise<boolean>
  /** 哪些来源当前真正可用；都不可用时调用方应直接提示，而不是发请求 */
  available(): Promise<{ respub: boolean; monkeyai: boolean; ohmyinspire?: boolean; bundled?: boolean }>
  /** 账号或凭据切换：丢弃 config、快照与探测结论，下次请求用新身份重新获取；实现可省略 */
  reset?(): void
}

/** 没有任何可用来源时统一用这个原因码；界面据此提示「未配置可用设计资源服务器」。 */
export const DESIGN_NOT_CONFIGURED = 'design_not_configured'

function notConfigured(): DesignResourceError {
  return new DesignResourceError('unavailable', 0, DESIGN_NOT_CONFIGURED)
}

export interface ResourceClientOptions {
  /**
   * 云端 respub 的完整 base。默认使用内置常量，不读服务端 config 的 respub 字段；
   * 只有显式传入（debug 联调）才覆盖。
   */
  respubBaseUrl?: string
  /** 匿名公开目录的完整 base；缺省用内置常量，测试可覆盖 */
  ohmyinspireBaseUrl?: string
  /** 云端不可用、改走服务端目录时的诊断出口；缺省不输出 */
  note?(line: string): void
  /** 测试注入的时钟；缺省用 Date.now */
  now?(): number
}

/**
 * 云端探测失败是否改用服务端目录：网络、超时、5xx、404、401/403 与非 JSON 都算。
 * 这里的 401/403 是 hub 不认这把 token（通常是自建服务端或换了部署），不是用户没登录；
 * 但签发 token 这一步返回的 unauthorized/forbidden 属于账号问题，必须上抛，不能掩盖成"本地也没资源"。
 */
function canUseServerCatalog(error: unknown): boolean {
  if (error instanceof DesignResourceError) return true
  // ACP 的报错文案固定是 "Invalid request"，真正的码在 data.reason 里，必须走 errorDetail。
  return !/design_unauthorized|design_forbidden|unauthorized|forbidden/i.test(errorDetail(error))
}

/**
 * 取 token 这一步失败。签不出来可能是未登录，也可能是服务端缺签发配置（design_unavailable），
 * 两种都意味着这一轮拿不到 hub 凭据，必须与「hub 拒绝凭据」区别对待才能触发匿名目录。
 */
class TokenUnavailable extends Error {
  readonly original: unknown

  constructor(original: unknown) {
    super('design_token_unavailable')
    this.name = 'TokenUnavailable'
    this.original = original
  }
}

/** 凭据类失败：token 签不出来，或 hub 明确不认这把 token。只有这类失败才转匿名公开目录。 */
function isCredentialFailure(error: unknown): boolean {
  if (error instanceof TokenUnavailable) return true
  if (error instanceof DesignResourceError) return error.code === 'unauthorized' || error.code === 'forbidden'
  return !canUseServerCatalog(error)
}

export function createResourceClient(transport: ResourceTransport, options: ResourceClientOptions = {}): DesignResourceClient {
  // config 惰性加载：云端可用时完全不请求它。
  let config: DesignResourcesConfig | null = null
  const snapshots = new Map<DesignSourceKind, DesignResourceSnapshot>()
  const systemDisplays = new Map<string, Promise<Pick<DesignCatalogItem, 'category' | 'colors' | 'capabilities'>>>()
  const respubBase = options.respubBaseUrl ? normalizeBase(options.respubBaseUrl) : DEFAULT_RESPUB_BASE_URL
  const ohmyinspireBase = options.ohmyinspireBaseUrl ? normalizeBase(options.ohmyinspireBaseUrl) : DEFAULT_OHMYINSPIRE_BASE_URL
  const now = options.now ?? Date.now
  /** 云端探测结论；'ok' 之后不再探测，'unavailable' 期间按退避继续重试。 */
  let respubProbe: 'ok' | 'unavailable' | undefined
  /** 下一次允许重新探测云端的时间；直接调用 ensureSnapshot 的路径仍按探测结论短路。 */
  let respubRetryAt = 0
  let respubFailures = 0
  /** 匿名目录探测结论；只在 hub 凭据不可用时才会用到，失败后同样退避。 */
  let anonymousProbe: 'ok' | 'unavailable' | undefined
  let anonymousRetryAt = 0
  let anonymousFailures = 0
  /** 账号切换代次：作废期间在途请求的结果，避免旧身份的 config 或快照回填缓存。 */
  let generation = 0

  const currentConfig = async (refresh = false): Promise<DesignResourcesConfig> => {
    if (config && !refresh) return config
    const started = generation
    const value = await transport.config()
    if (generation === started) config = value
    return value
  }

  /** 来源是否可用：云端看探测结论；匿名源看自己的探测结论；本地需要快照已导入。 */
  const usable = (value: DesignResourcesConfig, source: DesignSourceKind): boolean => source === 'respub'
    ? respubProbe !== 'unavailable'
    : source === 'ohmyinspire'
      ? anonymousProbe !== 'unavailable'
      : Boolean(value.monkeyai.base_url && value.monkeyai.available && value.monkeyai.snapshot)

  const base = async (source: DesignSourceKind): Promise<string> => {
    if (source === 'respub') {
      if (respubProbe === 'unavailable') throw notConfigured()
      return respubBase
    }
    if (source === 'ohmyinspire') return ohmyinspireBase
    const value = await currentConfig()
    if (!usable(value, source)) throw notConfigured()
    return normalizeBase(value.monkeyai.base_url)
  }

  const publisher = async (source: DesignSourceKind): Promise<string> => {
    // 匿名目录没有发布者概念，只有服务端快照需要与 config 声明的那一份核对。
    if (source !== 'monkeyai') throw new DesignResourceError('invalid_response', 0, '云端发布者来自快照响应')
    const value = await currentConfig()
    const id = value.monkeyai.snapshot?.publisher_id
    if (!id) throw new DesignResourceError('unavailable', 0, '设计资源配置缺少发布者')
    return id
  }

  // 单次用户操作最多刷新一次 token：401 时强制刷新后重试一次，仍失败直接抛出。
  const request = async (source: DesignSourceKind, path: string, query: URLSearchParams, signal?: AbortSignal): Promise<Response> => {
    const search = query.toString()
    const suffix = search ? `${path}?${search}` : path
    if (source === 'monkeyai') {
      return transport.monkeyAI(suffix, { signal, headers: { Accept: 'application/json' }, redirect: 'error', attempt: 1 })
    }
    // 匿名目录完全不带凭据：既不取 token，也不重试 401，避免把公共目录的限流当成登录问题。
    if (source === 'ohmyinspire') {
      return transport.remote(joinBase(await base(source), suffix), { signal, headers: { Accept: 'application/json' }, redirect: 'error', attempt: 1 })
    }
    const target = joinBase(await base('respub'), suffix)
    const send = async (refresh: boolean) => {
      // 取 token 与发请求分开归类：token 拿不到要转匿名目录，hub 拒绝凭据才另外判。
      let token: string
      try {
        ({ token } = await transport.token('respub', refresh))
      } catch (error) {
        throw new TokenUnavailable(error)
      }
      return transport.remote(target, { signal, headers: { Accept: 'application/json', Authorization: `Bearer ${token}` }, redirect: 'error', attempt: refresh ? 2 : 1 })
    }
    let response = await send(false)
    if (response.status === 401) {
      response.body?.cancel().catch(() => undefined)
      response = await send(true)
    }
    return response
  }

  const json = async (source: DesignSourceKind, path: string, query: URLSearchParams): Promise<Record<string, unknown>> => {
    const response = await request(source, path, query, AbortSignal.timeout(LIST_TIMEOUT))
    const failure = await responseError(response)
    if (failure) throw failure
    const type = response.headers.get('content-type') ?? ''
    if (!type.toLowerCase().includes('application/json')) throw new DesignResourceError('invalid_response', response.status, '设计资源返回了非 JSON 内容')
    const payload: unknown = await response.json().catch(() => null)
    if (!isRecord(payload)) throw new DesignResourceError('invalid_response', response.status, '设计资源响应格式异常')
    if (payload.code !== undefined && payload.code !== 0 && payload.code !== '0') {
      throw new DesignResourceError('invalid_response', response.status, typeof payload.message === 'string' ? payload.message : undefined)
    }
    return isRecord(payload.data) ? payload.data : payload
  }

  const ensureSnapshot = async (source: DesignSourceKind): Promise<DesignResourceSnapshot> => {
    const cached = snapshots.get(source)
    if (cached) return cached
    const started = generation
    // 先确认来源可用，避免对不可用来源发请求（例如本机桥接直接回 503）。
    await base(source)
    // 匿名目录没有 /catalog/snapshot：身份只能从任意列表响应的 asset_snapshot_id 反推。
    if (source === 'ohmyinspire') {
      const page = await json(source, '/catalog/templates', new URLSearchParams({ page: '1', page_size: '1' }))
      const assetSnapshotId = requiredString(page.asset_snapshot_id)
      if (!ASSET_SNAPSHOT.test(assetSnapshotId)) throw new DesignResourceError('invalid_response', 200, '设计资源快照标识非法')
      const anonymous: DesignResourceSnapshot = {
        source: { kind: source, baseUrl: ohmyinspireBase, publisherId: ANONYMOUS_PUBLISHER },
        assetSnapshotId,
        schemaVersion: 1,
        digestSchema: 'design-content-v1',
      }
      if (generation === started) snapshots.set(source, anonymous)
      return anonymous
    }
    const data = await json(source, '/catalog/snapshot', new URLSearchParams())
    const publisherId = requiredString(data.publisher_id)
    // 云端发布者以快照响应为准；本地必须是 config 声明的那一份。
    if (source === 'monkeyai') {
      const expected = await publisher(source)
      if (publisherId !== expected) throw new DesignResourceError('resource_version_mismatch', 409, '设计资源发布者与配置不一致')
    }
    if (data.schema_version !== 1 || data.digest_schema !== 'design-content-v1') throw new DesignResourceError('invalid_response', 200, '设计资源快照版本不支持')
    const revision = typeof data.revision === 'string' ? data.revision : ''
    const releaseId = typeof data.release_id === 'string' ? data.release_id : ''
    if (source === 'respub' && !REVISION.test(revision)) throw new DesignResourceError('invalid_response', 200, '设计资源快照 revision 非法')
    if (source === 'monkeyai' && !releaseId) throw new DesignResourceError('invalid_response', 200, '设计资源快照缺少 release_id')
    const snapshot: DesignResourceSnapshot = {
      source: { kind: source, baseUrl: await base(source), publisherId },
      ...(revision ? { revision } : {}),
      ...(releaseId ? { releaseId } : {}),
      schemaVersion: 1,
      digestSchema: 'design-content-v1',
    }
    if (generation === started) snapshots.set(source, snapshot)
    return snapshot
  }

  const snapshotParameter = snapshotParameterOf

  const commonQuery = async (source: DesignSourceKind): Promise<URLSearchParams> => {
    // 匿名目录是公开只读目录：没有 snapshot/publisher 参数，带上会被服务端忽略，不如不发。
    if (source === 'ohmyinspire') return new URLSearchParams()
    const snapshot = await ensureSnapshot(source)
    return new URLSearchParams({ snapshot: snapshotParameter(snapshot), publisher_id: snapshot.source.publisherId })
  }

  // 只允许 respub → 本地：两端 publisher 必须一致，资源摘要由调用方继续校验。
  const alternate = async (source: DesignSourceKind): Promise<DesignSourceKind | null> => {
    if (source !== 'respub') return null
    try {
      const value = await currentConfig()
      return value.monkeyai.available && value.monkeyai.snapshot ? 'monkeyai' : null
    } catch {
      return null
    }
  }

  /** 探测匿名公开目录：只有 hub 凭据不可用时才会走到这里。 */
  const probeAnonymous = async (): Promise<boolean> => {
    if (anonymousProbe === 'ok') return true
    if (anonymousProbe === 'unavailable' && now() < anonymousRetryAt) return false
    const started = generation
    try {
      await ensureSnapshot('ohmyinspire')
      if (generation !== started) return false
      if (anonymousFailures > 0) options.note?.(`design resources: anonymous catalog recovered after ${anonymousFailures} failure(s)`)
      anonymousProbe = 'ok'
      anonymousFailures = 0
      anonymousRetryAt = 0
      return true
    } catch (error) {
      if (generation !== started) return false
      anonymousProbe = 'unavailable'
      anonymousFailures += 1
      const delay = Math.min(RESPUB_RETRY_MAX_MS, RESPUB_RETRY_BASE_MS * 2 ** (anonymousFailures - 1))
      anonymousRetryAt = now() + delay
      options.note?.(`design resources: anonymous catalog unavailable (${errorDetail(error)}); retry in ${Math.round(delay / 1000)}s`)
      return false
    }
  }

  return {
    async snapshot(source) {
      return ensureSnapshot(source)
    },

    async list(source, kind, params = {}) {
      const started = generation
      const query = await commonQuery(source)
      if (params.page !== undefined) query.set('page', String(params.page))
      if (params.pageSize !== undefined) query.set('page_size', String(params.pageSize))
      for (const [key, value] of [['q', params.q], ['mode', params.mode], ['category', params.category], ['template_kind', params.templateKind], ['context', params.context], ['variant', params.variant]] as const) {
        if (typeof value === 'string' && value.trim()) query.set(key, value.trim())
      }
      if (params.recommended !== undefined) query.set('recommended', String(params.recommended))
      const data = await json(source, listPath(kind), query)
      const items = Array.isArray(data.items) ? data.items : []
      const snapshot = await ensureSnapshot(source)
      const result = items.map((item) => catalogItem(item, kind, snapshot))
      if (kind !== 'design-system') return result
      // 任一来源的列表都可能只有摘要；缺少展示字段时按同摘要读取详情，不以来源判断字段是否齐全。
      for (let offset = 0; offset < result.length; offset += 6) {
        await Promise.all(result.slice(offset, offset + 6).map(async (item, index) => {
          if (item.colors?.length && item.category) return
          const key = JSON.stringify([source, item.ref.publisherId, item.ref.version, item.ref.id, item.ref.digest])
          let display = systemDisplays.get(key)
          if (!display) {
            display = this.detail(source, kind, item.ref.id, item.ref.digest).then(async detail => {
              let metadata: Record<string, unknown> = {}
              // 云端导入包的详情可能只有 file_roles，分类和色板仍在包内 metadata.json。
              if ((!detail.category || !detail.colors?.length) && detail.downloadUrl) {
                const archive = await this.download(source, item.ref)
                if (archive.bytes.byteLength > 100 * 1024 * 1024) throw new DesignResourceError('invalid_response', 200, '设计系统资源包过大')
                const entries = await readZipAsync(Buffer.from(archive.bytes), { maxFiles: 500, maxBytes: 100 * 1024 * 1024 }, AbortSignal.timeout(ZIP_TIMEOUT))
                const matches = entries.filter(entry => entry.name === 'metadata.json' || entry.name === `design-system-${item.ref.id}/metadata.json`)
                if (matches.length > 1) throw new DesignResourceError('invalid_response', 200, '设计系统包含重复元数据')
                const entry = matches[0]
                if (entry) {
                  const expected = detail.files?.find(file => file.path === entry.name)
                  if (expected && (expected.size !== entry.data.length || expected.sha256 !== `sha256:${createHash('sha256').update(entry.data).digest('hex')}`)) throw new DesignResourceError('resource_version_mismatch', 409, '设计系统元数据摘要不一致')
                  const parsed: unknown = JSON.parse(entry.data.toString('utf8'))
                  if (!isRecord(parsed)) throw new DesignResourceError('invalid_response', 200, '设计系统元数据格式异常')
                  metadata = parsed
                }
              }
              return {
                ...(detail.category ? { category: detail.category } : typeof metadata.category === 'string' ? { category: metadata.category } : {}),
                ...(detail.colors?.length ? { colors: detail.colors } : Array.isArray(metadata.colors) ? { colors: metadata.colors.filter((color): color is string => typeof color === 'string') } : {}),
                ...(detail.capabilities?.length ? { capabilities: detail.capabilities } : Array.isArray(metadata.capabilities) ? { capabilities: metadata.capabilities.filter((value): value is string => typeof value === 'string') } : {}),
              }
            })
            if (generation === started) systemDisplays.set(key, display)
          }
          try {
            result[offset + index] = { ...item, ...await display }
          } catch (error) {
            if (systemDisplays.get(key) === display) systemDisplays.delete(key)
            throw error
          }
        }))
      }
      return result
    },

    async detail(source, kind, id, digest) {
      const read = async (kindSource: DesignSourceKind) => {
        const query = await commonQuery(kindSource)
        if (digest) query.set('content_digest', digest)
        const data = await json(kindSource, `${listPath(kind)}/${encodeURIComponent(id)}`, query)
        const snapshot = await ensureSnapshot(kindSource)
        const item = catalogItem(data, kind, snapshot)
        if (item.ref.id !== id) throw new DesignResourceError('resource_not_found', 404, '设计资源不存在')
        if (digest && item.ref.digest !== digest) throw new DesignResourceError('resource_version_mismatch', 409, '设计资源内容已变化')
        return item
      }
      try {
        return await read(source)
      } catch (error) {
        // 网络失败、超时、5xx 才回退；401/403/404/409 不切换来源。
        if (!(error instanceof DesignResourceError) || error.code !== 'unavailable') throw error
        const next = await alternate(source)
        if (!next) throw error
        return read(next)
      }
    },

    async download(source, ref, signal) {
      const detail = await this.detail(source, ref.kind, ref.id, ref.digest)
      const url = detail.downloadUrl
      if (!url) throw new DesignResourceError('resource_not_found', 404, '所选资源没有可下载的资源包')
      const timeout = AbortSignal.timeout(ZIP_TIMEOUT)
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
      // 详情可能已回退到本地，下载地址必须按它实际的来源解析（快照参数与当前来源不一致即为回退）。
      const detailSource: DesignSourceKind = detail.ref.version === snapshotParameter(await ensureSnapshot(source)) ? source : 'monkeyai'
      let response: Response
      if (detailSource === 'monkeyai') {
        const relative = relativeToBase(await base('monkeyai'), url)
        response = await transport.monkeyAI(relative, { signal: combined, redirect: 'error', attempt: 1 })
      } else if (detailSource === 'ohmyinspire') {
        // 匿名目录的下载地址是站点根相对路径，按 origin 校验，不需要任何凭据。
        response = await transport.remote(trustedOrigin(url, await base('ohmyinspire')), { signal: combined, redirect: 'error', attempt: 1 })
      } else {
        const target = trustedUrl(url, await base('respub'))
        const { token } = await transport.token('respub', false)
        response = await transport.remote(target, { signal: combined, headers: { Authorization: `Bearer ${token}` }, redirect: 'error', attempt: 1 })
      }
      const failure = await responseError(response)
      if (failure) throw failure
      const type = response.headers.get('content-type') ?? ''
      if (type && !type.includes('zip') && !type.includes('octet-stream')) throw new DesignResourceError('invalid_response', response.status, '设计资源下载不是 ZIP')
      const etag = response.headers.get('etag')?.replace(/^"|"$/g, '') ?? undefined
      return { bytes: await response.arrayBuffer(), ...(etag ? { etag } : {}) }
    },

    async media(source, ref, path, refresh = false) {
      // 匿名目录没有媒体端点，图片地址就在站点根下；也没有短期 token 可发。
      if (source === 'ohmyinspire') return { url: resolveAnonymousUrl(path, await base(source)), expiresAt: '' }
      const segment = ref.kind === 'style' ? 'style-assets' : 'previews'
      const snapshot = await ensureSnapshot(source)
      const suffix = `/catalog/${segment}/${encodeURIComponent(ref.id)}/${path.split('/').map(encodeURIComponent).join('/')}`
      const url = new URL(joinBase(await base(source), suffix))
      url.searchParams.set('snapshot', snapshotParameter(snapshot))
      url.searchParams.set('publisher_id', snapshot.source.publisherId)
      url.searchParams.set('content_digest', ref.digest)
      const target = source === 'respub' ? 'respub' : 'monkeyai-media'
      const { token, expires_at } = await transport.token(target, refresh)
      url.searchParams.set('token', token)
      return { url: url.href, expiresAt: expires_at }
    },

    async mediaUrl(value, refresh = false) {
      // 云端地址来自内置 base；本地地址需要 config，取不到就只试云端。
      const config = await currentConfig().catch(() => null)
      // 匿名目录的图片不需要 token：站点内地址按 origin 放行，封面图在对象存储上。
      if (anonymousProbe !== 'unavailable') {
        try {
          return { url: trustedOrigin(value, ohmyinspireBase), expiresAt: '' }
        } catch { /* 不在匿名目录 origin 下，继续试其他来源 */ }
        if (isAnonymousMediaHost(value)) return { url: value, expiresAt: '' }
      }
      const sources: { base?: string | undefined; target: 'respub' | 'monkeyai-media' }[] = [
        { base: respubBase, target: 'respub' },
        { base: config?.monkeyai.base_url, target: 'monkeyai-media' },
      ]
      for (const candidate of sources) {
        if (!candidate.base) continue
        try {
          trustedUrl(value, normalizeBase(candidate.base))
        } catch { continue }
        const { token, expires_at } = await transport.token(candidate.target, refresh)
        const url = new URL(value)
        url.searchParams.set('token', token)
        return { url: url.href, expiresAt: expires_at }
      }
      throw new DesignResourceError('invalid_argument', 0, '媒体地址不在配置的来源下')
    },

    async available() {
      // 顺序固定：先拿服务端签发的 token 试内置 hub；hub 用不了才读 config 走服务端目录。
      if (respubProbe === 'ok') return { respub: true, monkeyai: false }
      // 探测失败后按指数退避重试，最长 60 秒；旧实现把失败钉死在进程生命周期里，
      // 服务端恢复后也只能重启客户端。冷却期内直接复用上一次的结论。
      // 账号在探测途中切换时重新循环：这次结论属于旧身份，不能写回退避状态。
      while (respubProbe === undefined || now() >= respubRetryAt) {
        // ensureSnapshot 会先看 respubProbe，重试前必须暂时放回未探测状态。
        respubProbe = undefined
        const started = generation
        try {
          await ensureSnapshot('respub')
          if (generation !== started) continue
          respubProbe = 'ok'
          if (respubFailures > 0) options.note?.(`design resources: respub probe recovered after ${respubFailures} failure(s)`)
          respubFailures = 0
          respubRetryAt = 0
          return { respub: true, monkeyai: false }
        } catch (error) {
          if (generation !== started) continue
          // TokenUnavailable 只是把「取 token 失败」标出来，对外的原因码仍是原始错误。
          const failure = error instanceof TokenUnavailable ? error.original : error
          const credential = isCredentialFailure(error)
          respubProbe = 'unavailable'
          respubFailures += 1
          const delay = Math.min(RESPUB_RETRY_MAX_MS, RESPUB_RETRY_BASE_MS * 2 ** (respubFailures - 1))
          respubRetryAt = now() + delay
          options.note?.(`design resources: respub unavailable (${errorDetail(failure)}), ${credential ? 'trying the anonymous public catalog' : 'using server catalog'}; retry in ${Math.round(delay / 1000)}s`)
          // 只有拿不到 hub 凭据才转匿名公开目录；网络、超时、5xx 与快照格式问题维持原顺序，直接回服务端快照。
          if (!credential) {
            if (!canUseServerCatalog(failure)) throw failure
            continue
          }
          if (await probeAnonymous()) return { respub: false, ohmyinspire: true, monkeyai: false }
          // 匿名目录也不可用时，账号问题仍要原样上抛，否则交给服务端目录。
          if (!canUseServerCatalog(failure)) throw failure
        }
      }
      // 冷却期复用上次结论：hub 因凭据问题不可用但匿名目录可用时，仍然要报出匿名源。
      if (anonymousProbe === 'ok') return { respub: false, ohmyinspire: true, monkeyai: false }
      try {
        const value = await currentConfig()
        return { respub: false, monkeyai: usable(value, 'monkeyai') }
      } catch {
        return { respub: false, monkeyai: false }
      }
    },

    async isTrustedUrl(value) {
      const config = await currentConfig().catch(() => null)
      const bases = [respubBase, config?.monkeyai.base_url].filter((item): item is string => typeof item === 'string' && item.length > 0)
      for (const candidate of bases) {
        try {
          trustedUrl(value, normalizeBase(candidate))
          return true
        } catch { /* 继续尝试下一个来源 */ }
      }
      // 匿名目录的预览图在站点根与对象存储上，两种情况都只校验 origin，不放开其他路径。
      if (anonymousProbe !== 'unavailable') {
        try {
          trustedOrigin(value, ohmyinspireBase)
          return true
        } catch { /* 不是匿名目录地址 */ }
        if (isAnonymousMediaHost(value)) return true
      }
      return false
    },

    async taxonomy(source) {
      // 匿名目录的 taxonomy 是另一套 primary/secondary 结构；本次不写适配，直接返回空词表。
      if (source === 'ohmyinspire') return { modes: [], categories: [], mode_categories: [], resource_categories: [] }
      const data = await json(source, '/catalog/taxonomy', await commonQuery(source))
      return {
        modes: taxonomyTerms(data.modes),
        categories: taxonomyTerms(data.categories),
        mode_categories: pairs(data.mode_categories, 'mode_id', 'category_id') as DesignTaxonomy['mode_categories'],
        resource_categories: pairs(data.resource_categories, 'kind', 'id', 'mode_id', 'category_id') as DesignTaxonomy['resource_categories'],
      }
    },

    reset() {
      // 换账号后旧 token 未必立即过期，继续用会读到上一个账号的目录：
      // 这里连同探测结论、退避状态与快照一起清掉，下一次取源重新签发并重新探测。
      // 代次让仍在途的旧身份请求回来后不再写回缓存。
      generation += 1
      const hadState = config !== null || snapshots.size > 0 || respubProbe !== undefined || anonymousProbe !== undefined
      config = null
      snapshots.clear()
      systemDisplays.clear()
      respubProbe = undefined
      respubFailures = 0
      respubRetryAt = 0
      anonymousProbe = undefined
      anonymousFailures = 0
      anonymousRetryAt = 0
      transport.reset?.()
      if (hadState) options.note?.('design resources: caches cleared after credentials change')
    },
  }
}

function listPath(kind: DesignResourceKind): string {
  switch (kind) {
    case 'template': return '/catalog/templates'
    case 'design-system': return '/catalog/design-systems'
    case 'style': return '/catalog/styles'
    case 'direction': return '/catalog/directions'
  }
}

function normalizeBase(raw: string): string {
  const parsed = new URL(raw)
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || parsed.search || parsed.hash || !parsed.pathname || parsed.pathname === '/') {
    throw new DesignResourceError('invalid_argument', 0, '设计资源 base 非法')
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '')
}

function snapshotParameterOf(snapshot: DesignResourceSnapshot): string {
  if (snapshot.source.kind === 'respub') return `current:${snapshot.revision}`
  // 匿名目录已把上游 asset_snapshot_id 原样存进 ref.version，前后端都按它比对。
  if (snapshot.source.kind === 'ohmyinspire') return snapshot.assetSnapshotId ?? ''
  return `release:${snapshot.releaseId}`
}

function joinBase(base: string, suffix: string): string {
  return base + (suffix.startsWith('/') ? suffix : `/${suffix}`)
}

function normalizeContentDigest(value: unknown): string {
  const raw = requiredString(value).trim()
  if (DIGEST.test(raw)) return raw
  // 匿名公开目录返回裸 64 位 hex，与其他来源统一成带前缀的形态。
  const lowered = raw.toLowerCase()
  if (BARE_DIGEST.test(lowered)) return `sha256:${lowered}`
  throw new DesignResourceError('invalid_response', 200, '设计资源摘要格式非法')
}

/** 匿名目录的图片与下载地址是站点根相对路径，按 origin 解析而不是按 API base 拼。 */
function resolveAnonymousUrl(value: string, base: string): string {
  try {
    return new URL(value, new URL(base).origin + '/').href
  } catch {
    return value
  }
}

function isAnonymousMediaHost(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && ANONYMOUS_MEDIA_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

/** 只校验 origin：匿名目录的媒体挂在站点根，不受 API base 的路径前缀约束。 */
function trustedOrigin(value: string, base: string): string {
  const url = new URL(value)
  if (url.origin !== new URL(base).origin || url.username || url.password) throw new DesignResourceError('invalid_argument', 0, '设计资源地址不受信任')
  return url.href
}

function trustedUrl(value: string, base: string): string {
  const url = new URL(value)
  const parsedBase = new URL(base)
  if (url.origin !== parsedBase.origin || url.username || url.password) throw new DesignResourceError('invalid_argument', 0, '设计资源地址不受信任')
  if (!url.pathname.startsWith(parsedBase.pathname.replace(/\/+$/, '') + '/')) throw new DesignResourceError('invalid_argument', 0, '设计资源地址不在配置的 base 下')
  return url.href
}

function relativeToBase(base: string, value: string): string {
  const url = new URL(trustedUrl(value, base))
  const prefix = new URL(base).pathname.replace(/\/+$/, '')
  return url.pathname.slice(prefix.length) + url.search
}

async function responseError(response: Response): Promise<DesignResourceError | null> {
  if (response.ok) return null
  const status = response.status
  response.body?.cancel().catch(() => undefined)
  switch (status) {
    case 400: return new DesignResourceError('invalid_argument', status)
    case 401: return new DesignResourceError('unauthorized', status)
    case 403: return new DesignResourceError('forbidden', status)
    case 404: return new DesignResourceError('resource_not_found', status)
    case 409: return new DesignResourceError('resource_version_mismatch', status)
    case 416: return new DesignResourceError('invalid_argument', status)
    default: return new DesignResourceError('unavailable', status)
  }
}

function requiredString(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new DesignResourceError('invalid_response', 200, '设计资源字段缺失')
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function previewPath(value: string): string {
  return value.split(/[?#]/)[0]?.toLowerCase() ?? ''
}

function isStillImageUrl(value: string): boolean {
  return /\.(avif|bmp|gif|jpe?g|png|svg|webp)$/.test(previewPath(value))
}

function isMotionPreview(value: string | undefined, previewType: string | undefined): boolean {
  if (previewType === 'video') return true
  return value !== undefined && /\.(m4v|mov|mp4|webm)$/.test(previewPath(value))
}

/** 卡片封面必须是静图。预览视频和 html 不能塞进 img，否则案例区只剩灰底。 */
function stillPreviewUrl(rawPreview: string | undefined, poster: string | undefined, nestedUrl: string | undefined, previewType: string | undefined, kind: DesignResourceKind): string | undefined {
  const isImage = (url: string) => {
    if (isMotionPreview(url, previewType) || previewType === 'html') return false
    const extensionless = !/\.[^/]+$/.test(previewPath(url))
    return isStillImageUrl(url) || (extensionless && (kind === 'style' || previewType === 'image'))
  }
  if (rawPreview && isImage(rawPreview)) return rawPreview
  if (poster) return poster
  if (nestedUrl && isImage(nestedUrl)) return nestedUrl
  return undefined
}

function localized(value: unknown, key: string): string {
  if (!isRecord(value)) return ''
  return typeof value[key] === 'string' ? value[key] as string : ''
}

function localizedMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  return entries.length ? Object.fromEntries(entries) : undefined
}

function files(value: unknown): DesignFileRef[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' || typeof entry.size !== 'number' || typeof entry.mime !== 'string') return []
    return [{ path: entry.path, sha256: entry.sha256, size: entry.size, mime: entry.mime, ...(typeof entry.role === 'string' ? { role: entry.role } : {}) }]
  })
}

function catalogItem(value: unknown, kind: DesignResourceKind, snapshot: DesignResourceSnapshot): DesignCatalogItem {
  if (!isRecord(value)) throw new DesignResourceError('invalid_response', 200, '设计资源条目格式异常')
  const id = requiredString(value.id)
  const digest = normalizeContentDigest(value.content_digest)
  const parameter = snapshotParameterOf(snapshot)
  const assetSnapshot = value.asset_snapshot_id
  if (assetSnapshot !== undefined && assetSnapshot !== null && assetSnapshot !== parameter) {
    throw new DesignResourceError('resource_version_mismatch', 409, '设计资源快照不一致')
  }
  const ref: DesignResourceRef = { kind, id, version: parameter, digest, publisherId: snapshot.source.publisherId }
  const title = localized(value.localizedTitle, 'zh') || localized(value.localized_title, 'zh')
  const description = localized(value.localizedDescription, 'zh') || localized(value.localized_description, 'zh')
  const metadata = kind === 'design-system' && isRecord(value.metadata) ? value.metadata : {}
  const category = value.category ?? metadata.category
  const colors = value.colors ?? metadata.colors
  const capabilities = value.capabilities ?? metadata.capabilities
  const card = isRecord(value.card_preview) ? value.card_preview : undefined
  // 风格条目在匿名公开目录里用嵌套 preview.url。模板的 preview_url 经常是 mp4 或 html，静图在 card_preview.poster_url。
  const nested = isRecord(value.preview) ? value.preview : undefined
  // 匿名目录的图片与下载地址是站点根相对路径，必须先补成绝对地址，否则调用方无法信任校验。
  const absolute = (raw: string | undefined): string | undefined => raw === undefined ? undefined : snapshot.source.kind === 'ohmyinspire' ? resolveAnonymousUrl(raw, snapshot.source.baseUrl) : raw
  const rawPreview = typeof value.preview_url === 'string' ? value.preview_url : undefined
  const poster = typeof card?.poster_url === 'string' ? card.poster_url : undefined
  const nestedUrl = typeof nested?.url === 'string' ? nested.url : undefined
  const previewType = typeof nested?.type === 'string' ? nested.type : undefined
  const previewUrl = absolute(stillPreviewUrl(rawPreview, poster, nestedUrl, previewType, kind))
  const previewVideoUrl = absolute(typeof card?.video_url === 'string' ? card.video_url : isMotionPreview(rawPreview, previewType) ? rawPreview : undefined)
  const download = isRecord(value.download) && typeof value.download.url === 'string' ? value.download.url : undefined
  const downloadUrl = absolute(typeof value.download_url === 'string' ? value.download_url : download)
  const label = localized(value.localizedLabel, 'zh') || localized(value.localized_label, 'zh')
  return {
    ref,
    name: title || (typeof value.name === 'string' ? value.name : '') || (typeof value.title === 'string' ? value.title : '') || label || id,
    description: description || (typeof value.description === 'string' ? value.description : ''),
    ...(previewUrl ? { previewUrl } : {}),
    ...(previewVideoUrl ? { previewVideoUrl } : {}),
    ...(typeof card?.width === 'number' ? { previewWidth: card.width } : {}),
    ...(typeof card?.height === 'number' ? { previewHeight: card.height } : {}),
    ...(typeof value.examplePrompt === 'string' ? { examplePrompt: value.examplePrompt } : typeof value.example_prompt === 'string' ? { examplePrompt: value.example_prompt } : {}),
    ...(typeof category === 'string' ? { category } : {}),
    ...(typeof value.context === 'string' ? { context: value.context } : {}),
    ...(Array.isArray(colors) ? { colors: colors.filter((color): color is string => typeof color === 'string') } : {}),
    ...(Array.isArray(capabilities) ? { capabilities: capabilities.filter((capability): capability is string => typeof capability === 'string') } : {}),
    ...(typeof value.recommended === 'boolean' ? { recommended: value.recommended } : {}),
    ...(localizedMap(value.localizedTitle ?? value.localized_title) ? { localizedTitle: localizedMap(value.localizedTitle ?? value.localized_title) } : {}),
    ...(localizedMap(value.localizedDescription ?? value.localized_description) ? { localizedDescription: localizedMap(value.localizedDescription ?? value.localized_description) } : {}),
    ...(localizedMap(value.localizedLabel ?? value.localized_label) ? { localizedLabel: localizedMap(value.localizedLabel ?? value.localized_label) } : {}),
    ...(value.prompt !== undefined ? { prompt: value.prompt } : {}),
    ...(value.tokens !== undefined ? { tokens: value.tokens } : {}),
    ...(files(value.files) ? { files: files(value.files) } : {}),
    ...(typeof value.content === 'string' ? { content: value.content } : {}),
    ...(value.metadata !== undefined ? { metadata: value.metadata } : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(value.template_kind === 'bundle' || value.template_kind === 'prompt' ? { templateKind: value.template_kind } : {}),
    ...(typeof value.downloadable === 'boolean' ? { downloadable: value.downloadable } : {}),
    ...(typeof value.has_skill === 'boolean' ? { hasSkill: value.has_skill } : {}),
    ...(typeof value.skillPath === 'string' ? { skillPath: value.skillPath } : {}),
  }
}

function taxonomyTerms(value: unknown): DesignTaxonomyTerm[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id) return []
    return [{
      id: entry.id,
      name: typeof entry.name === 'string' ? entry.name : entry.id,
      localizedName: localizedMap(entry.localizedName ?? entry.localized_name) ?? {},
      ...(typeof entry.parent_id === 'string' ? { parent_id: entry.parent_id } : {}),
      count: typeof entry.count === 'number' ? entry.count : 0,
      ...(isRecord(entry.provenance) ? { provenance: entry.provenance as DesignTaxonomyTerm['provenance'] } : {}),
    }]
  })
}

function pairs(value: unknown, ...keys: string[]): Record<string, string>[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const result: Record<string, string> = {}
    for (const key of keys) {
      if (typeof entry[key] !== 'string' || !entry[key]) return []
      result[key] = entry[key] as string
    }
    return [result]
  })
}

export const DESIGN_RESOURCE_TIMEOUTS = { list: LIST_TIMEOUT, zip: ZIP_TIMEOUT, media: MEDIA_TIMEOUT } as const
