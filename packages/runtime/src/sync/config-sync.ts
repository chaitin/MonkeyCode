import { EventEmitter } from 'node:events'
import type { AgentModel, ConfigStatus, GatewayKey, ModelDirectory, SearchUsersResponse, ShareResourcesInput, UserModel, UserModelInput, UserSummary } from '@monkeyai/protocol'
import { AgentApi, ApiError, Catalog, diagnosticUrl } from '../server/api.ts'
import { ResourceClient } from '../server/resource-client.ts'
import type { ResourceSync } from './resources.ts'

const PROTOCOLS = new Set(['openai_chat_completions', 'openai_responses', 'anthropic'])
const POLL_MS = 5 * 60_000
const ROTATE_BEFORE_MS = 14 * 24 * 60 * 60_000
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function resourceId(value: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error('Invalid resource or user ID')
  return value.toLowerCase()
}

export interface GatewayKeyStore {
  get(): GatewayKey | null
  set(key: GatewayKey | null): Promise<void>
}

export interface ConfigSyncOptions {
  api: AgentApi
  userId: string
  deviceName: string
  keys: GatewayKeyStore
  resources?: ResourceSync
  log?: (line: string) => void
}

export function validateModelInput(value: UserModelInput, creating: boolean): UserModelInput {
  if (!value || !PROTOCOLS.has(value.protocol)) throw new Error('Invalid model protocol')
  if (!value.model_id?.trim() || !value.display_name?.trim()) throw new Error('Model and display name are required')
  const url = new URL(value.base_url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid upstream URL')
  const c = value.advanced_config
  if (
    !c ||
    !Number.isSafeInteger(c.context_window_tokens) ||
    c.context_window_tokens <= 0 ||
    !Number.isSafeInteger(c.max_output_tokens) ||
    c.max_output_tokens <= 0 ||
    typeof c.supports_vision !== 'boolean'
  )
    throw new Error('Invalid model capabilities')
  if (value.api_key !== undefined && typeof value.api_key !== 'string') throw new Error('Invalid API key')
  if (creating && !value.api_key?.trim()) throw new Error('API key is required')
  return {
    model_id: value.model_id.trim(),
    display_name: value.display_name.trim(),
    protocol: value.protocol,
    base_url: value.base_url.trim().replace(/\/+$/, ''),
    advanced_config: { context_window_tokens: c.context_window_tokens, max_output_tokens: c.max_output_tokens, supports_vision: c.supports_vision },
    ...(value.api_key === undefined ? {} : { api_key: value.api_key }),
  }
}

// Model API responses can carry the owner as user.id or owner_user_id.
// Normalize at the boundary so grouping and ownership checks use the same ID.
function normalizeModelOwner<T extends { ownership_type: string; owner_user_id: string }>(item: T, currentUserId?: string): T {
  const wire = item as T & { user?: UserSummary; creator?: UserSummary }
  const user = wire.user
  if (typeof user?.id !== 'string') return item
  const ownerId = item.owner_user_id ?? user.id
  return {
    ...item,
    owner_user_id: ownerId,
    ...(currentUserId && item.ownership_type === 'user' && ownerId !== currentUserId && !wire.creator && user.id === ownerId && typeof user.name === 'string'
      ? { creator: { id: user.id, name: user.name, ...(typeof user.email === 'string' ? { email: user.email } : {}) } }
      : {}),
  }
}

export function validateDirectory(value: unknown, currentUserId?: string): ModelDirectory {
  const d = value as ModelDirectory
  if (!d || typeof d.version !== 'string' || !Array.isArray(d.models) || d.model_gateway?.authentication !== 'api_key') throw new Error('Invalid model directory')
  const url = new URL(d.model_gateway.base_url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid model gateway')
  const ids = new Set<string>()
  const models: AgentModel[] = []
  for (const [index, raw] of d.models.entries()) {
    if (!raw) throw new Error(`Invalid model directory entry #${index + 1}: expected a model object`)
    const m = normalizeModelOwner(raw, currentUserId)
    const invalid = [
      (typeof m.id !== 'string' || !m.id || ids.has(m.id)) && 'id (missing or duplicate)',
      (typeof m.model !== 'string' || !m.model) && 'model',
      typeof m.display_name !== 'string' && 'display_name',
      !PROTOCOLS.has(m.protocol) && 'protocol',
      !['system', 'user'].includes(m.ownership_type) && 'ownership_type',
      typeof m.owner_user_id !== 'string' && 'owner_user_id / user.id',
    ].filter(Boolean)
    if (invalid.length) throw new Error(`Invalid model directory entry #${index + 1}: ${invalid.join(', ')}`)
    if (
      !Number.isSafeInteger(m.context_window_tokens) ||
      m.context_window_tokens <= 0 ||
      !Number.isSafeInteger(m.max_output_tokens) ||
      m.max_output_tokens <= 0 ||
      typeof m.supports_vision !== 'boolean' ||
      !Number.isFinite(m.credit_multiplier) ||
      m.credit_multiplier <= 0
    )
      throw new Error('Invalid model capabilities')
    ids.add(m.id)
    models.push(m)
  }
  return { ...d, models }
}

/** 配置目录只在内存中；个人模型增删改同步请求服务端，没有本地模型库或待上传队列。 */
export class ConfigSync extends EventEmitter {
  readonly resourceClient: ResourceClient
  private readonly directory = new Catalog<ModelDirectory>()
  private timer: ReturnType<typeof setInterval> | null = null
  private running: Promise<void> | null = null
  private state: ConfigStatus['state'] = 'idle'
  private error: string | null = null
  private stopped = false
  private keyInvalid = false
  private readonly o: ConfigSyncOptions

  constructor(o: ConfigSyncOptions) {
    super()
    this.o = o
    this.resourceClient = new ResourceClient(o.api, o.userId)
  }
  get serverUrl(): string {
    return diagnosticUrl(this.o.api.serverUrl)
  }
  get userId(): string {
    return this.o.userId
  }
  async refreshAfterMutation(): Promise<void> {
    if (this.running) await this.running
    await this.refresh()
  }
  models(): AgentModel[] {
    return this.directory.value?.models ?? []
  }
  gateway() {
    return this.directory.value?.model_gateway ?? null
  }
  key(): GatewayKey | null {
    const key = this.o.keys.get()
    return !this.keyInvalid && key && (!key.expires_at || Date.parse(key.expires_at) > Date.now()) ? key : null
  }
  status(): ConfigStatus {
    const key = this.key()
    return {
      state: this.state,
      version: this.directory.value?.version ?? null,
      fetchedAt: this.directory.fetchedAt,
      gatewayBaseUrl: this.gateway()?.base_url ?? null,
      keyPrefix: key?.key_prefix ?? null,
      keyExpiresAt: key?.expires_at ?? null,
      error: this.error,
    }
  }
  start(): void {
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), POLL_MS)
  }
  stop(): void {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.o.api.stop()
  }
  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.running) return this.running
    this.running = this.doRefresh().finally(() => {
      this.running = null
    })
    return this.running
  }
  private async doRefresh(): Promise<void> {
    this.state = 'syncing'
    let changed = false
    const errors: string[] = []
    // 各目录独立刷新：技能下载失败不会阻止模型更新。
    const results = await Promise.allSettled([this.directory.refresh(this.o.api, '/api/v1/models', value => validateDirectory(value, this.userId)), this.o.resources?.refresh() ?? Promise.resolve(false)])
    for (const result of results) {
      if (result.status === 'fulfilled') changed ||= result.value
      else errors.push((result.reason as Error).message)
    }
    if (this.o.resources?.lastError) errors.push(this.o.resources.lastError)
    if (!this.stopped && this.directory.value) {
      try {
        changed = (await this.ensureKey()) || changed
      } catch (error) {
        errors.push(`调用密钥：${(error as Error).message}`)
      }
    }
    this.error = errors.join('; ') || null
    this.state = this.error ? 'error' : 'ok'
    if (this.error) this.o.log?.(this.error)
    if (!this.stopped) {
      if (changed) this.emit('changed')
      this.emit('status')
    }
  }

  async getModel(id: string): Promise<UserModel> {
    const item = normalizeModelOwner(await this.o.api.request<UserModel>(`/api/v1/models/${encodeURIComponent(id)}`), this.userId)
    if (item.ownership_type !== 'user' || item.owner_user_id !== this.userId || item.id !== id) throw new Error('Model is not owned by the current user')
    return item
  }
  async saveModel(id: string | null, input: UserModelInput): Promise<UserModel> {
    const body = validateModelInput(input, !id)
    // 服务端仍是授权的最终执行方；读取编辑详情也验证所有权。
    if (id) await this.getModel(id)
    const item = normalizeModelOwner(await this.o.api.request<UserModel>(id ? `/api/v1/models/${encodeURIComponent(id)}` : '/api/v1/models', id ? 'PUT' : 'POST', body), this.userId)
    if (this.running) await this.running
    await this.refresh()
    return item
  }
  async deleteModel(id: string): Promise<void> {
    await this.getModel(id)
    await this.o.api.request(`/api/v1/models/${encodeURIComponent(id)}`, 'DELETE')
    if (this.running) await this.running
    await this.refresh()
  }

  async searchUsers(query: string, limit = 20): Promise<UserSummary[]> {
    if (typeof query !== 'string') throw new Error('Invalid user search query')
    const q = query.trim()
    if (!q || Buffer.byteLength(q, 'utf8') > 200) throw new Error('User search query must be 1–200 bytes')
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('User search limit must be 1–100')
    const params = new URLSearchParams({ q, limit: String(limit) })
    const response = await this.o.api.request<SearchUsersResponse>('/api/v1/users?' + params)
    if (!response || !Array.isArray(response.users)) throw new Error('Invalid user search response')
    const users = new Map<string, UserSummary>()
    for (const user of response.users) {
      if (!user || typeof user.name !== 'string' || typeof user.email !== 'string') throw new Error('Invalid user search response')
      const id = resourceId(user.id)
      if (id !== this.userId.toLowerCase() && !users.has(id)) users.set(id, { id, name: user.name, email: user.email })
    }
    return [...users.values()].slice(0, limit)
  }

  async getModelRecipients(id: string): Promise<UserSummary[]> {
    id = resourceId(id)
    const model = await this.getModel(id)
    if (!Array.isArray(model.authorization?.user_ids)) throw new Error('Invalid model sharing response')
    const users = new Map((this.models().find((item) => item.id === id)?.shared_users ?? []).map((user) => [user.id.toLowerCase(), user]))
    // 目录不返回已删除用户，但已有授权仍需允许撤销。缺少姓名时保留 ID。
    return [...new Set(model.authorization.user_ids.map(resourceId))].map((userId) => {
      const user = users.get(userId)
      return { id: userId, name: user?.name || userId, ...(user?.email ? { email: user.email } : {}) }
    })
  }

  async shareModel(id: string, userIds: string[]): Promise<void> {
    await this.changeModelSharing(id, userIds, 'POST')
  }

  async revokeModelShare(id: string, userIds: string[]): Promise<void> {
    await this.changeModelSharing(id, userIds, 'DELETE')
  }

  private async changeModelSharing(id: string, userIds: string[], method: 'POST' | 'DELETE'): Promise<void> {
    id = resourceId(id)
    if (!Array.isArray(userIds) || userIds.length < 1 || userIds.length > 100) throw new Error('Select 1–100 users')
    const recipients = [...new Set(userIds.map(resourceId))]
    if (method === 'POST' && recipients.includes(this.userId.toLowerCase())) throw new Error('Cannot share a model with yourself')
    // 接收方不可转共享；请求写入前再次读取详情验证所有权。
    await this.getModel(id)
    const body: ShareResourcesInput = { resources: [{ type: 'model', id }], user_ids: recipients }
    await this.o.api.request<void>('/api/v1/resources/shares', method, body)
    if (this.running) await this.running
    await this.refresh()
  }

  private async ensureKey(): Promise<boolean> {
    const key = this.keyInvalid ? null : this.o.keys.get()
    if (key && (!key.expires_at || Date.parse(key.expires_at) - Date.now() >= ROTATE_BEFORE_MS)) return false
    let created: GatewayKey
    try {
      created = await this.o.api.request<GatewayKey>(
        key ? `/api/v1/api-keys/${encodeURIComponent(key.id)}/rotate` : '/api/v1/api-keys',
        'POST',
        key
          ? undefined
          : {
              name: `MonkeyAI Desktop · ${this.o.deviceName}`,
              scopes: ['model:invoke', 'mcp:invoke'],
              expires_in_days: 365,
            },
      )
    } catch (error) {
      if (key && error instanceof ApiError && error.status === 404) {
        this.keyInvalid = true
        await this.o.keys.set(null)
        return this.ensureKey()
      }
      throw error
    }
    if (!created.id || !created.api_key) throw new Error('Invalid gateway key response')
    await this.o.keys.set(created)
    this.keyInvalid = false
    return true
  }
  /** 先停止刷新并等待当前请求结束，再清除本地凭据，避免退出期间重新创建密钥。 */
  async revokeKey(): Promise<void> {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.running) await this.running
    const key = this.o.keys.get()
    this.keyInvalid = true
    await this.o.keys.set(null)
    if (key) await this.o.api.request(`/api/v1/api-keys/${encodeURIComponent(key.id)}`, 'DELETE').catch(() => {})
  }
}
