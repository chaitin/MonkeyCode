import type { ChatModelListing, ModelThinking, ThinkingEffort } from '@monkeyai/protocol'
import { upstreamModel } from '@monkeyai/protocol/model-gateway'
import { thinkingCapabilities, thinkingPreference } from '@monkeyai/protocol/thinking'

export type ThinkingChoice = 'off' | 'on' | ThinkingEffort
type Model = Pick<ChatModelListing, 'id' | 'protocol' | 'model'>

export function thinkingForModel(thinking: ModelThinking | null | undefined, model: Model, baseUrl?: string): ModelThinking {
  return thinkingPreference(thinking, thinkingCapabilities(model.protocol, upstreamModel(model), baseUrl))
}

export function thinkingChoices(model: Model, baseUrl?: string): ThinkingChoice[] {
  const capabilities = thinkingCapabilities(model.protocol, upstreamModel(model), baseUrl)
  return [...(capabilities.canDisable ? ['off' as const] : []), ...(capabilities.efforts.length ? capabilities.efforts : ['on' as const])]
}

export function thinkingValue(thinking: ModelThinking | null): ThinkingChoice {
  return thinking?.enabled === false ? 'off' : thinking?.enabled ? thinking.effort ?? 'on' : 'medium'
}

export function thinkingFromValue(value: ThinkingChoice): ModelThinking {
  return value === 'off' ? { enabled: false } : value === 'on' ? { enabled: true } : { enabled: true, effort: value }
}
