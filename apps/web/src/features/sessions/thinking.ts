/**
 * [INPUT]: 依赖协议层的模型标识、思考能力与偏好归一化规则。
 * [OUTPUT]: 提供思考选项、偏好恢复与界面选项值转换函数。
 * [POS]: features/sessions 的思考配置适配层，供首页与模型控件复用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ChatModelListing, ModelThinking, ReasoningConfig, ThinkingEffort } from '@monkeyai/protocol/models'
import { upstreamModel } from '@monkeyai/protocol/model-gateway'
import { thinkingCapabilities, thinkingPreference } from '@monkeyai/protocol/thinking'

export type ThinkingChoice = 'off' | 'on' | ThinkingEffort
type Model = Pick<ChatModelListing, 'id' | 'protocol' | 'model' | 'reasoning' | 'supports_reasoning'>

/** 设置快照已消除旧目录中含义不明的 false，此处只处理明确禁用。 */
export function modelReasoning(model: Model): ReasoningConfig | undefined {
  if (model.supports_reasoning === false) return { supported_efforts: [], default_effort: 'none' }
  return model.reasoning
}

export function followsModelDefault(value: ModelThinking | null | undefined, model: Model, baseUrl?: string): boolean {
  const config = modelReasoning(model)
  if (!config) return false
  if (!value) return true
  if (!value.enabled) return !thinkingCapabilities(model.protocol, upstreamModel(model), baseUrl, config).canDisable
  return !value.effort || !config.supported_efforts.includes(value.effort)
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
