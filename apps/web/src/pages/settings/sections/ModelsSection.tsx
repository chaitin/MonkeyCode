/**
 * [INPUT]: 依赖账号草稿、成员写入策略、设置仓库的模型目录与账号身份、资源分组、模型专用条目与模型表单。
 * [OUTPUT]: 通过共享页头展示说明与操作；导出 ModelsSection，按身份、能力、归属与倍率展示模型目录；设备窗口只读目录，账号级编辑交给主窗口。
 * [POS]: 设置页的模型分区；首次同步失败展示目录未加载，账号恢复由工作台承接；新建成功后显示未筛选的个人目录，团队与收到的模型仅展示详情。支持的思考强度与默认档按目录分别展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useContext, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isChatModel, isReasoningConfig } from '@monkeyai/protocol/models'
import { useSettings, type ModelListing } from '@/features/settings/store'
import { modelConnectionError } from '@/features/auth/account-recovery'
import { windowTarget } from '@/services/host'
import { useAuth } from '@/entities/account/store'
import { groupResources, modelKindUsage, modelProtocolLabel, modelUpstreamLabel, resourceCategory } from '@/features/settings/resources'
import { useResourceLibrary } from '@/features/settings/resource-library'
import { useResourcePolicy } from '../ResourcePolicy'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceReviewContext } from '../ResourceReviews'
import { ResourceActions, ResourceDetailsDialog, ResourceDialog } from '../ResourceEditor'
import { ResourceCatalogStatus, ResourceCreateButton, ResourceList, ResourcePage } from '../ResourceList'
import { ManageInMain, RefreshResources, SectionHint, SectionLoading, useSettingsData } from '../shared'
import { ModelDialog } from './ModelDialog'
import { ModelCatalogItem } from './ModelCatalogItem'
import { ResourceSharingDialog } from './ResourceSharingDialog'

export function ModelsSection() {
  const { canWrite } = useResourcePolicy()
  const { inventory: authorItems } = useContext(ResourceReviewContext)
  const { t } = useTranslation()
  const remote = windowTarget()?.transport === 'relay'
  const userId = useAuth((s) => s.account?.user.id)
  const { config, error } = useSettingsData()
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
  const library = useResourceLibrary(entries, authorItems)
  const category = library.category
  const actions = <>
    <RefreshResources kind="model" />
    {remote
      ? <ManageInMain section="models" />
      : <ResourceCreateButton memberWrite label={t('settings.models.addTitle')} disabled={!config?.models.status} onClick={() => setEditing({ id: null })} />}
  </>
  if (!config) return <ResourcePage section="models" actions={actions}>
    <ResourceCatalogStatus error={error} />
  </ResourcePage>
  const { all, status } = config.models
  const waitingForCatalog = status && !status.fetchedAt && !all.length &&
    (status.error || status.state === 'idle' || status.state === 'syncing')
  const groups = groupResources(all, userId)
  const viewing = all.find((model) => model.id === viewingId)
  const sharingModel = groups.mine.find((model) => model.id === sharingId && model.source === 'mine')
  return (
    <ResourcePage section="models" actions={actions}>
      {status?.error && !modelConnectionError(config) && (
        <p role="alert" className="text-xs text-destructive">
          {status.error}
        </p>
      )}
      {!status?.error && !status?.keyPrefix && all.length > 0 && <p className="text-xs text-destructive">{t('settings.models.keyMissingHint')}</p>}
      {waitingForCatalog && (status.error ? <SectionHint>{t('settings.recovery.catalogNotLoaded')}</SectionHint> : <SectionLoading />)}
      {(!waitingForCatalog || authorItems.size > 0) && (
          <ResourceGroup library={library} searchLabel={t('settings.models.search')} searchPlaceholder={t('settings.models.listSearch')}>
            <ResourceList onEditDraft={canWrite && !remote ? id => setEditing({ id }) : undefined} label={t('settings.sections.models')} empty={!library.total} emptyText={t(library.filtered ? 'settings.resources.noMatches' : 'settings.resources.empty.' + library.category)}>
              {library.visible.map(({ value: model }) => {
                // 已支持的个人媒体模型使用独立表单；未知类型仍只读，不能当对话模型选用。
                const chat = isChatModel(model)
                const supported = chat || model.kind === 'image' && model.protocol === 'image_generation' || model.kind === 'video' && model.protocol === 'video_generation'
                const editable = canWrite && !remote && category === 'mine' && model.source === 'mine' && supported
                return <ModelCatalogItem key={model.id} model={model} category={category}
                  onOpen={() => editable ? setEditing({ id: model.id }) : setViewingId(model.id)}
                  actions={!remote && category === 'mine' && model.source === 'mine' && <ResourceActions name={model.display_name} onEdit={editable ? () => setEditing({ id: model.id }) : undefined} onShare={() => setSharingId(model.id)} onDelete={() => setDeleting(model)} />}
                />
              })}
            </ResourceList>
          </ResourceGroup>
        )}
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
  const { t, i18n } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const upstream = modelUpstreamLabel(model)
  const category = resourceCategory(model, userId)
  const fields = [
    [t('settings.models.type'), modelProtocolLabel(model.protocol)],
    ...(upstream ? [[t('settings.models.model'), upstream]] : []),
    ...(isChatModel(model)
      ? [
          [t('settings.models.supportsImages'), t(model.supports_vision ? 'settings.models.supported' : 'settings.models.unsupported')],
          ...(isReasoningConfig(model.reasoning) ? [
            [t('settings.models.supportedEfforts'), model.reasoning.supported_efforts.map(e => t('session.thinkingShort.' + e)).join(' · ') || t('settings.common.none')],
            [t('settings.models.defaultEffort'), t('session.thinkingShort.' + (model.reasoning.default_effort === 'none' ? 'off' : model.reasoning.default_effort))],
          ] : []),
          [t('settings.models.contextWindow'), model.context_window_tokens.toLocaleString(i18n.language)],
          [t('settings.models.maxOutput'), model.max_output_tokens.toLocaleString(i18n.language)],
        ]
      : [[t('settings.models.usage'), modelKindUsage(model.kind, t)]]),
    ...(category === 'team' && Number.isFinite(model.credit_multiplier) && model.credit_multiplier >= 0 ? [[t('settings.models.creditRate'), t('settings.models.creditMultiplier', { value: model.credit_multiplier.toLocaleString(i18n.language, { maximumSignificantDigits: 21 }) })]] : []),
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

