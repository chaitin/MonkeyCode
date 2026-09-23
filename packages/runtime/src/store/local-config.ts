import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { open, seal } from '../crypto.ts'
import type { EngineMcpServer } from '../engines/types.ts'
import { readJson, writeJson } from './files.ts'
import type { ComposerDraft, DraftBook, DraftTarget, LocalMcpServer, MediaModel, MediaModelInput, ModelThinking, ResourcePreferences, ResourcePreferenceChange } from '@monkeyai/protocol'
import { isInfrastructureTool, migrateToolFilter } from '@monkeyai/protocol'
import { toolFilter } from '../engines/ohmyagent/config.ts'
import { resourceId } from '../server/resource-client.ts'
import { localMcpFile, localRulesFile } from './resource-paths.ts'
import { writeText } from './files.ts'
import { connectorName } from '../sync/resources.ts'

export interface McpServer extends EngineMcpServer {}

export interface ProfilePreferences {
  /** 最近成功新建会话或切换时选用的模型；沿用旧字段兼容已有默认选择。 */
  default_model_id?: string | null
  additional_directories?: string[]
  last_workspace?: string
  model_thinking?: Record<string, ModelThinking>
  resources?: ResourcePreferences
  skillSelectionVersion?: 2
  display?: DisplayPreferences
  default_media_model_id?: string | null
}

/** 纯展示偏好：不下发给引擎，只决定运行时给客户端送什么 */
export interface DisplayPreferences {
  /** 工具批次小结与执行进度条。引擎无论如何都会生成它们，这里只决定要不要显示 */
  tool_summaries?: boolean
}

export function validateResourcePreferences(value: ResourcePreferences): ResourcePreferences {
  const flags = (input: Record<string, boolean>): Record<string, boolean> => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid resource choices')
    for (const [key, enabled] of Object.entries(input)) if (!key || key.length > 256 || typeof enabled !== 'boolean') throw new Error('Invalid resource choice')
    return { ...input }
  }
  if (!value?.tool_states || typeof value.tool_states !== 'object' || Array.isArray(value.tool_states)) throw new Error('Invalid tool choices')
  if (!value.connector_bindings || typeof value.connector_bindings !== 'object' || Array.isArray(value.connector_bindings)) throw new Error('Invalid credential choices')
  const connector_bindings = Object.fromEntries(Object.entries(value.connector_bindings).map(([id, credential]) => [resourceId(id), resourceId(credential)]))
  return { enabled: flags(value.enabled), tool_states: Object.fromEntries(Object.entries(value.tool_states).map(([id, tools]) => [id, flags(tools)])), builtin_tools: toolFilter(value.builtin_tools), connector_bindings }
}

export function changeResourcePreferences(previous: ResourcePreferences, change: ResourcePreferenceChange): ResourcePreferences {
  if (!change || change.kind !== 'connector_credential' && change.kind !== 'skill_selection' && typeof change.enabled !== 'boolean') throw new Error('Invalid resource choice')
  const key = (value: string) => {
    if (typeof value !== 'string' || !value || value.length > 256 || value !== value.trim()) throw new Error('Invalid resource identity')
    return value
  }
  const next = structuredClone(previous)
  switch (change.kind) {
    case 'skill_selection': {
      if (!Array.isArray(change.ids) || change.ids.length > 10000) throw new Error('Invalid skill selection')
      for (const id of Object.keys(next.enabled)) if (id.startsWith('skill/')) delete next.enabled[id]
      for (const id of change.ids) { if (!key(id).startsWith('skill/')) throw new Error('Invalid skill identity'); next.enabled[id] = true }
      break
    }
    case 'connector_credential': {
      const id = resourceId(change.connectorId), credential = resourceId(change.credentialId), name = connectorName(id)
      if (next.connector_bindings[id] !== credential) delete next.tool_states[name]
      next.connector_bindings[id] = credential
      next.enabled['mcp/' + name] = true
      break
    }
    case 'resource': next.enabled = { ...next.enabled, [key(change.id)]: change.enabled }; break
    case 'mcp_tool': {
      const server = key(change.server)
      next.tool_states = { ...next.tool_states, [server]: { ...next.tool_states[server], [key(change.name)]: change.enabled } }
      break
    }
    case 'builtin_tool': {
      const name = key(change.name)
      if (isInfrastructureTool(name)) throw new Error('Invalid builtin tool name')
      if (change.enabled && next.builtin_tools.whitelist?.length) next.builtin_tools.whitelist.push(name)
      next.builtin_tools.blacklist = change.enabled ? (next.builtin_tools.blacklist ?? []).filter(n => n !== name) : [...(next.builtin_tools.blacklist ?? []), name]
      break
    }
    default: throw new Error('Invalid resource choice kind')
  }
  next.builtin_tools = migrateToolFilter(next.builtin_tools)
  return validateResourcePreferences(next)
}

