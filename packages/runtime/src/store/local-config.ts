import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { open, seal } from '../crypto.ts'
import type { EngineMcpServer } from '../engines/types.ts'
import { readJson, writeJson } from './files.ts'
import type { LocalMcpServer, ModelThinking, ResourcePreferences, ResourcePreferenceChange } from '@monkeyai/protocol'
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
  if (!change || change.kind !== 'connector_credential' && typeof change.enabled !== 'boolean') throw new Error('Invalid resource choice')
  const key = (value: string) => {
    if (typeof value !== 'string' || !value || value.length > 256 || value !== value.trim()) throw new Error('Invalid resource identity')
    return value
  }
  const next = structuredClone(previous)
  switch (change.kind) {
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

/** 本机偏好和本地 MCP。模型定义由服务端管理，不在这里保存。 */
export class LocalConfig {
  private readonly prefsFile: string
  private readonly mcpFile: string
  private readonly key: Buffer
  /** 密钥只在本进程内存里（stdio 模式没有 MONKEYAI_DATA_KEY）：能解密什么都不会有，也不允许写加密文件 */
  private readonly ephemeralKey: boolean

  readonly profileDir: string
  constructor(profileDir: string, dataKey: Buffer, options: { ephemeralKey?: boolean } = {}) {
    this.profileDir = profileDir
    this.prefsFile = join(profileDir, 'prefs.json')
    this.mcpFile = localMcpFile(profileDir)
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
    this.patchPreferences({ resources: clean })
    return clean
  }
  lastWorkspace(): string {
    return this.preferences().last_workspace ?? ''
  }
  setLastWorkspace(path: string): void {
    this.patchPreferences({ last_workspace: path })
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
