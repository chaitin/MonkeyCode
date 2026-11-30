/**
 * [INPUT]: 依赖协议层的模型标识、思考能力与偏好归一化规则。
 * [OUTPUT]: 提供推荐档位，区分显式用户选择和跟随默认，并转换界面选项值。
 * [POS]: features/sessions 的思考配置适配层，供首页与模型控件复用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { isReasoningConfig, type ChatModelListing, type ModelThinking, type ReasoningConfig, type ThinkingEffort } from '@monkeyai/protocol/models'
import { upstreamModel } from '@monkeyai/protocol/model-gateway'
import { thinkingCapabilities, thinkingPreference } from '@monkeyai/protocol/thinking'

export type ThinkingChoice = 'off' | 'on' | ThinkingEffort
type Model = Pick<ChatModelListing, 'id' | 'protocol' | 'model' | 'reasoning' | 'supports_reasoning'>

/** 采用执行设备返回的菜单选项和默认值。设备未声明能力时，沿用引擎档位。 */
export function modelReasoning(model: Model): ReasoningConfig | undefined {
  if (model.supports_reasoning === false) return { supported_efforts: [], default_effort: 'none' }
  return isReasoningConfig(model.reasoning) ? model.reasoning : undefined
}

export function followsModelDefault(value: ModelThinking | null | undefined, model: Model): boolean {
  return value == null && !!modelReasoning(model)
}

export function thinkingForModel(thinking: ModelThinking | null | undefined, model: Model, baseUrl?: string): ModelThinking {
  return thinkingPreference(thinking, thinkingCapabilities(model.protocol, upstreamModel(model), baseUrl, modelReasoning(model)))
}

export function thinkingChoices(model: Model, baseUrl?: string): ThinkingChoice[] {
  const capabilities = thinkingCapabilities(model.protocol, upstreamModel(model), baseUrl, modelReasoning(model))
  const enabled = capabilities.efforts.length || capabilities.defaultEffort !== undefined ? capabilities.efforts : ['on' as const]
  return [...(capabilities.canDisable ? ['off' as const] : []), ...enabled]
}

export function thinkingValue(thinking: ModelThinking | null): ThinkingChoice {
  return thinking?.enabled === false ? 'off' : thinking?.enabled ? thinking.effort ?? 'on' : 'medium'
}

export function thinkingFromValue(value: ThinkingChoice): ModelThinking {
  return value === 'off' ? { enabled: false } : value === 'on' ? { enabled: true } : { enabled: true, effort: value }
}