/** 草稿上限：正常输入远到不了，超了说明不是人打出来的，直接拒绝而不是截断 */
const MAX_DRAFT_TEXT = 200_000
const MAX_DRAFT_FILES = 100

const draftKey = (target: DraftTarget): string => ('sessionId' in target ? target.sessionId : target.newSession)

export function validateDraft(draft: ComposerDraft): ComposerDraft | null {
  const text = typeof draft?.text === 'string' ? draft.text : ''
  if (text.length > MAX_DRAFT_TEXT) throw new Error('Draft too large')
  const input = Array.isArray(draft?.files) ? draft.files : []
  if (input.length > MAX_DRAFT_FILES) throw new Error('Too many draft files')
  const files = input.map((file) => {
    if (!file || typeof file.name !== 'string' || typeof file.uri !== 'string') throw new Error('Invalid draft file')
    return { name: file.name, uri: file.uri, ...(typeof file.size === 'number' ? { size: file.size } : {}) }
  })
  // 空草稿等于没有草稿，不留空壳
  return text || files.length ? { text, files } : null
}

/** 读盘时宽容：单条坏了就当它不存在，不因为一条草稿读不出来丢掉整份 */
function readDraft(value: unknown): ComposerDraft | null {
  try {
    return validateDraft(value as ComposerDraft)
  } catch {
    return null
  }
}

/** 本机偏好和本地 MCP。模型定义由服务端管理，不在这里保存。 */
export class LocalConfig {
  private readonly prefsFile: string
  private readonly draftsFile: string
  private readonly mcpFile: string
  private readonly mediaModelsFile: string
  private readonly key: Buffer
  /** 密钥只在本进程内存里（stdio 模式没有 MONKEYAI_DATA_KEY）：能解密什么都不会有，也不允许写加密文件 */
  private readonly ephemeralKey: boolean

  readonly profileDir: string
  constructor(profileDir: string, dataKey: Buffer, options: { ephemeralKey?: boolean } = {}) {
    this.profileDir = profileDir
    this.prefsFile = join(profileDir, 'prefs.json')
    this.draftsFile = join(profileDir, 'drafts.json')
    this.mcpFile = localMcpFile(profileDir)
    this.mediaModelsFile = join(profileDir, 'media-models.json')
    this.key = dataKey
    this.ephemeralKey = Boolean(options.ephemeralKey)
  }

