/**
 * [INPUT]: 依赖协议中的资源归属、模型网关与国际化类型。
 * [OUTPUT]: 导出资源分类、排序、所有者和共享摘要函数。
 * [POS]: 设置资源的展示规则；归属分类复用协议实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { TFunction } from 'i18next'
import type { CatalogModelProtocol, ModelListing, UserSummary, ResourceOwnership } from '@monkeyai/protocol'
import { upstreamModel } from '@monkeyai/protocol/model-gateway'

export { resourceCategory, groupResources, RESOURCE_CATEGORIES } from '@monkeyai/protocol/resource-ownership'
export type { ResourceCategory } from '@monkeyai/protocol'

const resourceNames = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' })
export const compareResourceNames = (a: { id: string; name: string }, b: { id: string; name: string }) => resourceNames.compare(a.name, b.name) || a.id.localeCompare(b.id)

export const MODEL_PROTOCOL_LABELS: Record<CatalogModelProtocol, string> = {
  anthropic: 'Anthropic',
  openai_chat_completions: 'OpenAI Chat',
  openai_responses: 'OpenAI Responses',
  image_generation: 'Image',
}

/**
 * 服务商那边的真实型号，界面上叫「模型 ID」。显示名是自己起的、可以重复也可以随便改，
 * 这个才说明一条配置到底在调什么。与显示名相同、或目录只给了资源 ID 时返回空，
 * 宁可不显示也不把 UUID 当型号露出来。
 */
export function modelUpstreamLabel(model: ModelListing): string {
  const upstream = upstreamModel(model)
  return upstream && upstream !== model.id && upstream !== model.display_name ? upstream : ''
}

export function resourceOwnerSummary(user?: UserSummary | null): string {
  return [...new Set([user?.name?.trim(), user?.email?.trim()].filter(Boolean))].join(' · ')
}

export function resourceSharingSummary(resource: ResourceOwnership, t: TFunction): string {
  const users = resource.shared_users?.length ?? 0
  const groups = resource.shared_groups?.length ?? 0
  if (users && groups) return t('settings.resources.sharing.sharedUsersAndGroups', { users, groups })
  if (groups) return t('settings.resources.sharing.sharedGroups', { count: groups })
  return users ? t('settings.resources.sharing.shared', { count: users }) : ''
}
