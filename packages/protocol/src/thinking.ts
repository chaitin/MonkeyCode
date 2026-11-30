import { engineModelEntry, type EngineModelEntry } from './engine-catalog.ts'
import type { ModelThinking, TextModelProtocol, ThinkingEffort } from './models'

export interface ThinkingCapabilities { canDisable: boolean; efforts: ThinkingEffort[]; omitEffort?: boolean }
const protocols: Record<TextModelProtocol, string> = { anthropic: 'anthropic', openai_chat_completions: 'openai-chat', openai_responses: 'openai-responses' }
const defaults: ThinkingEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh']

/** Matches the bundled engine's model catalog and per-protocol overrides. */
export function thinkingCapabilities(protocol: TextModelProtocol, model: string, baseUrl?: string, override?: ThinkingEffort[]): ThinkingCapabilities {
  if (override) return { canDisable: false, efforts: override, omitEffort: !override.length }
  const entry = engineModelEntry(model, baseUrl)
  const caps: Pick<EngineModelEntry, 'thinking_control' | 'thinking_efforts'> = { ...entry, ...entry.protocols?.[protocols[protocol]] }
  const control = caps.thinking_control ?? 'standard'
  const efforts = caps.thinking_efforts !== undefined ? caps.thinking_efforts : defaults
  return { canDisable: control !== 'effort' && control !== 'always', efforts: [...efforts] }
}

/** Defaults and remembered choices must be valid for this model, even through a compatible API. */
export function thinkingPreference(value: ModelThinking | null | undefined, capabilities: ThinkingCapabilities): ModelThinking {
  if (capabilities.omitEffort) return { enabled: false }
  if (value?.enabled === false && capabilities.canDisable) return { enabled: false }
  if (!capabilities.efforts.length) return { enabled: true }
  if (value?.enabled === false) return { enabled: true, effort: capabilities.efforts.includes('low') ? 'low' : capabilities.efforts[0] }
  const fallback = capabilities.efforts.includes('medium') ? 'medium' : capabilities.efforts[0]
  const effort = value?.effort && capabilities.efforts.includes(value.effort) ? value.effort : fallback
  return { enabled: true, effort }
}