  preferences(): ProfilePreferences {
    return readJson<ProfilePreferences>(this.prefsFile) ?? {}
  }
  patchPreferences(patch: Partial<ProfilePreferences>): void {
    writeJson(this.prefsFile, { ...this.preferences(), ...patch })
  }
  defaultModel(): string | null {
    return this.preferences().default_model_id ?? null
  }
  setDefaultModel(id: string | null): void {
    this.patchPreferences({ default_model_id: id })
  }
  modelThinking(): Record<string, ModelThinking> {
    return this.preferences().model_thinking ?? {}
  }
  rememberThinking(model: string, thinking: ModelThinking): void {
    this.patchPreferences({ model_thinking: { ...this.modelThinking(), [model]: { ...thinking } } })
  }
  additionalDirectories(): string[] {
    return this.preferences().additional_directories ?? []
  }
  setAdditionalDirectories(dirs: string[]): string[] {
    if (!Array.isArray(dirs) || dirs.some((d) => typeof d !== 'string')) throw new Error('Invalid directories')
    const clean = [...new Set(dirs.map((d) => d.trim()).filter(Boolean))]
    this.patchPreferences({ additional_directories: clean })
    return clean
  }
  myRules(): string {
    const path = localRulesFile(this.profileDir)
    return existsSync(path) ? readFileSync(path, 'utf8') : ''
  }
  setMyRules(content: string): void {
    if (content.trim()) writeText(localRulesFile(this.profileDir), content)
    else rmSync(localRulesFile(this.profileDir), { force: true })
  }
  resourcePreferences(): ResourcePreferences {
    const value = this.preferences().resources
    return { enabled: value?.enabled ?? {}, tool_states: value?.tool_states ?? {}, builtin_tools: migrateToolFilter(value?.builtin_tools ?? {}), connector_bindings: value?.connector_bindings ?? {} }
  }
  setResourcePreferences(value: ResourcePreferences): ResourcePreferences {
    const clean = validateResourcePreferences(value)
    this.patchPreferences({ resources: clean, skillSelectionVersion: 2 })
    return clean
  }
  displayPreferences(): Required<DisplayPreferences> {
    return { tool_summaries: this.preferences().display?.tool_summaries ?? true }
  }
  setDisplayPreferences(patch: DisplayPreferences): Required<DisplayPreferences> {
    if (patch.tool_summaries !== undefined && typeof patch.tool_summaries !== 'boolean') throw new Error('Invalid display preference')
    this.patchPreferences({ display: { ...this.displayPreferences(), ...patch } })
    return this.displayPreferences()
  }
  defaultMediaModel(): string | null {
    return this.preferences().default_media_model_id ?? null
  }
  setDefaultMediaModel(id: string | null): void {
    if (id !== null && !this.mediaModels().some(model => model.id === id)) throw new Error('Unknown media model')
    this.patchPreferences({ default_media_model_id: id })
  }
  mediaModels(): Array<MediaModelInput & { id: string; api_key: string }> {
    const value = readJson<{ ciphertext: string; nonce: string }>(this.mediaModelsFile)
    if (!value) return []
    const models = JSON.parse(open(this.key, { ciphertext: Buffer.from(value.ciphertext, 'base64'), nonce: Buffer.from(value.nonce, 'base64') })) as Array<MediaModelInput & { id: string; api_key: string }>
    return models.map(validateMediaModel)
  }
  mediaModelView(): MediaModel[] {
    return this.mediaModels().map(({ api_key, ...model }) => ({ ...model, api_key_configured: Boolean(api_key) }))
  }
  saveMediaModel(input: MediaModelInput, id?: string): MediaModel {
    if (this.ephemeralKey) throw new Error('MONKEYAI_DATA_KEY is required to save media model configuration')
    const models = this.mediaModels()
    const index = id ? models.findIndex(model => model.id === id) : -1
    if (id && index < 0) throw new Error('Unknown media model')
    const previous = index >= 0 ? models[index] : undefined
    const value = validateMediaModel({ ...input, id: id ?? randomUUID(), api_key: input.api_key?.trim() || previous?.api_key || '' })
    if (!value.api_key) throw new Error('Media model API key is required')
    if (index >= 0) models[index] = value
    else models.push(value)
    const sealed = seal(this.key, JSON.stringify(models))
    writeJson(this.mediaModelsFile, { ciphertext: sealed.ciphertext.toString('base64'), nonce: sealed.nonce.toString('base64') })
    if (!this.defaultMediaModel()) this.patchPreferences({ default_media_model_id: value.id })
    const { api_key, ...view } = value
    return { ...view, api_key_configured: Boolean(api_key) }
  }
  deleteMediaModel(id: string): void {
    if (this.ephemeralKey) throw new Error('MONKEYAI_DATA_KEY is required to save media model configuration')
    const models = this.mediaModels()
    const next = models.filter(model => model.id !== id)
    if (next.length === models.length) throw new Error('Unknown media model')
    if (next.length) {
      const sealed = seal(this.key, JSON.stringify(next))
      writeJson(this.mediaModelsFile, { ciphertext: sealed.ciphertext.toString('base64'), nonce: sealed.nonce.toString('base64') })
    } else rmSync(this.mediaModelsFile, { force: true })
    if (this.defaultMediaModel() === id) this.patchPreferences({ default_media_model_id: next[0]?.id ?? null })
  }
  lastWorkspace(): string {
    return this.preferences().last_workspace ?? ''
  }
  setLastWorkspace(path: string): void {
    this.patchPreferences({ last_workspace: path })
  }

