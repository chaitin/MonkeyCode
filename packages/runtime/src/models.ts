import { gatewayModel, upstreamModel } from '@monkeyai/protocol/model-gateway'
import { resourcePresentation } from '@monkeyai/protocol/resource-ownership'
import { isChatModel } from '@monkeyai/protocol/models'
import type { ChatModelListing, ModelListing, ModelProtocol, ModelThinking, TestModelInput, ThinkingEffort } from '@monkeyai/protocol'
import { thinkingCapabilities, thinkingPreference } from '@monkeyai/protocol/thinking'
import type { EngineModelConfig } from './engines/types.ts'
import type { LocalConfig } from './store/local-config.ts'
import type { ConfigSync } from './sync/config-sync.ts'

const ENGINE_PROTOCOL: Record<ModelProtocol, EngineModelConfig['type']> = {
  openai_chat_completions: 'openai-chat',
  openai_responses: 'openai-responses',
  anthropic: 'anthropic',
}

/** Model declarations override the protocol range, just as they do inside the engine. */
export function validateThinking(protocol: ModelProtocol, value: ModelThinking | null, model = '', baseUrl?: string): ModelThinking {
  const capabilities = thinkingCapabilities(protocol, model, baseUrl)
  if (value === null) return thinkingPreference(null, capabilities)
  if (!value || typeof value.enabled !== 'boolean') throw new Error('Invalid thinking configuration')
  const efforts: ThinkingEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  if (value.effort !== undefined && !efforts.includes(value.effort)) throw new Error('Invalid thinking effort')
  if (value.enabled && value.effort && capabilities.efforts.length && !capabilities.efforts.includes(value.effort)) throw new Error(`thinking effort "${value.effort}" is not supported by this model (supported: ${capabilities.efforts.join(', ')})`)
  return thinkingPreference(value, capabilities)
}

/** 身份和默认选择都用资源 id；只有协议边界使用网关调用标识 上游型号@资源id，能力匹配用上游型号。 */
export class ModelRegistry {
  private readonly local: LocalConfig
  private readonly catalog: ConfigSync | null
  constructor(local: LocalConfig, catalog: ConfigSync | null) {
    this.local = local
    this.catalog = catalog
  }
  list(): ModelListing[] {
    return (this.catalog?.models() ?? []).map((m) => ({
      ...m,
      ...resourcePresentation(m, this.catalog?.userId),
      source: m.ownership_type === 'system' ? 'system' : m.user?.id === this.catalog?.userId ? 'mine' : 'shared',
      ready: Boolean(this.catalog?.key()),
    }))
  }
  /** 能选来发消息的模型；生图这类模型留在目录里给别的模式用，不参与对话 */
  chatModels(): ChatModelListing[] {
    return this.list().filter(isChatModel)
  }
  defaultId(): string | null {
    const list = this.chatModels()
    const preferred = this.local.defaultModel()
    return (list.find((m) => m.id === preferred) ?? list[0])?.id ?? null
  }
  /** 试调用已保存模型的目标：与真实对话同一条路径，网关地址加网关密钥，型号用 上游型号@资源id */
  gatewayTarget(id: string): TestModelInput | null {
    const m = this.catalog?.models().find((m) => m.id === id)
    const gateway = this.catalog?.gateway()
    const key = this.catalog?.key()
    if (!m || !isChatModel(m) || !gateway || !key) return null
    return { protocol: m.protocol, base_url: gateway.base_url, api_key: key.api_key, model_id: gatewayModel(m) }
  }
  runtimeConfig(id: string, thinking: ModelThinking | null = null): (EngineModelConfig & { thinking: ModelThinking }) | null {
    const m = this.catalog?.models().find((m) => m.id === id)
    const gateway = this.catalog?.gateway()
    const key = this.catalog?.key()
    if (!m || !isChatModel(m) || !gateway || !key) return null
    const preference = validateThinking(m.protocol, thinking, upstreamModel(m), gateway.base_url)
    return {
      name: m.id,
      model: gatewayModel(m),
      type: ENGINE_PROTOCOL[m.protocol],
      base_url: gateway.base_url,
      api_key: key.api_key,
      context_window: m.context_window_tokens,
      max_output: m.max_output_tokens,
      supports_images: m.supports_vision,
      thinking: preference,
    }
  }
}
