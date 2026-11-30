/**
 * [INPUT]: 依赖协议层的模型标识、思考能力与偏好归一化规则。
 * [OUTPUT]: 提供思考选项、偏好恢复与界面选项值转换函数。
 * [POS]: features/sessions 的思考配置适配层，供首页与模型控件复用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ChatModelListing, ModelThinking, ThinkingEffort } from '@monkeyai/protocol'
import { upstreamModel } from '@monkeyai/protocol/model-gateway'
import { thinkingCapabilities, thinkingPreference } from '@monkeyai/protocol/thinking'

export type ThinkingChoice = 'off' | 'on' | ThinkingEffort
type Model = Pick<ChatModelListing, 'id' | 'protocol' | 'model' | 'thinking_efforts'>

export function thinkingForModel(thinking: ModelThinking | null | undefined, model: Model, baseUrl?: string): ModelThinking {
  return thinkingPreference(thinking, thinkingCapabilities(model.protocol, upstreamModel(model), baseUrl, model.thinking_efforts))
}

export function thinkingChoices(model: Model, baseUrl?: string): ThinkingChoice[] {
  const capabilities = thinkingCapabilities(model.protocol, upstreamModel(model), baseUrl, model.thinking_efforts)
  if (capabilities.omitEffort) return []
  return [...(capabilities.canDisable ? ['off' as const] : []), ...(capabilities.efforts.length ? capabilities.efforts : ['on' as const])]
}

export function thinkingValue(thinking: ModelThinking | null): ThinkingChoice {
  return thinking?.enabled === false ? 'off' : thinking?.enabled ? thinking.effort ?? 'on' : 'medium'
}

export function thinkingFromValue(value: ThinkingChoice): ModelThinking {
  return value === 'off' ? { enabled: false } : value === 'on' ? { enabled: true } : { enabled: true, effort: value }
}