  // 输入框草稿。单独一个文件：每敲几个字就要存一次，不该把 prefs.json 跟着重写。
  // 内容只在本机，删除会话时连同它的草稿一起丢掉。
  drafts(): DraftBook {
    const value = readJson<Partial<DraftBook>>(this.draftsFile)
    const book = (input: unknown): Record<string, ComposerDraft> => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
      return Object.fromEntries(Object.entries(input as Record<string, unknown>).flatMap(([key, draft]) => {
        const clean = readDraft(draft)
        return clean ? [[key, clean] as const] : []
      }))
    }
    return { sessions: book(value?.sessions), newSessions: book(value?.newSessions) }
  }
  setDraft(target: DraftTarget, draft: ComposerDraft | null): DraftBook {
    const key = draftKey(target)
    const book = this.drafts()
    const group = 'sessionId' in target ? book.sessions : book.newSessions
    const clean = draft === null ? null : validateDraft(draft)
    if (clean) group[key] = clean
    else delete group[key]
    this.writeDrafts(book)
    return book
  }
  /** 会话删了，它的草稿也没有意义了 */
  forgetSessionDraft(sessionId: string): void {
    const book = this.drafts()
    if (!(sessionId in book.sessions)) return
    delete book.sessions[sessionId]
    this.writeDrafts(book)
  }
  private writeDrafts(book: DraftBook): void {
    if (Object.keys(book.sessions).length === 0 && Object.keys(book.newSessions).length === 0) {
      rmSync(this.draftsFile, { force: true })
      return
    }
    writeJson(this.draftsFile, book)
  }

  /** 严格读取：文件存在但读不出来就抛错，供编辑路径拒绝覆盖。 */
  listMcp(): McpServer[] {
    const value = readJson<{ ciphertext: string; nonce: string }>(this.mcpFile)
    if (!value) return []
    // 解密失败不能被当成空配置，否则下一次保存会覆盖用户的凭证。
    return JSON.parse(open(this.key, { ciphertext: Buffer.from(value.ciphertext, 'base64'), nonce: Buffer.from(value.nonce, 'base64') })) as McpServer[]
  }
  private readMcp(): { servers: McpServer[]; error: string | null } {
    try {
      return { servers: this.listMcp(), error: null }
    } catch (error) {
      return { servers: [], error: '本机 MCP 配置无法读取（数据密钥不匹配或文件损坏）：' + (error as Error).message }
    }
  }
  /** 运行用途的宽松读取：读不出来按没有本机 MCP 处理，原因由 mcpError() 给界面展示；文件本身不动。 */
  mcpConfig(): EngineMcpServer[] {
    return this.readMcp().servers
  }
  mcpError(): string | null {
    return this.readMcp().error
  }
  /** 给客户端看的形状：headers/env 的值全部遮蔽，只告诉它哪些键在磁盘上有值。凭据不进 renderer（不变量 5）。 */
  mcpView(): LocalMcpServer[] {
    return this.mcpConfig().map((server) => maskMcpServer(server))
  }
  /**
   * 保存本机 MCP。客户端拿到的是遮蔽后的视图，所以同名服务器里值为空串的 header/env 键表示"保留磁盘上的值"，
   * 非空覆盖，传入里没有的键即删除；改名后的服务器不继承旧值。
   */
  setMcp(servers: McpServer[]): McpServer[] {
    if (!Array.isArray(servers)) throw new Error('Invalid MCP configuration')
    if (this.ephemeralKey) throw new Error('MONKEYAI_DATA_KEY is required to save local MCP configuration: without it nothing encrypted can be persisted')
    const failure = this.mcpError()
    if (failure) throw new Error('本机 MCP 配置无法读取，拒绝覆盖已保存的凭证；请恢复数据密钥或删除该文件后重试。' + failure)
    const stored = new Map(this.listMcp().map((s) => [s.name, s]))
    const names = new Set<string>()
    const clean = servers.map((s) => {
      const name = s.name?.trim()
      if (!name || /[\s/]/.test(name) || name.includes('__') || names.has(name)) throw new Error('MCP names must be nonempty and unique without spaces, slashes or double underscores')
      if (name === 'monkeyai_browser') throw new Error('monkeyai_browser is reserved for the desktop browser')
      names.add(name)
      if (s.transport !== 'stdio' && s.transport !== 'streamable-http') throw new Error('Invalid MCP transport')
      const { scope: _scope, origin: _origin, maskedKeys: _masked, ...definition } = s as McpServer & { scope?: unknown; origin?: unknown; maskedKeys?: unknown }
      const previous = stored.get(name)
      return {
        ...definition,
        name,
        ...(definition.headers ? { headers: mergeSecrets(definition.headers, previous?.headers) } : {}),
        ...(definition.env ? { env: mergeSecrets(definition.env, previous?.env) } : {}),
      }
    })
    const value = seal(this.key, JSON.stringify(clean))
    writeJson(this.mcpFile, { ciphertext: value.ciphertext.toString('base64'), nonce: value.nonce.toString('base64') })
    return clean
  }
}

