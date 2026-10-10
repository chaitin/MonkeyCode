import { createHash } from 'node:crypto'
import { DESIGN_TYPES, type DesignCatalog, type DesignCatalogItem, type DesignCatalogRequest, type DesignResourceRef, type DesignType } from '@monkeyai/protocol'
import visualStyles from './design-styles.json' with { type: 'json' }
import bundledSystems from './design-systems.json' with { type: 'json' }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** OhMyInspire public OpenAPI. Homepage catalog requests are anonymous. */
const OHMYINSPIRE_OPENAPI_BASE = 'https://design-prompt.app.baizhi.cloud'

export type CatalogGet = (url: string, headers: Record<string, string>) => Promise<unknown>
/** 用户自己配的 MCP 服务（runtime 的设置视图），据此判断 OhMyInspire 的完整目录是否对 Agent 可用 */
export interface McpServerSummary { name: string; url?: string; enabled?: boolean }

export async function loadDesignCatalog(
  servers: McpServerSummary[],
  params: DesignCatalogRequest = {},
  getJSON: CatalogGet = fetchCatalog,
): Promise<DesignCatalog> {
  const designType = catalogDesignType(params.designType)
  const query = typeof params.query === 'string' ? params.query.trim() : ''
  const headers = { Accept: 'application/json' }
  const mode = typeof params.mode === 'string' && params.mode.trim() ? params.mode.trim() : designType === 'prototype' ? 'prototype' : ''
  const category = typeof params.category === 'string' ? params.category.trim() : ''
  const styles = params.resource === 'style' ? searchStyles(query, category, params.context ?? 'prototype') : undefined
  if (params.resource === 'style') return { templates: [], designSystems: [], styles, ohMyInspireMcpConnected: hasOhMyInspireMcp(servers) }
  const templateQuery = new URLSearchParams({ page: '1', page_size: '20' })
  if (mode) templateQuery.set('mode', mode)
  if (category) templateQuery.set('category', category)
  if (query) templateQuery.set('q', query)
  if (params.resource === 'design-system') return {
    templates: [], designSystems: searchBundledSystems(query, category), ohMyInspireMcpConnected: hasOhMyInspireMcp(servers),
  }
  try {
    const [templates, designSystems] = await Promise.all([
      searchApi(getJSON, `${OHMYINSPIRE_OPENAPI_BASE}/openapi/v1/catalog/templates?${templateQuery}`, headers, 'template'),
      searchAllDesignSystems(getJSON, headers, query, category),
    ])
    return { templates, designSystems, ohMyInspireMcpConnected: hasOhMyInspireMcp(servers) }
  } catch (error) {
    return { templates: [], designSystems: [], ohMyInspireMcpConnected: hasOhMyInspireMcp(servers), error: error instanceof Error ? error.message : String(error) }
  }
}

function searchBundledSystems(query: string, category: string): DesignCatalogItem[] {
  const normalized = query.toLocaleLowerCase()
  return bundledSystems.filter(system => (!category || system.category === category)
    && (!normalized || `${system.name} ${system.description} ${system.category}`.toLocaleLowerCase().includes(normalized)))
    .map(system => {
      const digest = system.digest
      return {
        ref: { kind: 'design-system' as const, id: system.id, version: `catalog-${digest.slice(7, 19)}`, digest },
        name: system.name, description: system.description, category: system.category,
        colors: system.colors, capabilities: system.capabilities,
      }
    })
}

function searchStyles(query: string, category: string, context: string): DesignCatalogItem[] {
  const normalized = query.toLocaleLowerCase()
  const scoped = context === 'all' ? '' : context
  return visualStyles.filter(style => (!scoped || style.context === scoped) && (!category || style.category === category)
    && (!normalized || `${style.title} ${style.description} ${style.category}`.toLocaleLowerCase().includes(normalized)))
    .map(style => {
      const digest = `sha256:${createHash('sha256').update(JSON.stringify(style)).digest('hex')}`
      return {
        ref: { kind: 'style' as const, id: style.id, version: `catalog-${digest.slice(7, 19)}`, digest },
        name: style.title, description: style.description, category: style.category, context: style.context,
        previewUrl: `/design-styles/${style.id}.webp`,
      }
    })
}

export async function loadLogoCatalogPool(getJSON: CatalogGet = fetchCatalog): Promise<DesignCatalogItem[]> {
  const params = new URLSearchParams({ page: '1', page_size: '20', mode: 'image', category: 'logo' })
  return searchApi(getJSON, `${OHMYINSPIRE_OPENAPI_BASE}/openapi/v1/catalog/templates?${params}`, { Accept: 'application/json' }, 'template')
}

