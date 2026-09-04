import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// 把模型配置物化成 ohmyagent 的 settings.json。
// 来源优先级：profile 里的 models.json（设置页写入 / 以后由 Config 下发）
//          → 环境变量 MONKEYAI_MODELS_JSON（联调用）
//          → ~/.ohmyagent/settings.json（开发期兜底：借用本机已有的 ohmyagent 配置）
// 无论来源如何，引擎的数据目录始终是 profile 内的 runtime/ohmyagent，会话不会落到 ~/.ohmyagent。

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

export interface ModelsConfig {
  default_model: string
  api_key?: string
  signing_secret?: string
  models: Record<string, ModelEntry>
}

export type ModelsSource = 'profile' | 'env' | 'user-ohmyagent' | 'none'

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

export function resolveModels(profileDir: string): { config: ModelsConfig | null; source: ModelsSource } {
  const fromProfile = readJson<ModelsConfig>(join(profileDir, 'models.json'))
  if (fromProfile?.models && Object.keys(fromProfile.models).length) return { config: fromProfile, source: 'profile' }

  if (process.env.MONKEYAI_MODELS_JSON) {
    try {
      const cfg = JSON.parse(process.env.MONKEYAI_MODELS_JSON) as ModelsConfig
      if (cfg.models && Object.keys(cfg.models).length) return { config: cfg, source: 'env' }
    } catch {
      /* 忽略非法 JSON */
    }
  }

  const user = readJson<ModelsConfig>(join(homedir(), '.ohmyagent', 'settings.json'))
  if (user?.models && Object.keys(user.models).length) {
    return {
      config: { default_model: user.default_model, api_key: user.api_key, signing_secret: user.signing_secret, models: user.models },
      source: 'user-ohmyagent',
    }
  }
  return { config: null, source: 'none' }
}

/** 写 <engineDir>/settings.json，返回引擎数据目录 */
export function materializeSettings(profileDir: string, config: ModelsConfig | null, permissionMode: string): string {
  const engineDir = join(profileDir, 'runtime', 'ohmyagent')
  mkdirSync(engineDir, { recursive: true })
  const settings: Record<string, unknown> = { permission_mode: permissionMode }
  if (config) {
    settings.default_model = config.default_model
    if (config.api_key) settings.api_key = config.api_key
    if (config.signing_secret) settings.signing_secret = config.signing_secret
    settings.models = config.models
  }
  writeFileSync(join(engineDir, 'settings.json'), JSON.stringify(settings, null, 2), { mode: 0o600 })
  return engineDir
}

export function hasSettings(profileDir: string): boolean {
  return existsSync(join(profileDir, 'runtime', 'ohmyagent', 'settings.json'))
}
