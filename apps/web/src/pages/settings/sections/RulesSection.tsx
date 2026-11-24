/**
 * [INPUT]: 依赖设置仓库的服务端规则目录、账号身份和共享资源组件。
 * [OUTPUT]: 导出 RulesSection；规则内容使用共享目录条目，管理菜单与默认开关分区；必选规则保留状态，不提供关闭入口。
 * [POS]: 设备身份缺少账号目录写权限时，目录编辑交给主窗口。设置页的规则分区；新建成功后显示未筛选的个人目录，写入交给设置仓库；普通规则的默认开关初始关闭，必选规则不可关闭。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Shield01Icon } from '@hugeicons/core-free-icons'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings, type ServerRule } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { ResourceSharingDialog } from './ResourceSharingDialog'
import { useAuth } from '@/entities/account/store'
import { resourceCategory, resourceSharingSummary } from '@/features/settings/resources'
import { resourceSearchText } from '@/features/settings/localized'
import { useResourceLibrary } from '@/features/settings/resource-library'
import { ResourceGroup } from '../ResourceGroup'
import { ResourceCreateButton, ResourceList, ResourcePage, ResourceRow } from '../ResourceList'
import { ResourceActions, ResourceDeleteDialog, ResourceDetailsDialog, ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { ManageInMain, RefreshResources, SectionHint, SectionLoading, useSettingsData } from '../shared'

export function RulesSection() {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const { config, loading, error, catalogReadOnly } = useSettingsData()
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  const [deleting, setDeleting] = useState<ServerRule | null>(null)
  const [sharing, setSharing] = useState<ServerRule | null>(null)
  const [viewing, setViewing] = useState<ServerRule | null>(null)
  const entries = useMemo(() => (config?.server.rules ?? []).map(rule => ({
    id: rule.id, name: rule.name, category: resourceCategory(rule, userId), search: [resourceSearchText(rule), rule.content, rule.user?.name].filter(Boolean).join(' '),
    defaultUse: rule.required || (config?.resourcePreferences.enabled['rule/server/' + rule.id] ?? false), value: rule,
  })), [config?.server.rules, config?.resourcePreferences.enabled, userId])
  const library = useResourceLibrary(entries)
  const category = library.category
  const actions = <>
    <RefreshResources kind="rule" />
    {catalogReadOnly
      ? <ManageInMain section="rules" />
      : <ResourceCreateButton label={t('settings.rules.create')} disabled={!config} onClick={() => setEditing({ id: null })} />}
  </>
  if (loading && !config) return <ResourcePage section="rules" actions={actions}><SectionLoading /></ResourcePage>
  if (!config) return <ResourcePage section="rules" actions={actions}><SectionHint>{error ?? t('settings.common.loadError')}</SectionHint></ResourcePage>
  return (
    <ResourcePage section="rules" actions={actions}>
      <ResourceGroup library={library} searchLabel={t('settings.rules.search')} defaults>
        <ResourceList label={t('settings.sections.rules')} empty={!library.total} emptyText={t(library.filtered ? 'settings.resources.noMatches' : 'settings.resources.empty.' + library.category)}>
          {library.visible.map(({ value: rule }) => <ResourceRow key={rule.id} icon={Shield01Icon} name={rule.name} description={rule.content}
            user={rule.user ?? null} metadata={resourceSharingSummary(rule, t)}
            onOpen={() => !catalogReadOnly && category === 'mine' ? setEditing({ id: rule.id }) : setViewing(rule)}
            actions={category === 'mine' && <ResourceActions name={rule.name} onEdit={catalogReadOnly ? undefined : () => setEditing({ id: rule.id })} onShare={() => setSharing(rule)} onDelete={catalogReadOnly ? undefined : () => setDeleting(rule)} />}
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
    <ResourceDialog
      title={t(id ? 'settings.rules.edit' : 'settings.rules.create')}
      onClose={onClose}
      onSaved={id ? undefined : onCreated}
      loading={state.loading}
      error={state.error}
      reload={id ? state.reload : undefined}
      valid={Boolean(name.trim()) && (!id || Boolean(state.detail))}
      onSave={() => save('rule', { name, content }, id ?? undefined, state.detail?.etag)}
    >
      <Field>
        <FieldLabel htmlFor="rule-name">{t('settings.resources.name')}</FieldLabel>
        <Input id="rule-name" value={name} maxLength={200} onChange={(event) => setName(event.target.value)} required />
      </Field>
      <Field>
        <FieldLabel htmlFor="rule-content">{t('settings.rules.content')}</FieldLabel>
        <Textarea
          id="rule-content"
          value={content}
          onChange={(event) => setContent(event.target.value)}
          placeholder={t('settings.rules.placeholder')}
          rows={10}
          className="font-mono text-xs"
        />
      </Field>
    </ResourceDialog>
  )
}
