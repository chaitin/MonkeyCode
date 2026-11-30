/**
 * [INPUT]: 模型目录声明和旧版引擎能力表。
 * [OUTPUT]: 按原生协议判断可否关闭，按目录声明解析可选强度及默认档。
 * [POS]: 客户端会话与设置共用的思考配置规则。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { engineModelEntry, type EngineModelEntry } from './engine-catalog.ts'
import type { ModelThinking, ReasoningConfig, TextModelProtocol, ThinkingEffort } from './models'

export interface ThinkingCapabilities { canDisable: boolean; efforts: ThinkingEffort[]; defaultEffort?: ReasoningConfig['default_effort'] }
const protocols: Record<TextModelProtocol, string> = { anthropic: 'anthropic', openai_chat_completions: 'openai-chat', openai_responses: 'openai-responses' }
const defaults: ThinkingEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh']

/** Matches the bundled engine's model catalog and per-protocol overrides. */
export function thinkingCapabilities(protocol: TextModelProtocol, model: string, baseUrl?: string, reasoning?: ReasoningConfig): ThinkingCapabilities {
  const entry = engineModelEntry(model, baseUrl)
  const caps: Pick<EngineModelEntry, 'thinking_control' | 'thinking_efforts'> = { ...entry, ...entry.protocols?.[protocols[protocol]] }
  const control = caps.thinking_control ?? 'standard'
  const canDisable = control !== 'effort' && control !== 'always'
  if (reasoning) return { canDisable, efforts: reasoning.supported_efforts, defaultEffort: reasoning.default_effort }
  return { canDisable, efforts: [...(caps.thinking_efforts ?? defaults)] }
}

/** Defaults and remembered choices must be valid for this model, even through a compatible API. */
export function thinkingPreference(value: ModelThinking | null | undefined, capabilities: ThinkingCapabilities): ModelThinking {
  if (capabilities.defaultEffort !== undefined) {
    if (value?.enabled === false && capabilities.canDisable) return { enabled: false }
    const effort = value?.effort && capabilities.efforts.includes(value.effort) ? value.effort : capabilities.defaultEffort
    return effort === 'none' ? { enabled: false } : { enabled: true, effort }
  }
  if (value?.enabled === false && capabilities.canDisable) return { enabled: false }
  if (!capabilities.efforts.length) return { enabled: true }
  if (value?.enabled === false) return { enabled: true, effort: capabilities.efforts.includes('low') ? 'low' : capabilities.efforts[0] }
  const fallback = capabilities.efforts.includes('medium') ? 'medium' : capabilities.efforts[0]
  const effort = value?.effort && capabilities.efforts.includes(value.effort) ? value.effort : fallback
  return { enabled: true, effort }
}
