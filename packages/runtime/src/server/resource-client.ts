import type {
  ConnectorAuthorization,
  ConnectorAuthorizationStatus,
  ConnectorTestResult,
  ManagedResources,
  ManagedResourceType,
  MCPTool,
  ResourceDetail,
  ResourceInputs,
  ShareableResourceType,
  SkillManifest,
  UserConnectorProvider,
  UserResource,
  UserSummary,
} from '@monkeyai/protocol'
import { AgentApi } from './api.ts'
import { readSkillPackage, createSkillPackage } from '../store/skill-package.ts'

const PATHS = { rule: 'rules', skill: 'skills', connector: 'connectors', provider: 'connector-providers', expert: 'experts' } as const
const SHAREABLE = ['skill', 'connector', 'expert']
const FIELDS = {
  rule: ['name', 'content'],
  skill: ['name', 'description', 'content', 'tag_ids'],
  connector: ['name', 'description', 'provider_id'],
  provider: ['name', 'description', 'url', 'authorization_mode', 'authorization_method', 'oauth_config', 'header_schema', 'oauth_client_secret'],
  expert: ['name', 'description', 'prompt', 'default_model_id', 'rule_ids', 'skill_ids', 'providers'],
} as const
export function resourceId(value: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) throw new Error('Invalid resource or user ID')
  return value.toLowerCase()
}
function endpoint(kind: ManagedResourceType, id?: string): string {
  if (!Object.hasOwn(PATHS, kind)) throw new Error('Invalid resource type')
  return '/api/v1/' + PATHS[kind] + (id ? '/' + resourceId(id) : '')
}
function revision(etag?: string): Record<string, string> {
  if (typeof etag !== 'string' || !/^"[1-9]\d*"$/.test(etag)) throw new Error('resource_revision_required')
  return { 'if-match': etag }
}
function httpUrl(value: unknown): void {
  if (typeof value !== 'string') throw new Error('Invalid connection URL')
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid connection URL')
}
function inputFor<K extends ManagedResourceType>(kind: K, input: ResourceInputs[K], creating: boolean): Record<string, unknown> {
  if (!input || typeof input !== 'object' || typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 200)
    throw new Error('Resource name must be 1–200 characters')
  const source = input as unknown as Record<string, unknown>
  const body: Record<string, unknown> = { name: input.name.trim() }
  for (const field of FIELDS[kind]) if (field !== 'name' && source[field] !== undefined) body[field] = source[field]
  for (const field of ['description', 'content', 'prompt', 'oauth_client_secret'])
    if (body[field] !== undefined && typeof body[field] !== 'string') throw new Error('Invalid resource content')
  if (kind === 'rule' && typeof body.content !== 'string') throw new Error('Rule content is required')
  if (kind === 'expert') {
    if ((creating || body.prompt !== undefined) && (typeof body.prompt !== 'string' || !body.prompt.trim())) throw new Error('Expert instructions are required')
    if (body.default_model_id !== undefined) body.default_model_id = body.default_model_id === null ? null : resourceId(body.default_model_id as string)
    for (const field of ['rule_ids', 'skill_ids']) {
      if (body[field] === undefined) continue
      if (!Array.isArray(body[field])) throw new Error('Invalid expert dependencies')
      body[field] = [...new Set((body[field] as string[]).map(resourceId))]
    }
    if (body.providers !== undefined) {
      if (!Array.isArray(body.providers)) throw new Error('Invalid expert tool services')
      const seen = new Set<string>()
      body.providers = body.providers.map((value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid expert tool service')
        const input = value as Record<string, unknown>
        const provider_id = resourceId(input.provider_id as string)
        if (seen.has(provider_id)) throw new Error('Duplicate expert tool service')
        seen.add(provider_id)
        const binding: Record<string, unknown> = { provider_id }
        if (input.required !== undefined) {
          if (typeof input.required !== 'boolean') throw new Error('Invalid expert tool requirement')
          binding.required = input.required
        }
        for (const field of ['tool_allowlist', 'tool_denylist']) {
          const names = input[field]
          if (names === undefined) continue
          if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) throw new Error('Invalid expert tool filter')
          binding[field] = [...new Set(names)]
        }
        return binding
      })
    }
  }
  if (body.tag_ids !== undefined) {
    if (!Array.isArray(body.tag_ids)) throw new Error('Invalid skill tags')
    body.tag_ids = [...new Set(body.tag_ids.map(resourceId))]
  }
  if (kind === 'connector') {
    if (creating || body.provider_id !== undefined) body.provider_id = resourceId(body.provider_id as string)
  }
  if (kind === 'provider') {
    if (creating || body.url !== undefined) httpUrl(body.url)
    if ((creating || body.authorization_mode !== undefined) && !['none', 'independent'].includes(body.authorization_mode as string)) throw new Error('Invalid authorization mode')
    if (body.authorization_method !== undefined && !['http_header', 'oauth', null].includes(body.authorization_method as string | null))
      throw new Error('Invalid authorization method')
    if (body.oauth_config !== undefined && (!body.oauth_config || typeof body.oauth_config !== 'object' || Array.isArray(body.oauth_config)))
      throw new Error('Invalid OAuth configuration')
    if (body.header_schema !== undefined && (!body.header_schema || typeof body.header_schema !== 'object' || Array.isArray(body.header_schema)))
      throw new Error('Invalid header schema')
  }
  return body
}

