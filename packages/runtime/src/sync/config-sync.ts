import { EventEmitter } from 'node:events'
import type { AgentModel, ConfigStatus, CreateUserModelInput, GatewayKey, ModelCreateResult, ModelDirectory, SearchUsersResponse, ShareResourcesInput, UserModel, UserModelInput, UserSummary } from '@monkeyai/protocol'
import { MAX_MODELS_CREATE } from '@monkeyai/protocol/methods'
import { CHAT_PROTOCOLS, isChatModel } from '@monkeyai/protocol/models'
import { AgentApi, ApiError, Catalog, diagnosticUrl } from '../server/api.ts'
import { ResourceClient } from '../server/resource-client.ts'
import type { ResourceSync, ResourceKind } from './resources.ts'

const PROTOCOLS = new Set<string>(CHAT_PROTOCOLS)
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

function validImageConfig(value: AgentModel['image_config']): boolean {
  if (value === undefined) return true
  if (typeof value !== 'object' || value === null) return false
  if (value.qualities !== undefined && (!Array.isArray(value.qualities) || value.qualities.some(item => typeof item !== 'string'))) return false
  if (value.aspect_ratios !== undefined && !Array.isArray(value.aspect_ratios)) return false
  // 服务端新增的操作原样保留；客户端只按需使用认识的那几种
  if (value.operations !== undefined && (!Array.isArray(value.operations) || value.operations.some(item => typeof item !== 'string'))) return false
  return true
}

/** 未知模型只跳过自身，避免服务端新增类型让旧客户端整份目录失效。 */
function unsupportedModel(m: AgentModel): string | null {
  if (m.kind !== undefined && m.kind !== 'text' && m.kind !== 'image') return `kind ${m.kind}`
  if (m.kind === 'image' && m.protocol !== 'image_generation') return `kind/protocol ${m.kind}/${m.protocol}`
  if (m.protocol === 'image_generation' && m.kind !== undefined && m.kind !== 'image') return `kind/protocol ${m.kind}/${m.protocol}`
  if (!isChatModel(m) && m.protocol !== 'image_generation') return `protocol ${m.protocol}`
  return null
}

