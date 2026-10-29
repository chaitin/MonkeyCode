/**
 * [INPUT]: 依赖设置仓库的模型目录、账号身份、资源分组与模型表单。
 * [OUTPUT]: 导出 ModelsSection，展示模型目录并提供个人模型创建、编辑、共享与删除入口。
 * [POS]: 设置页的模型分区；新建成功后显示未筛选的个人目录，团队与收到的模型仅展示详情。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AiBrain01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { isChatModel } from '@monkeyai/protocol/models'
import { useSettings, type ModelListing } from '@/features/settings/store'
import { useAuth } from '@/entities/account/store'
import { resourceSharingSummary, groupResources, modelKindLabel, modelKindUsage, modelProtocolLabel, modelUpstreamLabel, resourceCategory } from '@/features/settings/resources'
import { useResourceLibrary } from '@/features/settings/resource-library'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceActions, ResourceDetailsDialog, ResourceDialog } from '../ResourceEditor'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ModelDialog } from './ModelDialog'
import { ResourceSharingDialog } from './ResourceSharingDialog'

export function ModelsSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error } = useSettingsData()
  const remove = useSettings((s) => s.deleteModel)
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<ModelListing | null>(null)
  const [sharingId, setSharingId] = useState<string | null>(null)
  useEffect(() => {
    if (sharingId && config && !config.models.all.some((model) => model.id === sharingId && model.source === 'mine')) setSharingId(null)
  }, [sharingId, config])
  const entries = useMemo(() => (config?.models.all ?? []).map(model => ({
    id: model.id, name: model.display_name, category: resourceCategory(model, userId),
    search: [modelUpstreamLabel(model), modelProtocolLabel(model.protocol), model.user?.name].filter(Boolean).join(' '), value: model,
  })), [config?.models.all, userId])
  const library = useResourceLibrary(entries)
  const category = library.category
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const { all, status } = config.models
  const groups = groupResources(all, userId)
  const viewing = all.find((model) => model.id === viewingId)
  const sharingModel = groups.mine.find((model) => model.id === sharingId && model.source === 'mine')
  return (
    <ResourcePage>
      {status?.error && (
        <p role="alert" className="text-xs text-destructive">
          {status.error}
        </p>
      )}
      {!status?.keyPrefix && all.length > 0 && <p className="text-xs text-destructive">{t('settings.models.keyMissingHint')}</p>}
      <ResourceGroup library={library} searchLabel={t('settings.models.search')}
        actions={<ResourceCreateButton label={t('settings.models.addTitle')} disabled={!status} onClick={() => setEditing({ id: null })} />}>
        <ResourceList label={t('settings.sections.models')} empty={!library.total}>
          {library.visible.map(({ value: model }) => {
            // 已支持的个人媒体模型使用独立表单；未知类型仍只读，不能当对话模型选用。
            const chat = isChatModel(model)
            const supported = chat || model.kind === 'image' && model.protocol === 'image_generation' || model.kind === 'video' && model.protocol === 'video_generation'
            const editable = category === 'mine' && model.source === 'mine' && supported
            const metadata = [
              chat ? modelProtocolLabel(model.protocol) : modelKindLabel(model, t),
              modelUpstreamLabel(model),
              chat ? t('settings.models.contextSummary', { size: model.context_window_tokens.toLocaleString() }) : '',
              chat && model.supports_vision ? t('settings.models.visionTag') : '',
              // 只有团队模型按积分计费；自己配置与他人分享的模型走所有者的密钥，不显示倍率
              resourceCategory(model, userId) === 'team' && model.credit_multiplier !== 1 ? t('settings.models.creditMultiplier', { value: model.credit_multiplier }) : '',
              resourceSharingSummary(model, t),
            ].filter(Boolean).join(' · ')
            return <ResourceRow key={model.id} icon={AiBrain01Icon} name={model.display_name} metadata={metadata} user={model.user ?? null}
              onOpen={() => editable ? setEditing({ id: model.id }) : setViewingId(model.id)}
              actions={category === 'mine' && model.source === 'mine' && <ResourceActions name={model.display_name} onEdit={editable ? () => setEditing({ id: model.id }) : undefined} onShare={() => setSharingId(model.id)} onDelete={() => setDeleting(model)} />}
            />
          })}
        </ResourceList>
      </ResourceGroup>
      {sharingModel && (
        <ResourceSharingDialog key={sharingModel.id} resource={{ kind: 'model', id: sharingModel.id, name: sharingModel.display_name }} onClose={() => setSharingId(null)} />
      )}
      {editing && <ModelDialog key={editing.id ?? 'new'} id={editing.id} onCreated={library.showCreated} onClose={() => setEditing(null)} />}
      {viewing && <ModelDetails model={viewing} onClose={() => setViewingId(null)} />}
      {deleting && (
        <ResourceDialog
          title={t('settings.resources.deleteTitle', { name: deleting.display_name })}
          description={t('settings.resources.deleteHint')}
          destructive
          onClose={() => setDeleting(null)}
          onSave={() => remove(deleting.id)}
        />
      )}
    </ResourcePage>
  )
}

function ModelDetails({ model, onClose }: { model: ModelListing; onClose: () => void }) {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const upstream = modelUpstreamLabel(model)
  const category = resourceCategory(model, userId)
  const fields = [
    [t('settings.models.type'), modelProtocolLabel(model.protocol)],
    ...(upstream ? [[t('settings.models.model'), upstream]] : []),
    ...(isChatModel(model)
      ? [
          [t('settings.models.supportsImages'), t(model.supports_vision ? 'settings.models.supported' : 'settings.models.unsupported')],
          [t('settings.models.contextWindow'), model.context_window_tokens.toLocaleString()],
          [t('settings.models.maxOutput'), model.max_output_tokens.toLocaleString()],
        ]
      : [[t('settings.models.usage'), modelKindUsage(model.kind, t)]]),
    ...(category === 'team' && model.credit_multiplier !== 1 ? [[t('settings.models.creditRate'), t('settings.models.creditMultiplier', { value: model.credit_multiplier })]] : []),
  ]
  return (
    <ResourceDetailsDialog title={model.display_name} description={t('settings.resources.categories.' + category)} onClose={onClose}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 text-sm">
        {fields.map(([label, value]) => (
          <div key={label} className="space-y-1">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        {model.user?.name && (
          <div className="col-span-2 space-y-1">
            <dt className="text-xs text-muted-foreground">{t('settings.resources.creator')}</dt>
            <dd>{model.user.name}</dd>
          </div>
        )}
        <div className="col-span-2 space-y-1">
          <dt className="text-xs text-muted-foreground">{t('settings.models.resourceId')}</dt>
          <dd className="break-all font-mono text-xs">{model.id}</dd>
        </div>
      </dl>
    </ResourceDetailsDialog>
  )
}

