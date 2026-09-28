import { engineModelEntry, type EngineModelEntry } from './engine-catalog.ts'
import type { ModelThinking, TextModelProtocol, ThinkingEffort } from './models'

export interface ThinkingCapabilities { canDisable: boolean; efforts: ThinkingEffort[] }
const protocols: Record<TextModelProtocol, string> = { anthropic: 'anthropic', openai_chat_completions: 'openai-chat', openai_responses: 'openai-responses' }
const openAI: ThinkingEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh']
const anthropic: ThinkingEffort[] = ['low', 'medium', 'high', 'max']

/** Matches the bundled engine's model catalog and per-protocol overrides. */
export function thinkingCapabilities(protocol: TextModelProtocol, model: string, baseUrl?: string): ThinkingCapabilities {
  // The Responses provider validates the protocol range and does not apply model overrides.
  if (protocol === 'openai_responses') return { canDisable: true, efforts: [...openAI] }
  const entry = engineModelEntry(model, baseUrl)
  const caps: Pick<EngineModelEntry, 'thinking_control' | 'thinking_efforts'> = { ...entry, ...entry.protocols?.[protocols[protocol]] }
  const control = caps.thinking_control ?? 'standard'
  const efforts = caps.thinking_efforts?.length ? caps.thinking_efforts : control === 'binary' || control === 'always' || control === 'effort' ? [] : protocol === 'anthropic' ? anthropic : openAI
  return { canDisable: control !== 'effort' && control !== 'always', efforts: [...efforts] }
}

/** Defaults and remembered choices must be valid for this model, even through a compatible API. */
export function thinkingPreference(value: ModelThinking | null | undefined, capabilities: ThinkingCapabilities): ModelThinking {
  if (value?.enabled === false && capabilities.canDisable) return { enabled: false }
  if (!capabilities.efforts.length) return { enabled: true }
  if (value?.enabled === false) return { enabled: true, effort: capabilities.efforts.includes('low') ? 'low' : capabilities.efforts[0] }
  const fallback = capabilities.efforts.includes('medium') ? 'medium' : capabilities.efforts[0]
  const effort = value?.effort && capabilities.efforts.includes(value.effort) ? value.effort : fallback
  return { enabled: true, effort }
}
