/**
 * [INPUT]: 依赖统一设计资源客户端（respub / 匿名公开目录 / 服务端快照）与用户 MCP 摘要。
 * [OUTPUT]: 提供目录、详情、搜索与 taxonomy；完整目录用同一份归一化筛选查询和合并请求，成功结果缓存 60 秒，reset 清空账号缓存。
 * [POS]: design-provider 的目录装配层；签发被拒时仍展示内置风格和设计系统，模板目录返回真实原因。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { DESIGN_TYPES, type DesignCatalog, type DesignCatalogItem, type DesignCatalogOrigin, type DesignCatalogRequest, type DesignResourceKind, type DesignSourceKind, type DesignTaxonomy, type DesignType } from '@monkeyai/protocol'
import { errorDetail } from '../errors.ts'
import { isDesignAccessDenied } from './resource-errors.ts'
import { DESIGN_NOT_CONFIGURED, type DesignResourceClient, type ListParams } from './resource-client.ts'

const CATALOG_CACHE_TTL_MS = 60_000
const CATALOG_CACHE_MAX_ENTRIES = 32

/** 用户自己配的 MCP 服务（runtime 的设置视图），据此判断 OhMyInspire 的完整目录是否对 Agent 可用 */
export interface McpServerSummary { name: string; url?: string; enabled?: boolean }

export interface DesignCatalogSource {
  list(kind: DesignResourceKind, params?: ListParams): Promise<DesignCatalogItem[]>
  detail(kind: DesignResourceKind, id: string): Promise<DesignCatalogItem>
  listAllDesignSystems(query: string, category: string): Promise<DesignCatalogItem[]>
  taxonomy(): Promise<DesignTaxonomy>
  /** 当前实际来源；不确定时返回 undefined */
  origin(kind?: DesignResourceKind): Promise<DesignCatalogOrigin | undefined>
  /** 账号或凭据变化时清空完整目录；旧请求完成后不能回填新缓存。 */
  reset?(): void
}


/**
 * 把资源客户端包成目录源；风格和系统按服务端顺序读完分页，显式页码和模板请求保持单页。
 * source 可以是按账号解析的 getter；返回 'bundled' 时使用内置客户端，返回 null 且没有内置时直接报错、不发请求。
 */
export function designCatalogSource(
  client: DesignResourceClient,
  source: DesignCatalogOrigin | (() => Promise<DesignCatalogOrigin | null>) = 'respub',
  bundled?: DesignResourceClient,
): DesignCatalogSource {
  let listings = new Map<string, { promise: Promise<DesignCatalogItem[]>; expiresAt: number }>()
  const pick = async (kind?: DesignResourceKind): Promise<{ client: DesignResourceClient; source: DesignSourceKind; origin: DesignCatalogOrigin }> => {
    let chosen: DesignCatalogOrigin | null
    try {
      chosen = typeof source === 'function' ? await source() : source
    } catch (error) {
      if (!bundled || (kind !== 'style' && kind !== 'design-system') || !isDesignAccessDenied(error)) throw error
      chosen = 'bundled'
    }
    if (chosen === 'bundled') {
      if (!bundled) throw new Error(DESIGN_NOT_CONFIGURED)
      // 内置资源不分来源，传任意合法值即可
      return { client: bundled, source: 'monkeyai', origin: chosen }
    }
    if (!chosen) throw new Error(DESIGN_NOT_CONFIGURED)
    return { client, source: chosen, origin: chosen }
  }
  const readAll = async (target: Awaited<ReturnType<typeof pick>>, kind: DesignResourceKind, params: ListParams): Promise<DesignCatalogItem[]> => {
    const items: DesignCatalogItem[] = []
    const seen = new Set<string>()
    for (let page = 1; ; page++) {
      const pageItems = await target.client.list(target.source, kind, { ...params, page, pageSize: params.pageSize ?? 100 })
      const before = items.length
      for (const item of pageItems) {
        if (seen.has(item.ref.id)) continue
        seen.add(item.ref.id)
        items.push(item)
      }
      // 公开目录会把 page_size 夹到 20；只按空页或没有新条目判断结束，不能按不足请求页长截断。
      if (pageItems.length === 0 || items.length === before) return items
    }
  }
  const listAll = async (kind: DesignResourceKind, params: ListParams = {}): Promise<DesignCatalogItem[]> => {
    // 每轮读取持有自己的缓存；换账号后即使旧请求迟到，也只能写入已丢弃的 Map。
    const cache = listings
    const target = await pick(kind)
    const query = Object.entries({ ...params, pageSize: params.pageSize ?? 100 })
      .map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value] as const)
      .filter(([, value]) => value !== undefined && value !== '')
      .sort(([a], [b]) => a.localeCompare(b))
    // 缓存键与实际查询共用筛选，避免内置目录的精确匹配缓存到另一组参数。
    const normalized: ListParams = Object.fromEntries(query)
    const key = JSON.stringify([target.origin, kind, query])
    for (const [key, entry] of cache) if (entry.expiresAt <= Date.now()) cache.delete(key)
    let entry = cache.get(key)
    if (!entry) {
      const pending = {
        expiresAt: Infinity,
        promise: readAll(target, kind, normalized).then(items => {
          pending.expiresAt = Date.now() + CATALOG_CACHE_TTL_MS
          return items
        }, error => {
          if (cache.get(key) === pending) cache.delete(key)
          throw error
        }),
      }
      cache.set(key, pending)
      entry = pending
      if (cache.size > CATALOG_CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!)
    }
    // 调用方可自由排序或补字段，不修改其他入口共享的目录。
    return structuredClone(await entry.promise)
  }
  return {
    reset() { listings = new Map() },
    async list(kind, params) {
      if ((kind === 'style' || kind === 'design-system') && params?.page === undefined) return listAll(kind, params)
      const target = await pick(kind)
      return target.client.list(target.source, kind, params)
    },
    async detail(kind, id) { const target = await pick(); return target.client.detail(target.source, kind, id) },
    async listAllDesignSystems(query, category) {
      return listAll('design-system', { ...(query ? { q: query } : {}), ...(category ? { category } : {}) })
    },
    async taxonomy() { const target = await pick(); return target.client.taxonomy(target.source) },
    async origin(kind) {
      try {
        return (await pick(kind)).origin
      } catch {
        return undefined
      }
    },
  }
}