/** 空串表示保留旧值；没有旧值的空串照写（新服务器或新键） */
function mergeSecrets(incoming: Record<string, string>, previous: Record<string, string> | undefined): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const [key, value] of Object.entries(incoming)) merged[key] = value === '' && previous?.[key] ? previous[key] : value
  return merged
}

function validateMediaModel(value: MediaModelInput & { id: string; api_key: string }): MediaModelInput & { id: string; api_key: string } {
  if (!value || typeof value !== 'object' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value.id) || typeof value.display_name !== 'string' || !value.display_name.trim() || !['agnes', 'grok'].includes(value.protocol) || typeof value.model !== 'string' || !value.model.trim() || typeof value.base_url !== 'string' || typeof value.api_key !== 'string') throw new Error('Invalid media model')
  const url = new URL(value.base_url)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Invalid media model URL')
  if (!Array.isArray(value.operations) || !value.operations.includes('generate_image') || value.operations.some(operation => !['generate_image', 'edit_image', 'remove_background', 'extract_layers', 'upscale_image'].includes(operation))) throw new Error('Invalid media model operations')
  if (value.default_parameters !== undefined && (!value.default_parameters || typeof value.default_parameters !== 'object' || Array.isArray(value.default_parameters))) throw new Error('Invalid media model parameters')
  return { ...value, display_name: value.display_name.trim(), model: value.model.trim(), base_url: value.base_url.replace(/\/+$/, ''), api_key: value.api_key.trim(), operations: [...new Set(value.operations)], ...(value.default_parameters ? { default_parameters: { ...value.default_parameters } } : {}) }
}

export function maskMcpServer(server: McpServer): LocalMcpServer {
  const blank = (values: Record<string, string> | undefined) => (values ? Object.fromEntries(Object.keys(values).map((key) => [key, ''])) : undefined)
  const filled = (values: Record<string, string> | undefined) => Object.entries(values ?? {}).filter(([, value]) => value !== '').map(([key]) => key)
  return {
    ...server,
    ...(server.headers ? { headers: blank(server.headers) } : {}),
    ...(server.env ? { env: blank(server.env) } : {}),
    maskedKeys: { headers: filled(server.headers), env: filled(server.env) },
  }
}
