/**
 * [INPUT]: 依赖模型目录、真实型号解析、品牌图标、创建者展示与调用方提供的操作。
 * [OUTPUT]: 导出 ModelCatalogItem；分开展示名称与型号、用途与能力、归属与团队积分倍率。
 * [POS]: 模型设置目录的专用条目；卡片与列表复用节点，接入协议保留在详情中，不推断模型能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiBrain01Icon, Image01Icon, Video01Icon } from '@hugeicons/core-free-icons'
import type { ModelListing, ResourceCategory } from '@monkeyai/protocol'
import { isChatModel } from '@monkeyai/protocol/models'
import { upstreamModel } from '@monkeyai/protocol/model-gateway'
import { Button } from '@monkeyai/ui/components/button'
import { modelKindLabel, modelUpstreamLabel, resourceSharingSummary } from '@/features/settings/resources'
import { modelBrand } from '@/shared/model-brand'
import { ResourceOwner } from '../ResourceList'
import './model-catalog.css'

// 只缩写可整除的数量，避免把上下文限制四舍五入成更大的值。
function contextSize(tokens: number) {
  if (tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`
  if (tokens % 1_000 === 0) return `${tokens / 1_000}K`
  return tokens.toLocaleString()
}

export function ModelCatalogItem({ model, category, onOpen, actions }: {
  model: ModelListing
  category: ResourceCategory
  onOpen(): void
  actions?: ReactNode
}) {
  const { t } = useTranslation()
  const chat = isChatModel(model)
  const upstream = modelUpstreamLabel(model)
  const actualModel = upstreamModel(model)
  const brand = actualModel !== model.id ? modelBrand(actualModel) : null
  const kind = chat ? t('settings.models.catalog.chat') : modelKindLabel(model, t)
  const icon = model.kind === 'image' ? Image01Icon : model.kind === 'video' ? Video01Icon : AiBrain01Icon
  const sharing = resourceSharingSummary(model, t)
  const hasContext = chat && Number.isFinite(model.context_window_tokens) && model.context_window_tokens > 0
  const hasRate = category === 'team' && Number.isFinite(model.credit_multiplier) && model.credit_multiplier >= 0
  return <li className="model-resource" data-resource-row data-model-id={model.id}>
    <div className="model-resource-identity">
      <span className="model-resource-icon" data-brand={brand?.name} aria-hidden="true">
        {brand ? <img src={brand.icon} alt="" /> : <HugeiconsIcon icon={icon} size={22} strokeWidth={1.6} />}
      </span>
      <div className="model-resource-name">
        <h3><Button variant="link" className="model-resource-open" aria-label={model.display_name} title={model.display_name} onClick={onOpen}>{model.display_name}</Button></h3>
        {upstream && <p className="model-resource-upstream" title={`${t('settings.models.model')}: ${upstream}`}>{upstream}</p>}
      </div>
    </div>
    <div className="model-resource-capabilities">
      <span className="model-resource-kind">{kind}</span>
      {hasContext && <span className="model-resource-context" title={t('settings.models.contextSummary', { size: model.context_window_tokens.toLocaleString() })} aria-label={t('settings.models.contextSummary', { size: model.context_window_tokens.toLocaleString() })}>{t('settings.models.catalog.context', { size: contextSize(model.context_window_tokens) })}</span>}
      {chat && model.supports_vision && <span className="model-resource-vision"><HugeiconsIcon icon={Image01Icon} size={14} aria-hidden="true" />{t('settings.models.supportsImages')}</span>}
      {model.ready === false && <span className="model-resource-unavailable">{t('session.modelUnavailable')}</span>}
    </div>
    <div className="model-resource-footer">
      <div className="model-resource-owner"><ResourceOwner user={model.user} />{sharing && <span className="model-resource-sharing" title={sharing}>{sharing}</span>}</div>
      {hasRate && <span className="model-resource-rate" title={t('settings.models.creditRate')}>{t('settings.models.creditMultiplier', { value: model.credit_multiplier })}</span>}
      {actions && <div className="model-resource-actions">{actions}</div>}
    </div>
  </li>
}