export async function loadDesignCatalog(
  source: DesignCatalogSource,
  servers: McpServerSummary[],
  params: DesignCatalogRequest = {},
): Promise<DesignCatalog> {
  const designType = catalogDesignType(params.designType)
  const query = typeof params.query === 'string' ? params.query.trim() : ''
  const mode = typeof params.mode === 'string' && params.mode.trim() ? params.mode.trim() : designType === 'prototype' ? 'prototype' : ''
  const category = typeof params.category === 'string' ? params.category.trim() : ''
  const connected = hasOhMyInspireMcp(servers)
  // 来源在失败时也要能报出来：界面据此显示在线/快照/离线图标。
  const origin = await source.origin(params.resource === 'style' || params.resource === 'design-system' ? params.resource : undefined)
  const base = origin ? { resourceSource: origin } : {}
  try {
    if (params.resource === 'style') {
      const styles = await source.list('style', { q: query, category, ...(params.context ? { context: params.context } : {}) })
      return { templates: [], designSystems: [], styles, ohMyInspireMcpConnected: connected, ...base }
    }
    if (params.resource === 'design-system') {
      return { templates: [], designSystems: await source.list('design-system', { q: query, category }), ohMyInspireMcpConnected: connected, ...base }
    }
    // 模板与系统分开取：模板不可用（例如内置资源没有模板）只影响模板区，系统照常返回。
    const [templatesResult, systemsResult] = await Promise.allSettled([
      source.list('template', { page: 1, pageSize: 20, ...(mode ? { mode } : {}), ...(category ? { category } : {}), ...(query ? { q: query } : {}) }),
      source.listAllDesignSystems(query, category),
    ])
    const failure = templatesResult.status === 'rejected' ? templatesResult.reason : systemsResult.status === 'rejected' ? systemsResult.reason : undefined
    return {
      templates: templatesResult.status === 'fulfilled' ? templatesResult.value : [],
      designSystems: systemsResult.status === 'fulfilled' ? systemsResult.value : [],
      ohMyInspireMcpConnected: connected,
      ...base,
      ...(failure === undefined ? {} : { error: errorDetail(failure) }),
    }
  } catch (error) {
    return { templates: [], designSystems: [], ohMyInspireMcpConnected: connected, ...base, error: errorDetail(error) }
  }
}

export async function loadLogoCatalogPool(source: DesignCatalogSource): Promise<DesignCatalogItem[]> {
  return source.list('template', { page: 1, pageSize: 20, mode: 'image', category: 'logo' })
}

export async function searchDesignCatalogTemplates(source: DesignCatalogSource, query: string, page = 1): Promise<DesignCatalogItem[]> {
  if (!Number.isInteger(page) || page < 1 || page > 100) throw new Error('invalid_design_catalog_page')
  return source.list('template', { page, pageSize: 20, mode: 'image', q: query.trim() || 'logo' })
}

export async function loadDesignCatalogDetail(source: DesignCatalogSource, id: string, kind: DesignResourceKind = 'template'): Promise<DesignCatalogItem> {
  const resourceId = id.trim()
  if (!resourceId) throw new Error('目录资源 ID 不能为空')
  return source.detail(kind, resourceId)
}

function catalogDesignType(value: unknown): DesignType {
  return DESIGN_TYPES.includes(value as DesignType) ? value as DesignType : 'prototype'
}

function hasOhMyInspireMcp(servers: McpServerSummary[]): boolean {
  return servers.some((server) => {
    if (server.enabled === false) return false
    const identity = `${server.name} ${server.url ?? ''}`.toLowerCase()
    return identity.includes('ohmyinspire') || identity.includes('design-prompt')
  })
}
