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
  CredentialInput,
  CredentialPatch,
  ConnectorCredential,
  CredentialDetail,
  ExpertDetailsView,
  UserResource,
  UserSummary,
} from '@monkeyai/protocol'
import { AgentApi } from './api.ts'
import { readSkillPackage, createSkillPackage } from '../store/skill-package.ts'

const PATHS = { rule: 'rules', skill: 'skills', connector: 'connectors', expert: 'experts' } as const
const SHAREABLE = ['rule', 'skill', 'connector', 'expert']
const FIELDS = {
  rule: ['name', 'content'],
  skill: ['name', 'description', 'content', 'tag_ids'],
  connector: ['name', 'description', 'url', 'authorization_mode', 'authorization_method', 'oauth_config', 'oauth_client_secret'],
  expert: ['name', 'description', 'prompt', 'default_model_id', 'rule_ids', 'skill_ids', 'connectors'],
} as const
export function resourceId(value: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) throw new Error('Invalid resource or user ID')
  return value.toLowerCase()
}
function endpoint(kind: ManagedResourceType, id?: string): string {
  if (!Object.hasOwn(PATHS, kind)) throw new Error('Invalid resource type')
  return '/api/v1/' + PATHS[kind] + (id ? '/' + resourceId(id) : '')
}
function revision(etag?: string, errorCode = 'resource_revision_required'): Record<string, string> {
  if (typeof etag !== 'string' || !/^"[1-9]\d*"$/.test(etag)) throw new Error(errorCode)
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
    if (body.connectors !== undefined) {
      if (!Array.isArray(body.connectors)) throw new Error('Invalid expert tool services')
      const seen = new Set<string>()
      body.connectors = body.connectors.map((value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid expert tool service')
        const input = value as Record<string, unknown>
        const connector_id = resourceId(input.connector_id as string)
        if (seen.has(connector_id)) throw new Error('Duplicate expert tool service')
        seen.add(connector_id)
        const binding: Record<string, unknown> = { connector_id }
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
    if (creating || body.url !== undefined) httpUrl(body.url)
    if ((creating || body.authorization_mode !== undefined) && !['none', 'independent'].includes(body.authorization_mode as string)) throw new Error('Invalid authorization mode')
    if (body.authorization_method !== undefined && !['http_header', 'oauth', null].includes(body.authorization_method as string | null))
      throw new Error('Invalid authorization method')
    if (body.oauth_config !== undefined && (!body.oauth_config || typeof body.oauth_config !== 'object' || Array.isArray(body.oauth_config)))
      throw new Error('Invalid OAuth configuration')
  }
  return body
}

/** 资源读写；只读预览走公开接口，编辑器持有的 ETag 原样提交，冲突时不自动覆盖。 */
export class ResourceClient {
  private readonly api: AgentApi
  private readonly userId: string
  constructor(api: AgentApi, userId: string) {
    this.api = api
    this.userId = userId.toLowerCase()
  }

  private fetchDetail(path: string, options: RequestInit = {}): Promise<Response> {
    const headers = new Headers(options.headers)
    // gzip proxies weaken ETags; revision-bearing responses need strong validators for If-Match.
    headers.set('accept-encoding', 'identity')
    return this.api.fetch(path, { ...options, headers })
  }

  private owner(resource: UserResource): void {
    if (resource.ownership_type !== 'user' || resource.user?.id?.toLowerCase() !== this.userId) throw new Error('Resource is not owned by the current user')
  }
  private async detail<K extends ManagedResourceType>(response: Response, kind: K, id?: string): Promise<ResourceDetail<ManagedResources[K]>> {
    const resource = (await response.json()) as ManagedResources[K]
    const etag = response.headers.get('etag') ?? ''
    revision(etag, 'resource_revision_unavailable')
    if (!resource || !Number.isSafeInteger(resource.revision) || resource.revision < 1 || etag !== `"${resource.revision}"` || (id && resource.id !== id))
      throw new Error('Invalid resource detail')
    resourceId(resource.id)
    this.owner(resource)
    return { resource, etag }
  }
  async get<K extends ManagedResourceType>(kind: K, id: string): Promise<ResourceDetail<ManagedResources[K]>> {
    id = resourceId(id)
    return this.detail(await this.fetchDetail(endpoint(kind, id)), kind, id)
  }
  async save<K extends ManagedResourceType>(kind: K, input: ResourceInputs[K], id?: string, etag?: string): Promise<ResourceDetail<ManagedResources[K]>> {
    const path = endpoint(kind, id)
    if (kind === 'skill' && !id) throw new Error('Create skills with a ZIP package')
    const body = inputFor(kind, input, !id)
    const headers = id ? revision(etag) : undefined
    if (id) await this.get(kind, id)
    return this.detail(await this.fetchDetail(path, { method: id ? 'PUT' : 'POST', headers, body: JSON.stringify(body) }), kind, id && resourceId(id))
  }
  async delete(kind: ManagedResourceType, id: string, etag: string): Promise<void> {
    const headers = revision(etag)
    await this.get(kind, id)
    await this.api.fetch(endpoint(kind, id), { method: 'DELETE', headers })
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
  async expertDetails(id: string): Promise<ExpertDetailsView> {
    id = resourceId(id)
    // This public endpoint checks use permission, unlike the owner-only edit endpoint.
    const response = await this.api.fetch(endpoint('expert', id) + '/manifest', { signal: AbortSignal.timeout(20_000) })
    const manifest = await response.json() as ExpertDetailsView
    const named = (item: { id: string; name: string }) => item && typeof item.id === 'string' && typeof item.name === 'string'
    const names = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')
    if (!manifest || manifest.expert_id !== id || typeof manifest.prompt !== 'string' || typeof manifest.version !== 'string' || typeof manifest.available !== 'boolean'
      || (manifest.name !== undefined && typeof manifest.name !== 'string')
      || (manifest.default_model_id !== undefined && manifest.default_model_id !== null && typeof manifest.default_model_id !== 'string')
      || !Array.isArray(manifest.rules) || manifest.rules.some(rule => !named(rule) || typeof rule.content !== 'string' || typeof rule.required !== 'boolean')
      || !Array.isArray(manifest.skills) || manifest.skills.some(skill => !named(skill) || (skill.description != null && typeof skill.description !== 'string'))
      || !Array.isArray(manifest.connectors) || manifest.connectors.some(connector => !named(connector) || (connector.required != null && typeof connector.required !== 'boolean') || (connector.tool_allowlist != null && !names(connector.tool_allowlist)) || (connector.tool_denylist != null && !names(connector.tool_denylist)))
      || !Array.isArray(manifest.issues) || manifest.issues.some(issue => !issue || typeof issue.code !== 'string' || typeof issue.blocking !== 'boolean' || (issue.connector_id !== undefined && typeof issue.connector_id !== 'string')))
      throw new Error('Invalid expert manifest')
    return {
      expert_id: id, name: manifest.name, prompt: manifest.prompt, version: manifest.version, available: manifest.available,
      ...(manifest.default_model_id !== undefined ? { default_model_id: manifest.default_model_id } : {}),
      rules: manifest.rules.map(({ id, name, content, required }) => ({ id, name, content, required })),
      // description 与 required 在契约里是可选的，缺省按空说明、非必需处理
      skills: manifest.skills.map(({ id, name, description }) => ({ id, name, description: description ?? '' })),
      connectors: manifest.connectors.map(({ id, name, required, tool_allowlist, tool_denylist }) => ({ id, name, required: required === true, tool_allowlist: tool_allowlist ?? [], tool_denylist: tool_denylist ?? [] })),
      issues: manifest.issues.map(({ code, blocking, connector_id }) => ({ code, blocking, ...(connector_id !== undefined ? { connector_id } : {}) })),
    }
  }
  private async upload(bytes: Uint8Array, id?: string, etag?: string): Promise<ResourceDetail<ManagedResources['skill']>> {
    const headers = id ? revision(etag) : undefined
    if (id) await this.get('skill', id)
    const body = new FormData()
    body.set('package', new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), 'skill.zip')
    return this.detail(await this.fetchDetail(endpoint('skill', id) + (id ? '/package' : ''), { method: id ? 'PUT' : 'POST', headers, body }), 'skill', id && resourceId(id))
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
  private credentialPath(id: string, credentialId?: string): string {
    return endpoint('connector', id) + '/credentials' + (credentialId ? '/' + resourceId(credentialId) : '')
  }
  private credentialHeaders(headers: Record<string, string>): void {
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) throw new Error('Invalid authentication headers')
    const entries = Object.entries(headers), names = entries.map(([name]) => name.toLowerCase())
    const forbidden = ['host', 'content-length', 'connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'keep-alive', 'proxy-connection', 'content-type', 'accept']
    if (!entries.length || entries.length > 30 || new Set(names).size !== names.length || entries.some(([name, value]) =>
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || typeof value !== 'string' || /[\r\n]/.test(value) || forbidden.includes(name.toLowerCase()) || name.toLowerCase().startsWith('mcp-'))) throw new Error('Invalid authentication headers')
  }
  private credentialName(name: string): string {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 128) throw new Error('Credential name is required')
    return name.trim()
  }
  private async credentialDetail(response: Response, connectorId: string, credentialId?: string): Promise<CredentialDetail> {
    const credential = await response.json() as ConnectorCredential
    const etag = response.headers.get('etag') ?? ''
    revision(etag, 'resource_revision_unavailable')
    if (!credential || credential.connector_id !== resourceId(connectorId) || credentialId && credential.id !== resourceId(credentialId) ||
      credential.user?.id?.toLowerCase() !== this.userId || !Number.isSafeInteger(credential.revision) || etag !== `"${credential.revision}"`) throw new Error('Invalid credential detail')
    resourceId(credential.id)
    return { credential, etag }
  }
  async credentials(id: string): Promise<ConnectorCredential[]> {
    const result = await this.api.request<{ items: ConnectorCredential[] }>(this.credentialPath(id))
    if (!Array.isArray(result?.items) || result.items.some(item => item.connector_id !== resourceId(id) || item.user?.id?.toLowerCase() !== this.userId)) throw new Error('Invalid credentials')
    return result.items
  }
  async credential(id: string, credentialId: string): Promise<CredentialDetail> {
    return this.credentialDetail(await this.fetchDetail(this.credentialPath(id, credentialId)), id, credentialId)
  }
  async createCredential(id: string, input: CredentialInput): Promise<CredentialDetail> {
    const name = this.credentialName(input?.name)
    this.credentialHeaders(input.http_headers)
    return this.credentialDetail(await this.fetchDetail(this.credentialPath(id), { method: 'POST', body: JSON.stringify({ name, http_headers: input.http_headers }) }), id)
  }
  async updateCredential(id: string, credentialId: string, input: CredentialPatch, etag: string): Promise<CredentialDetail> {
    const body: CredentialPatch = {}
    if (input?.name !== undefined) body.name = this.credentialName(input.name)
    if (input?.http_headers !== undefined) { this.credentialHeaders(input.http_headers); body.http_headers = input.http_headers }
    if (!Object.keys(body).length) throw new Error('Credential change is empty')
    return this.credentialDetail(await this.fetchDetail(this.credentialPath(id, credentialId), { method: 'PATCH', headers: revision(etag), body: JSON.stringify(body) }), id, credentialId)
  }
  async revokeCredential(id: string, credentialId: string, etag: string): Promise<void> {
    await this.api.fetch(this.credentialPath(id, credentialId), { method: 'DELETE', headers: revision(etag) })
  }
  testConnector(id: string, credentialId?: string) {
    return this.api.request<ConnectorTestResult>((credentialId ? this.credentialPath(id, credentialId) : endpoint('connector', id)) + '/test', 'POST')
  }
  async tools(id: string, credentialId?: string): Promise<MCPTool[]> {
    const result = await this.api.request<{ items: MCPTool[] }>((credentialId ? this.credentialPath(id, credentialId) : endpoint('connector', id)) + '/tools')
    if (!Array.isArray(result?.items)) throw new Error('Invalid connector tools')
    return result.items
  }
  async authorizeConnector(id: string, name: string, credentialId?: string, etag?: string) {
    const path = (credentialId ? this.credentialPath(id, credentialId) : endpoint('connector', id)) + '/oauth/authorizations'
    const response = await this.api.fetch(path, { method: 'POST', ...(credentialId ? { headers: revision(etag) } : { body: JSON.stringify({ name: this.credentialName(name) }) }) })
    const result = await response.json() as ConnectorAuthorization
    resourceId(result.id)
    httpUrl(result.authorization_url)
    return result
  }
  async authorization(id: string) {
    const result = await this.api.request<ConnectorAuthorizationStatus>('/api/v1/connector-authorizations/' + resourceId(id))
    // 服务端新增的状态原样透传：界面只对认识的终态收尾，其余继续轮询
    if (result?.id !== id || typeof result.status !== 'string' || !result.status) throw new Error('Invalid authorization status')
    return result
  }
}
