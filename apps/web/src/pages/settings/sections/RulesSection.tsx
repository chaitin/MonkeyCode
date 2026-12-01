/**
 * [INPUT]: 服务端个人规则按编号关联审核状态。 依赖当前资源的成员写入策略。 依赖设置仓库的服务端规则目录和账号身份，复用资源表单校验必填名称与规则内容。
 * [OUTPUT]: 导出 RulesSection；规则内容使用共享目录条目，管理菜单与默认开关分区；必选规则保留状态，不提供关闭入口。
 * [POS]: 设备身份缺少账号目录写权限时，目录编辑交给主窗口。设置页的规则分区；新建成功后显示未筛选的个人目录，写入交给设置仓库；普通规则的默认开关初始关闭，必选规则不可关闭。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { resourceEditVersion } from '@monkeyai/protocol/resource-reviews'
import { ResourceReviewContext } from '../ResourceReviews'
import { useContext, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Shield01Icon } from '@hugeicons/core-free-icons'
import { useSettings, type ServerRule } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { useResourcePolicy } from '../ResourcePolicy'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { useAuth } from '@/entities/account/store'
import { resourceCategory, resourceSharingSummary } from '@/features/settings/resources'
import { resourceSearchText } from '@/features/settings/localized'
import { useResourceLibrary } from '@/features/settings/resource-library'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceCatalogStatus, ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { ResourceActions, ResourceDeleteDialog, ResourceDetailsDialog, ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { ResourceTextField, ResourceTextareaField } from '../ResourceForm'
import { ManageInMain, RefreshResources, useSettingsData } from '../shared'

export function RulesSection() {
  const { canWrite } = useResourcePolicy()
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, error, catalogReadOnly } = useSettingsData()
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  const [deleting, setDeleting] = useState<ServerRule | null>(null)
  const [sharing, setSharing] = useState<ServerRule | null>(null)
  const [viewing, setViewing] = useState<ServerRule | null>(null)
  const entries = useMemo(() => (config?.server.rules ?? []).map(rule => ({
    id: rule.id, name: rule.name, category: resourceCategory(rule, userId), search: [resourceSearchText(rule), rule.content, rule.user?.name].filter(Boolean).join(' '),
    defaultUse: rule.required || (config?.resourcePreferences.enabled['rule/server/' + rule.id] ?? false), value: rule,
  })), [config?.server.rules, config?.resourcePreferences.enabled, userId])
  const { inventory: authorItems } = useContext(ResourceReviewContext)
  const library = useResourceLibrary(entries, authorItems)
  const category = library.category
  const actions = <>
    <RefreshResources kind="rule" />
    {catalogReadOnly
      ? <ManageInMain section="rules" />
      : <ResourceCreateButton memberWrite label={t('settings.rules.create')} disabled={!config} onClick={() => setEditing({ id: null })} />}
  </>
  if (!config) return <ResourcePage section="rules" actions={actions}>
    <ResourceCatalogStatus error={error} />
  </ResourcePage>
  return (
    <ResourcePage section="rules" actions={actions}>
      <ResourceGroup library={library} searchLabel={t('settings.rules.search')} defaults>
        <ResourceList onEditDraft={canWrite && !catalogReadOnly ? id => setEditing({ id }) : undefined} label={t('settings.sections.rules')} empty={!library.total} emptyText={t(library.filtered ? 'settings.resources.noMatches' : 'settings.resources.empty.' + library.category)}>
          {library.visible.map(({ value: rule }) => <ResourceRow key={rule.id} icon={Shield01Icon} reviewId={rule.id} name={rule.name} description={rule.content}
            user={rule.user ?? null} metadata={resourceSharingSummary(rule, t)}
            onOpen={() => canWrite && !catalogReadOnly && category === 'mine' ? setEditing({ id: rule.id }) : setViewing(rule)}
            actions={category === 'mine' && <ResourceActions name={rule.name} onEdit={!canWrite || catalogReadOnly ? undefined : () => setEditing({ id: rule.id })} onShare={() => setSharing(rule)} onDelete={catalogReadOnly ? undefined : () => setDeleting(rule)} />}
            toggle={rule.required ? <span className="resource-required">{t('settings.rules.required')}</span>
              : <ResourceToggle id={'rule/server/' + rule.id} name={rule.name} defaultEnabled={false} />}
          />)}
        </ResourceList>
      </ResourceGroup>
      {editing && <RuleDialog key={editing.id ?? 'new'} id={editing.id} onCreated={library.showCreated} onClose={() => setEditing(null)} />}
      {deleting && <ResourceDeleteDialog key={deleting.id} kind="rule" item={deleting} onClose={() => setDeleting(null)} />}
      {sharing && <ResourceSharingDialog key={sharing.id} resource={{ kind: 'rule', id: sharing.id, name: sharing.name }} onClose={() => setSharing(null)} />}
      {viewing && <ResourceDetailsDialog title={viewing.name} onClose={() => setViewing(null)}>
        <div className="whitespace-pre-wrap break-words text-sm leading-relaxed select-text">{viewing.content}</div>
      </ResourceDetailsDialog>}
    </ResourcePage>
  )
}
function RuleDialog({ id, onCreated, onClose }: { id: string | null; onCreated?: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const state = useResourceDetail('rule', id)
  const save = useSettings((s) => s.saveResource)
  const [name, setName] = useState(''),
    [content, setContent] = useState('')
  useEffect(() => {
    if (state.detail) {
      setName(state.detail.resource.name)
      setContent(state.detail.resource.content)
    }
  }, [state.detail])
  return (
    <ResourceDialog review={state.detail?.resource} memberWrite
      title={t(id ? 'settings.rules.edit' : 'settings.rules.create')}
      onClose={onClose}
      onSaved={id ? undefined : onCreated}
      loading={state.loading}
      error={state.error}
      reload={id ? state.reload : undefined}
      validateFields
      valid={!id || Boolean(state.detail)}
      onSave={() => save('rule', { name, content }, id ?? undefined, resourceEditVersion(state.detail))}
    >
      <ResourceTextField id="rule-name" label={t('settings.resources.name')} value={name} maxLength={200} onChange={event => setName(event.target.value)} />
      <ResourceTextareaField id="rule-content" label={t('settings.rules.content')} value={content}
        onChange={event => setContent(event.target.value)} placeholder={t('settings.rules.placeholder')}
        rows={10} className="font-mono text-xs" />
    </ResourceDialog>
  )
}