export async function searchDesignCatalogTemplates(query: string, page = 1, getJSON: CatalogGet = fetchCatalog): Promise<DesignCatalogItem[]> {
  if (!Number.isInteger(page) || page < 1 || page > 100) throw new Error('invalid_design_catalog_page')
  const params = new URLSearchParams({ page: String(page), page_size: '20', mode: 'image', q: query.trim() || 'logo' })
  return searchApi(getJSON, `${OHMYINSPIRE_OPENAPI_BASE}/openapi/v1/catalog/templates?${params}`, { Accept: 'application/json' }, 'template')
}

export async function loadDesignCatalogDetail(id: string, getJSON: CatalogGet = fetchCatalog): Promise<DesignCatalogItem> {
  const resourceId = id.trim()
  if (!resourceId) throw new Error('目录资源 ID 不能为空')
  const bundledStyle = searchStyles('', '', 'all').find(style => style.ref.id === resourceId)
  if (bundledStyle) return bundledStyle
  const headers = { Accept: 'application/json' }
  const detail = catalogData(await getJSON(`${OHMYINSPIRE_OPENAPI_BASE}/openapi/v1/catalog/templates/${encodeURIComponent(resourceId)}`, headers))
  const item = catalogItem(detail, 'template')
  if (!item || item.ref.id !== resourceId) throw new Error('模板详情无效')
  return item
}

function catalogDesignType(value: unknown): DesignType {
  return DESIGN_TYPES.includes(value as DesignType) ? value as DesignType : 'prototype'
}

async function searchAllDesignSystems(getJSON: CatalogGet, headers: Record<string, string>, query: string, category: string): Promise<DesignCatalogItem[]> {
  const pageSize = 100
  const items: DesignCatalogItem[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= 20; page++) {
    const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
    if (query) params.set('q', query)
    if (category) params.set('category', category)
    const pageItems = await searchApi(getJSON, `${OHMYINSPIRE_OPENAPI_BASE}/openapi/v1/catalog/design-systems?${params}`, headers, 'design-system')
    for (const item of pageItems) {
      if (seen.has(item.ref.id)) continue
      seen.add(item.ref.id)
      items.push(item)
    }
    if (pageItems.length < pageSize) break
  }
  return items
}

async function searchApi(getJSON: CatalogGet, url: string, headers: Record<string, string>, kind: DesignResourceRef['kind']): Promise<DesignCatalogItem[]> {
  const data = catalogData(await getJSON(url, headers))
  const items = Array.isArray(data.items) ? data.items : Array.isArray(data.Items) ? data.Items : []
  return items.flatMap((item) => {
    const parsed = catalogItem(item, kind)
    return parsed ? [parsed] : []
  })
}

function catalogData(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) return {}
  if (payload.code !== undefined && payload.code !== 0 && payload.code !== '0') {
    throw new Error(typeof payload.message === 'string' && payload.message ? payload.message : String(payload.code))
  }
  return isRecord(payload.data) ? payload.data : payload
}

function catalogItem(value: unknown, kind: DesignResourceRef['kind']): DesignCatalogItem | undefined {
  if (!isRecord(value)) return undefined
  const ref = isRecord(value.ref) ? resourceRef(value.ref, kind) : catalogRef(value, kind)
  if (!ref) return undefined
  const preview = catalogPreview(value)
  const templateKind = typeof value.template_kind === 'string' ? value.template_kind : typeof value.templateKind === 'string' ? value.templateKind : ''
  const rawDescription = typeof value.description === 'string' ? value.description : typeof value.Description === 'string' ? value.Description : ''
  const localizedPrompt = isRecord(value.localizedPrompt) ? value.localizedPrompt : isRecord(value.localized_prompt) ? value.localized_prompt : undefined
  const explicitPrompt = (localizedPrompt && typeof localizedPrompt.zh === 'string' && localizedPrompt.zh)
    || (typeof value.examplePrompt === 'string' && value.examplePrompt)
    || (typeof value.example_prompt === 'string' && value.example_prompt)
    || undefined
  const isPromptTemplate = kind === 'template' && templateKind === 'prompt'
  const localizedName = isRecord(value.localized_name) ? value.localized_name : isRecord(value.localizedName) ? value.localizedName : isRecord(value.localizedTitle) ? value.localizedTitle : undefined
  const name = (localizedName && typeof localizedName.zh === 'string' && localizedName.zh)
    || (typeof value.name === 'string' && value.name)
    || (typeof value.Name === 'string' && value.Name)
    || (typeof value.title === 'string' && value.title)
    || ref.id
  return {
    ref,
    name,
    description: isPromptTemplate ? '' : localizedDescription(value) || rawDescription,
    ...preview,
    examplePrompt: explicitPrompt || rawDescription || undefined,
    category: typeof value.category === 'string' ? value.category : undefined,
    colors: Array.isArray(value.colors) ? value.colors.filter((color): color is string => typeof color === 'string') : undefined,
    capabilities: Array.isArray(value.capabilities) ? value.capabilities.filter((capability): capability is string => typeof capability === 'string') : undefined,
  }
}

