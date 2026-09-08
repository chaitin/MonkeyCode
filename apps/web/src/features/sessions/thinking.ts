import type { ModelProtocol, ModelThinking, ThinkingEffort } from '@monkeyai/protocol'

export type ThinkingChoice = 'off' | ThinkingEffort

function effortsFor(protocol: ModelProtocol): ThinkingEffort[] {
  return protocol === 'anthropic' ? ['low', 'medium', 'high', 'max'] : ['minimal', 'low', 'medium', 'high', 'xhigh']
}

export function thinkingForModel(thinking: ModelThinking | null | undefined, protocol: ModelProtocol): ModelThinking {
  if (thinking?.enabled === false) return { enabled: false }
  const effort = thinking?.effort
  return { enabled: true, effort: effort && effortsFor(protocol).includes(effort) ? effort : 'medium' }
}

export function thinkingChoices(protocol: ModelProtocol): ThinkingChoice[] {
  return ['off', ...effortsFor(protocol)]
}

export function thinkingValue(thinking: ModelThinking | null): ThinkingChoice {
  return thinking?.enabled === false ? 'off' : (thinking?.effort ?? 'medium')
}

export function thinkingFromValue(value: ThinkingChoice): ModelThinking {
  return value === 'off' ? { enabled: false } : { enabled: true, effort: value }
}
