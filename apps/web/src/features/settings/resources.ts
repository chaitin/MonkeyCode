/**
 * [INPUT]: 依赖协议中的资源归属、模型网关与国际化类型。
 * [OUTPUT]: 导出资源分类、排序、所有者和共享摘要函数，以及模型接口类型、模型类型及图片/视频用途的展示文案。
 * [POS]: 设置资源的展示规则；归属分类复用协议实现。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { TFunction } from 'i18next'
import type { CatalogModelProtocol, ModelKind, ModelListing, ModelProtocol, UserSummary, ResourceOwnership } from '@monkeyai/protocol'
import { upstreamModel } from '@monkeyai/protocol/model-gateway'

export { resourceCategory, groupResources, RESOURCE_CATEGORIES } from '@monkeyai/protocol/resource-ownership'
export type { ResourceCategory } from '@monkeyai/protocol'

const resourceNames = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' })
export const compareResourceNames = (a: { id: string; name: string }, b: { id: string; name: string }) => resourceNames.compare(a.name, b.name) || a.id.localeCompare(b.id)

const MODEL_PROTOCOL_LABELS: Record<ModelProtocol | 'image_generation' | 'video_generation', string> = {
  anthropic: 'Anthropic',
  openai_chat_completions: 'OpenAI Chat',
  openai_responses: 'OpenAI Responses',
  image_generation: 'Image',
  video_generation: 'Video',
}

// 协议和类型都是服务端给的字符串，查表用 Map：普通对象会把 constructor、__proto__ 这类键解析到原型链上
const PROTOCOL_LABELS = new Map<string, string>(Object.entries(MODEL_PROTOCOL_LABELS))

/** 接口类型的展示名；目录里出现不认识的协议时原样显示，新类型不能把设置页搞坏。 */
export function modelProtocolLabel(protocol: CatalogModelProtocol): string {
  return PROTOCOL_LABELS.get(protocol) ?? protocol
}

const MODEL_KIND_LABEL_KEYS = new Map<string, string>([['image', 'settings.models.kinds.image'], ['video', 'settings.models.kinds.video']])

/**
 * 对话之外的模型按类型标注：认识的类型有专门文案，没见过的类型用通用文案，照常列出来。
 * 文本模型到了这里说明它的接口类型桌面端不认识，标出协议比标"文本"更有用。
 */
export function modelKindLabel(model: { kind?: ModelKind; protocol: CatalogModelProtocol }, t: TFunction): string {
  const kind = model.kind || 'text'
  if (kind === 'text') return t('settings.models.kinds.unsupportedProtocol', { protocol: model.protocol })
  const key = MODEL_KIND_LABEL_KEYS.get(kind)
  return key ? t(key) : t('settings.models.kinds.other', { kind })
}

export function modelKindUsage(kind: ModelKind | undefined, t: TFunction): string {
  return t(kind === 'image' ? 'settings.models.usages.image' : kind === 'video' ? 'settings.models.usages.video' : 'settings.models.usages.other')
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