function localizedDescription(value: Record<string, unknown>): string {
  const localized = isRecord(value.localizedDescription) ? value.localizedDescription : isRecord(value.localized_description) ? value.localized_description : undefined
  return localized && typeof localized.zh === 'string' ? localized.zh : ''
}

function catalogPreview(value: Record<string, unknown>): Pick<DesignCatalogItem, 'previewUrl' | 'previewVideoUrl' | 'previewWidth' | 'previewHeight'> {
  const cardPreview = isRecord(value.card_preview) ? value.card_preview : isRecord(value.cardPreview) ? value.cardPreview : undefined
  if (cardPreview) {
    const previewUrl = safeMediaUrl(cardPreview.poster_url) ?? safeMediaUrl(cardPreview.posterUrl)
    const previewVideoUrl = safeMediaUrl(cardPreview.video_url) ?? safeMediaUrl(cardPreview.videoUrl)
    const previewWidth = finitePositive(cardPreview.width)
    const previewHeight = finitePositive(cardPreview.height)
    if (previewUrl || previewVideoUrl) return { previewUrl, previewVideoUrl, previewWidth, previewHeight }
  }
  const direct = ['cover_url', 'coverUrl', 'preview_url', 'previewUrl', 'thumbnail_url', 'thumbnailUrl', 'image_url', 'imageUrl']
  for (const key of direct) {
    const previewUrl = safeMediaUrl(value[key])
    if (previewUrl) return { previewUrl }
  }
  for (const key of ['cover', 'preview', 'thumbnail', 'image']) {
    const nested = value[key]
    if (!isRecord(nested)) continue
    const previewUrl = safeMediaUrl(nested.url) ?? safeMediaUrl(nested.src)
    if (previewUrl) return { previewUrl }
  }
  return {}
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function safeMediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value, OHMYINSPIRE_OPENAPI_BASE)
    return url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

function resourceRef(value: Record<string, unknown>, kind: DesignResourceRef['kind']): DesignResourceRef | undefined {
  if (typeof value.id !== 'string' || !value.id || typeof value.version !== 'string' || !value.version || typeof value.digest !== 'string' || !value.digest) return undefined
  return { kind, id: value.id, version: value.version, digest: normalizeDigest(value.digest) ?? value.digest }
}

function catalogRef(value: Record<string, unknown>, kind: DesignResourceRef['kind']): DesignResourceRef | undefined {
  const id = typeof value.id === 'string' ? value.id : typeof value.ID === 'string' ? value.ID : ''
  if (!id) return undefined
  const download = isRecord(value.download) ? value.download : undefined
  const suppliedDigest = typeof value.content_digest === 'string' ? value.content_digest
    : typeof value.contentDigest === 'string' ? value.contentDigest
      : download && typeof download.sha256 === 'string' ? download.sha256
        : ''
  const digest = normalizeDigest(suppliedDigest) ?? `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`
  const version = typeof value.asset_snapshot_id === 'string' ? value.asset_snapshot_id
    : typeof value.assetSnapshotId === 'string' ? value.assetSnapshotId
      : `catalog-${digest.slice(7, 19)}`
  return { kind, id, version, digest }
}

function normalizeDigest(value: string): string | undefined {
  const digest = value.trim()
  if (/^[a-f0-9]{64}$/i.test(digest)) return `sha256:${digest}`
  if (/^sha256:[a-f0-9]{64}$/i.test(digest)) return digest
  return undefined
}

function hasOhMyInspireMcp(servers: McpServerSummary[]): boolean {
  return servers.some((server) => {
    if (server.enabled === false) return false
    const identity = `${server.name} ${server.url ?? ''}`.toLowerCase()
    return identity.includes('ohmyinspire') || identity.includes('design-prompt')
  })
}

export async function fetchCatalog(url: string, headers: Record<string, string>): Promise<unknown> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) })
  const text = await response.text()
  let json: unknown
  try { json = JSON.parse(text) as unknown } catch { throw new Error(text.trim().slice(0, 200) || `Design catalog HTTP ${response.status}`) }
  if (!response.ok) {
    const message = isRecord(json) && typeof json.message === 'string' && json.message ? json.message : `Design catalog HTTP ${response.status}`
    throw new Error(message)
  }
  return json
}
