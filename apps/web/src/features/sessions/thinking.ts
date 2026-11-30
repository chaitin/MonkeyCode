/**
 * [INPUT]: 依赖协议层的模型标识、思考能力与偏好归一化规则。
 * [OUTPUT]: 解析模型默认值和显式偏好。缺少有效档位列表时，菜单采用引擎的原生选项。
 * [POS]: features/sessions 的思考配置适配层，供首页与模型控件复用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { isReasoningConfig, type ChatModelListing, type ModelThinking, type ThinkingEffort } from '@monkeyai/protocol/models'
import { upstreamModel } from '@monkeyai/protocol/model-gateway'
import { thinkingCapabilities, thinkingPreference } from '@monkeyai/protocol/thinking'

export type ThinkingChoice = 'off' | 'on' | ThinkingEffort
type Model = Pick<ChatModelListing, 'id' | 'protocol' | 'model' | 'reasoning' | 'supports_reasoning'>

function menuCapabilities(model: Model, baseUrl?: string) {
  const reasoning = model.supports_reasoning !== false && isReasoningConfig(model.reasoning) ? model.reasoning : undefined
  return thinkingCapabilities(model.protocol, upstreamModel(model), baseUrl, reasoning)
}

export function followsModelDefault(value: ModelThinking | null | undefined, model: Model): boolean {
  return value == null && (model.supports_reasoning === false || isReasoningConfig(model.reasoning))
}

export function thinkingForModel(thinking: ModelThinking | null | undefined, model: Model, baseUrl?: string): ModelThinking {
  const capabilities = menuCapabilities(model, baseUrl)
  // 旧自建模型也会返回 false。沿用设备的关闭默认值，菜单仍能选原生档位。
  if (model.supports_reasoning === false) capabilities.defaultEffort = 'none'
  return thinkingPreference(thinking, capabilities)
}

export function thinkingChoices(model: Model, baseUrl?: string): ThinkingChoice[] {
  const capabilities = menuCapabilities(model, baseUrl)
  const enabled = capabilities.efforts.length || capabilities.defaultEffort !== undefined ? capabilities.efforts : ['on' as const]
  return [...(capabilities.canDisable ? ['off' as const] : []), ...enabled]
}

export function thinkingValue(thinking: ModelThinking | null): ThinkingChoice {
  return thinking?.enabled === false ? 'off' : thinking?.enabled ? thinking.effort ?? 'on' : 'medium'
}

export function thinkingFromValue(value: ThinkingChoice): ModelThinking {
  return value === 'off' ? { enabled: false } : value === 'on' ? { enabled: true } : { enabled: true, effort: value }
}