/** 个人资源写入服务端；编辑器持有的 ETag 原样提交，冲突时不自动覆盖。 */
export class ResourceClient {
  private readonly api: AgentApi
  private readonly userId: string
  constructor(api: AgentApi, userId: string) {
    this.api = api
    this.userId = userId.toLowerCase()
  }

  private owner(resource: UserResource): void {
    if (resource.ownership_type !== 'user' || resource.owner_user_id?.toLowerCase() !== this.userId) throw new Error('Resource is not owned by the current user')
  }
  private async detail<K extends ManagedResourceType>(response: Response, kind: K, id?: string, owned = true): Promise<ResourceDetail<ManagedResources[K]>> {
    const resource = (await response.json()) as ManagedResources[K]
    const etag = response.headers.get('etag') ?? ''
    revision(etag)
    if (!resource || !Number.isSafeInteger(resource.revision) || resource.revision < 1 || etag !== `"${resource.revision}"` || (id && resource.id !== id))
      throw new Error('Invalid resource detail')
    resourceId(resource.id)
    if (owned || kind !== 'provider') this.owner(resource)
    return { resource, etag }
  }
  async get<K extends ManagedResourceType>(kind: K, id: string, owned = kind !== 'provider'): Promise<ResourceDetail<ManagedResources[K]>> {
    id = resourceId(id)
    return this.detail(await this.api.fetch(endpoint(kind, id)), kind, id, owned)
  }
  async save<K extends ManagedResourceType>(kind: K, input: ResourceInputs[K], id?: string, etag?: string): Promise<ResourceDetail<ManagedResources[K]>> {
    const path = endpoint(kind, id)
    if (kind === 'skill' && !id) throw new Error('Create skills with a ZIP package')
    const body = inputFor(kind, input, !id)
    const headers = id ? revision(etag) : undefined
    if (id) await this.get(kind, id, true)
    return this.detail(await this.api.fetch(path, { method: id ? 'PUT' : 'POST', headers, body: JSON.stringify(body) }), kind, id && resourceId(id))
  }
  async delete(kind: ManagedResourceType, id: string, etag: string): Promise<void> {
    const headers = revision(etag)
    await this.get(kind, id, true)
    await this.api.fetch(endpoint(kind, id), { method: 'DELETE', headers })
  }
  async providers(): Promise<UserConnectorProvider[]> {
    const value = await this.api.request<{ items: UserConnectorProvider[] }>(endpoint('provider'))
    if (!Array.isArray(value?.items)) throw new Error('Invalid provider directory')
    return value.items
  }
  async skillManifest(id: string): Promise<SkillManifest> {
    const manifest = await this.api.request<SkillManifest>(endpoint('skill', id) + '/manifest')
    if (
      !manifest ||
      typeof manifest.name !== 'string' ||
      typeof manifest.description !== 'string' ||
      typeof manifest.content !== 'string' ||
      !Number.isSafeInteger(manifest.revision)
    )
      throw new Error('Invalid skill manifest')
    return manifest
  }
  private async upload(bytes: Uint8Array, id?: string, etag?: string): Promise<ResourceDetail<ManagedResources['skill']>> {
    const headers = id ? revision(etag) : undefined
    if (id) await this.get('skill', id, true)
    const body = new FormData()
    body.set('package', new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), 'skill.zip')
    return this.detail(await this.api.fetch(endpoint('skill', id) + (id ? '/package' : ''), { method: id ? 'PUT' : 'POST', headers, body }), 'skill', id && resourceId(id))
  }
  importSkill(path: string, id?: string, etag?: string) {
    return this.upload(readSkillPackage(path), id, etag)
  }
  createSkill(input: { name: string; description: string; content: string }) {
    return this.upload(createSkillPackage(input))
  }

  /** 共享按用户追加或撤销，不使用编辑资源时的 If-Match 版本锁。 */
  private async sharingResource(kind: Exclude<ShareableResourceType, 'model'>, id: string): Promise<UserResource> {
    if (!SHAREABLE.includes(kind)) throw new Error('Resource type cannot be shared')
    id = resourceId(id)
    const resource = await this.api.request<UserResource>(endpoint(kind, id))
    if (!resource || resource.id !== id) throw new Error('Invalid sharing response')
    this.owner(resource)
    if (!Array.isArray(resource.grants) || resource.grants.some((grant) => !grant || typeof grant !== 'object' || Array.isArray(grant)))
      throw new Error('Invalid sharing response')
    return resource
  }
  async recipients(kind: Exclude<ShareableResourceType, 'model'>, id: string): Promise<UserSummary[]> {
    const resource = await this.sharingResource(kind, id)
    const users = new Map<string, UserSummary>()
    if (Array.isArray(resource.shared_users)) {
      for (const user of resource.shared_users) {
        if (user && typeof user.id === 'string' && typeof user.name === 'string') users.set(user.id.toLowerCase(), user)
      }
    }
    return [...new Set(resource.grants.flatMap((grant) => (grant.user_id ? [resourceId(grant.user_id)] : [])))]
      .filter((userId) => userId !== this.userId)
      .map((id) => {
        const user = users.get(id)
        return { id, name: user?.name || id, ...(typeof user?.email === 'string' && user.email ? { email: user.email } : {}) }
      })
  }
  async share(kind: Exclude<ShareableResourceType, 'model'>, id: string, userIds: string[], remove = false): Promise<void> {
    if (!SHAREABLE.includes(kind)) throw new Error('Resource type cannot be shared')
    id = resourceId(id)
    if (!Array.isArray(userIds) || !userIds.length || userIds.length > 100) throw new Error('Select 1–100 users')
    const users = [...new Set(userIds.map(resourceId))]
    if (!remove && users.includes(this.userId)) throw new Error('Cannot share a resource with yourself')
    await this.sharingResource(kind, id)
    await this.api.request('/api/v1/resources/shares', remove ? 'DELETE' : 'POST', { resources: [{ type: kind, id }], user_ids: users })
  }
  async setCredential(id: string, headers: Record<string, string> | null): Promise<void> {
    if (headers !== null && (!headers || typeof headers !== 'object' || Array.isArray(headers) || Object.values(headers).some((value) => typeof value !== 'string')))
      throw new Error('Invalid authentication headers')
    if (headers !== null) {
      const entries = Object.entries(headers)
      const names = entries.map(([name]) => name.toLowerCase())
      if (
        !entries.length ||
        entries.length > 30 ||
        new Set(names).size !== entries.length ||
        entries.some(
          ([name, value]) =>
            !name ||
            /[ :\t\r\n]/.test(name) ||
            /[\r\n]/.test(value) ||
            ['host', 'content-length', 'connection'].includes(name.toLowerCase()) ||
            name.toLowerCase().startsWith('mcp-'),
        )
      )
        throw new Error('Invalid authentication headers')
    }
    await this.api.request(endpoint('connector', id) + '/credential', headers === null ? 'DELETE' : 'PUT', headers === null ? undefined : { http_headers: headers })
  }
  testConnector(id: string) {
    return this.api.request<ConnectorTestResult>(endpoint('connector', id) + '/test', 'POST')
  }
  async tools(id: string): Promise<MCPTool[]> {
    const result = await this.api.request<{ items: MCPTool[] }>(endpoint('connector', id) + '/tools')
    if (!Array.isArray(result?.items)) throw new Error('Invalid connector tools')
    return result.items
  }
  async authorizeConnector(id: string) {
    const result = await this.api.request<ConnectorAuthorization>(endpoint('connector', id) + '/oauth/authorizations', 'POST')
    resourceId(result.id)
    httpUrl(result.authorization_url)
    return result
  }
  async authorization(id: string) {
    const result = await this.api.request<ConnectorAuthorizationStatus>('/api/v1/connector-authorizations/' + resourceId(id))
    if (result?.id !== id || !['pending', 'processing', 'authorized', 'error', 'expired'].includes(result.status)) throw new Error('Invalid authorization status')
    return result
  }
}
