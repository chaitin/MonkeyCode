/**
 * [INPUT]: 模型目录声明和旧版引擎能力表。
 * [OUTPUT]: 按原生协议判断可否关闭，保留显式档位，未选时依据目录与原生协议解析默认值。
 * [POS]: 客户端会话与设置共用的思考配置规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { engineModelEntry, type EngineModelEntry } from './engine-catalog.ts'
import { THINKING_EFFORTS, type ModelThinking, type ReasoningConfig, type TextModelProtocol, type ThinkingEffort } from './models.ts'

export interface ThinkingCapabilities { canDisable: boolean; efforts: ThinkingEffort[]; nativeEfforts: ThinkingEffort[]; defaultEffort?: ReasoningConfig['default_effort'] }
const protocols: Record<TextModelProtocol, string> = { anthropic: 'anthropic', openai_chat_completions: 'openai-chat', openai_responses: 'openai-responses' }
const defaults: ThinkingEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh']

/** Matches the bundled engine's model catalog and per-protocol overrides. */
export function thinkingCapabilities(protocol: TextModelProtocol, model: string, baseUrl?: string, reasoning?: ReasoningConfig): ThinkingCapabilities {
  const entry = engineModelEntry(model, baseUrl)
  const caps: Pick<EngineModelEntry, 'thinking_control' | 'thinking_efforts'> = { ...entry, ...entry.protocols?.[protocols[protocol]] }
  const control = caps.thinking_control ?? 'standard'
  const canDisable = control !== 'effort' && control !== 'always'
  const nativeEfforts = caps.thinking_efforts ?? defaults
  return { canDisable, nativeEfforts, efforts: reasoning?.supported_efforts ?? nativeEfforts, defaultEffort: reasoning?.default_effort }
}

/** 显式强度不受菜单选项限制。只有未选档时才解析模型默认值。 */
export function thinkingPreference(value: ModelThinking | null | undefined, capabilities: ThinkingCapabilities): ModelThinking {
  const { canDisable, defaultEffort, nativeEfforts } = capabilities
  if (value?.enabled && value.effort && THINKING_EFFORTS.includes(value.effort)) return value
  if (value?.enabled === false && canDisable) return { enabled: false }
  if (defaultEffort === 'none') {
    if (value?.enabled) return { enabled: true }
    if (canDisable) return { enabled: false }
  } else if (defaultEffort) {
    return { enabled: true, effort: defaultEffort }
  }
  const preferred = defaultEffort === 'none' || value?.enabled === false ? 'low' : 'medium'
  const effort = nativeEfforts.includes(preferred) ? preferred : nativeEfforts[0]
  return effort ? { enabled: true, effort } : { enabled: true }
}
