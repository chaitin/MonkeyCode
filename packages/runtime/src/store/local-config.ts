import { join } from 'node:path'
import { open, seal } from '../crypto.ts'
import type { EngineMcpServer } from '../engines/types.ts'
import { readJson, writeJson } from './files.ts'
import type { ModelThinking } from '@monkeyai/protocol'

export interface McpServer {
  name: string
  transport: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
}

export interface ProfilePreferences {
  default_model_id?: string | null
  additional_directories?: string[]
  last_workspace?: string
  my_rules?: string
  model_thinking?: Record<string, ModelThinking>
}

/** 本机偏好和本地 MCP。模型定义由服务端管理，不在这里保存。 */
export class LocalConfig {
  private readonly prefsFile: string
  private readonly mcpFile: string
  private readonly key: Buffer

  readonly profileDir: string
  constructor(profileDir: string, dataKey: Buffer) {
    this.profileDir = profileDir
    this.prefsFile = join(profileDir, 'prefs.json')
    this.mcpFile = join(profileDir, 'mcp.enc.json')
    this.key = dataKey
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
    return this.preferences().my_rules ?? ''
  }
  setMyRules(content: string): void {
    this.patchPreferences({ my_rules: content })
  }
  lastWorkspace(): string {
    return this.preferences().last_workspace ?? ''
  }
  setLastWorkspace(path: string): void {
    this.patchPreferences({ last_workspace: path })
  }

  listMcp(): McpServer[] {
    const value = readJson<{ ciphertext: string; nonce: string }>(this.mcpFile)
    if (!value) return []
    // 解密失败不能被当成空配置，否则下一次保存会覆盖用户的凭证。
    return JSON.parse(open(this.key, { ciphertext: Buffer.from(value.ciphertext, 'base64'), nonce: Buffer.from(value.nonce, 'base64') })) as McpServer[]
  }
  mcpConfig(): EngineMcpServer[] {
    return this.listMcp()
  }
  setMcp(servers: McpServer[]): McpServer[] {
    if (!Array.isArray(servers)) throw new Error('Invalid MCP configuration')
    const names = new Set<string>()
    const clean = servers.map((s) => {
      const name = s.name?.trim()
      if (!name || names.has(name)) throw new Error('MCP names must be nonempty and unique')
      names.add(name)
      if (s.transport !== 'stdio' && s.transport !== 'streamable-http') throw new Error('Invalid MCP transport')
      return { ...s, name }
    })
    const value = seal(this.key, JSON.stringify(clean))
    writeJson(this.mcpFile, { ciphertext: value.ciphertext.toString('base64'), nonce: value.nonce.toString('base64') })
    return clean
  }
}