export function validateDirectory(value: unknown, currentUserId?: string, onSkip?: (id: string, reason: string) => void): ModelDirectory {
  const d = value as ModelDirectory
  if (!d || typeof d.version !== 'string' || !Array.isArray(d.models) || d.model_gateway?.authentication !== 'api_key') throw new Error('Invalid model directory')
  const url = new URL(d.model_gateway.base_url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid model gateway')
  const ids = new Set<string>()
  const models: AgentModel[] = []
  for (const [index, raw] of d.models.entries()) {
    if (!raw) throw new Error(`Invalid model directory entry #${index + 1}: expected a model object`)
    const m = raw
    // 身份不对无法可靠引用，整份目录不提交；其余字段有问题只跳过这一个模型
    if (typeof m.id !== 'string' || !m.id || ids.has(m.id)) throw new Error(`Invalid model directory entry #${index + 1}: id (missing or duplicate)`)
    ids.add(m.id)
    const invalid = [
      (typeof m.model !== 'string' || !m.model) && 'model',
      typeof m.display_name !== 'string' && 'display_name',
      // 归属只影响分组展示：不认识的取值由 models.ts 与 resourceCategory 兜底，编辑权限另由服务端详情校验
      (typeof m.ownership_type !== 'string' || !m.ownership_type) && 'ownership_type',
      m.user != null && typeof m.user.id !== 'string' && 'user.id',
    ].filter(Boolean)
    if (invalid.length) {
      onSkip?.(m.id, invalid.join(', '))
      continue
    }
    const unsupported = unsupportedModel(m)
    if (unsupported) {
      onSkip?.(m.id, unsupported)
      continue
    }
    // 能力不对的模型用不了，只跳过自身，不连累目录里的其他模型；免费模型的倍率可以是 0
    const multiplier = Number.isFinite(m.credit_multiplier) && m.credit_multiplier >= 0
    if (isChatModel(m)) {
      const broken = [
        (!Number.isSafeInteger(m.context_window_tokens) || m.context_window_tokens <= 0) && 'context_window_tokens',
        (!Number.isSafeInteger(m.max_output_tokens) || m.max_output_tokens <= 0) && 'max_output_tokens',
        typeof m.supports_vision !== 'boolean' && 'supports_vision',
        !multiplier && 'credit_multiplier',
      ].filter(Boolean)
      if (broken.length) {
        onSkip?.(m.id, 'capabilities ' + broken.join(', '))
        continue
      }
    } else if (m.context_window_tokens !== 0 || m.max_output_tokens !== 0 || !validImageConfig(m.image_config) || !multiplier) {
      onSkip?.(m.id, 'capabilities')
      continue
    }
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
  private modelsRunning: Promise<void> | null = null
  private state: ConfigStatus['state'] = 'idle'
  private error: string | null = null
  private stopped = false
  private keyInvalid = false
  private readonly skippedModels = new Set<string>()
  private readonly o: ConfigSyncOptions

  constructor(o: ConfigSyncOptions) {
    super()
    this.o = o
    this.resourceClient = new ResourceClient(o.api, o.userId)
    o.resources?.on('changed', (kind: string) => { if (!this.stopped) this.emit('resourcesChanged', kind) })
    o.resources?.on('status', () => { if (!this.stopped) this.emit('status') })
  }
  get serverUrl(): string {
    return diagnosticUrl(this.o.api.serverUrl)
  }
  get userId(): string {
    return this.o.userId
  }
  async refreshAfterMutation(kinds: ResourceKind[]): Promise<void> {
    await this.o.resources?.refreshAfterMutation(kinds)
  }
  models(): AgentModel[] {
    return this.directory.value?.models ?? []
  }
  imageModel(): AgentModel | null {
    return this.models().find(model => model.kind === 'image') ?? null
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
    this.o.resources?.stop()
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
    await Promise.allSettled([this.refreshModels(), this.o.resources?.refresh()])
  }
  /** 每五分钟刷一次目录，同一条只报一次，诊断里能查到「为什么这个模型没出现」 */
  private reportSkipped(id: string, reason: string): void {
    const key = id + ':' + reason
    if (this.skippedModels.has(key)) return
    this.skippedModels.add(key)
    this.o.log?.(`模型目录跳过 ${id}：${reason}`)
  }

  private refreshModels(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (this.modelsRunning) return this.modelsRunning
    this.state = 'syncing'
    const task = (async () => {
      let changed = false
      const errors: string[] = []
      try {
        changed = await this.directory.refreshList(this.o.api, '/api/v1/models', 'models', value => validateDirectory(value, this.userId, (id, reason) => this.reportSkipped(id, reason)))
      } catch (error) {
        errors.push((error as Error).message)
      }
      if (!this.stopped && this.directory.value) {
        try { changed = (await this.ensureKey()) || changed }
        catch (error) { errors.push(`调用密钥：${(error as Error).message}`) }
      }
      this.error = errors.join('; ') || null
      this.state = this.error ? 'error' : 'ok'
      if (this.error) this.o.log?.(this.error)
      if (!this.stopped) { if (changed) this.emit('changed'); this.emit('status') }
    })().finally(() => { if (this.modelsRunning === task) this.modelsRunning = null })
    this.modelsRunning = task
    return task
  }

  async getModel(id: string): Promise<UserModel> {
    const item = await this.o.api.request<UserModel>(`/api/v1/models/${encodeURIComponent(id)}`)
    if (item.ownership_type !== 'user' || item.user?.id !== this.userId || item.id !== id) throw new Error('Model is not owned by the current user')
    return item
  }
  async saveModel(id: string | null, input: UserModelInput): Promise<UserModel> {
    const body = validateModelInput(input, !id)
    // 服务端仍是授权的最终执行方；读取编辑详情也验证所有权。
    if (id) await this.getModel(id)
    const item = await this.o.api.request<UserModel>(id ? `/api/v1/models/${encodeURIComponent(id)}` : '/api/v1/models', id ? 'PUT' : 'POST', body)
    if (this.modelsRunning) await this.modelsRunning
    await this.refreshModels()
    return item
  }
  /** 批量新建：先把每条都按单条规则校验完，任一条不合法就一条都不建；然后逐条 POST 汇报结果，目录只刷新一次 */
  async createModels(inputs: CreateUserModelInput[]): Promise<ModelCreateResult[]> {
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > MAX_MODELS_CREATE) throw new Error(`Provide 1–${MAX_MODELS_CREATE} models`)
    const bodies = inputs.map(input => validateModelInput(input, true))
    const results: ModelCreateResult[] = []
    for (const [index, body] of bodies.entries()) {
      try {
        const item = await this.o.api.request<UserModel>('/api/v1/models', 'POST', body)
        results.push({ index, id: item?.id })
      } catch (error) {
        results.push({ index, error: error instanceof Error ? error.message : String(error) })
      }
    }
    if (this.modelsRunning) await this.modelsRunning
    await this.refreshModels()
    return results
  }
  async deleteModel(id: string): Promise<void> {
    await this.getModel(id)
    await this.o.api.request(`/api/v1/models/${encodeURIComponent(id)}`, 'DELETE')
    if (this.modelsRunning) await this.modelsRunning
    await this.refreshModels()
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
      if (!user || typeof user.name !== 'string') throw new Error('Invalid user search response')
      const id = resourceId(user.id)
      // email 在契约里是可选的，没有邮箱的用户照样可以被共享
      if (id !== this.userId.toLowerCase() && !users.has(id)) users.set(id, { id, name: user.name, ...(typeof user.email === 'string' ? { email: user.email } : {}) })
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
    if (this.modelsRunning) await this.modelsRunning
    await this.refreshModels()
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
      // 404：密钥已被删除；401 / 403：密钥被服务端撤销或无权轮换。都当作本地密钥失效，清掉后重新创建一把。
      // 递归时 key 为 null，再失败就直接抛给 refresh 记入状态，不会无限重试。
      if (key && error instanceof ApiError && (error.status === 404 || error.status === 401 || error.status === 403)) {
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
    this.o.resources?.stop()
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.running) await this.running
    const key = this.o.keys.get()
    this.keyInvalid = true
    await this.o.keys.set(null)
    if (key) await this.o.api.request(`/api/v1/api-keys/${encodeURIComponent(key.id)}`, 'DELETE').catch(() => {})
  }
}
