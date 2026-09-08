import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 引擎 settings.json 的物化。模型不写进来：每个会话内联传 model_config，密钥只在运行时内存里（见 models.ts / local-config.ts）。

export interface ModelEntry {
  type: 'anthropic' | 'openai-chat' | 'openai-responses'
  model?: string
  base_url?: string
  api_key?: string
  context_window?: number
  max_output?: number
  supports_images?: boolean
  supports_tools?: boolean
  thinking?: { enabled: boolean; effort?: string }
  [key: string]: unknown
}

/** 写 <engineDir>/settings.json（只有权限模式和额外目录），返回引擎数据目录 */
export function materializeSettings(profileDir: string, permissionMode: string, additionalDirectories: string[] = []): string {
  const engineDir = join(profileDir, 'runtime', 'ohmyagent')
  mkdirSync(engineDir, { recursive: true })
  const settings: Record<string, unknown> = { permission_mode: permissionMode }
  if (additionalDirectories.length) settings.additional_directories = additionalDirectories
  writeFileSync(join(engineDir, 'settings.json'), JSON.stringify(settings, null, 2), { mode: 0o600 })
  return engineDir
}

export function hasSettings(profileDir: string): boolean {
  return existsSync(join(profileDir, 'runtime', 'ohmyagent', 'settings.json'))
}
