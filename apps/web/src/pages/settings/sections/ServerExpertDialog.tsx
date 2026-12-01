/**
 * [INPUT]: 依赖专家详情与保存接口、本地化资源目录、头像与必填字段、共享 Tabs 和连接器依赖编辑器。
 * [OUTPUT]: 导出 ServerExpertDialog，创建或编辑个人专家，创建成功后通知列表。
 * [POS]: 专家分区的双栏编辑器；角色正文与可切换的资源列表分区，字段与页签直接标识用途，窄屏纵向排列。新建不绑定模型，编辑保留原配置并仅提交变化字段。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { resourceEditVersion } from '@monkeyai/protocol/resource-reviews'
import { ConnectorDependencies } from './ConnectorDependencies'
import { ExpertKnowledgePicker } from './ExpertKnowledgePicker'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isChatModel } from '@monkeyai/protocol/models'
import type { ConnectorDependency, LocalizedText, ResourceOwnership, UserExpertInput } from '@monkeyai/protocol'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { KNOWLEDGE_BASE_CONNECTOR_ID } from '@monkeyai/protocol'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { useAuth } from '@/entities/account/store'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { resourceCategory } from '@/features/settings/resources'
import { localizedNameWithSlug, skillSlug } from '@/features/settings/localized'
import { ListFind, listFindText, listMatches } from './ListFind'
import { ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { ResourceTextField, ResourceTextareaField } from '../ResourceForm'
import { ExpertAvatarField } from './ExpertAvatarField'
import '../expert-dialog.css'

const FOLLOW = '__default__'
interface ExpertForm {
  name: string
  description: string
  prompt: string
  model: string
  rules: string[]
  skills: string[]
  books: string[]
  connectors: ConnectorDependency[]
}
type Choice = { id: string; label: string; name: string; meta: string; search: string }
type ChoiceSource = ResourceOwnership & LocalizedText & { id: string; name: string; description?: string; command_name?: string | null }

type ExpertDialogProps = { id: string | null; onCreated?: () => void; onClose: () => void }

export function ServerExpertDialog(props: ExpertDialogProps) {
  const accountKey = useAuth(s => [s.account?.user.id, s.account?.server?.url].join('\n'))
  return <ServerExpertForm key={accountKey + ':' + (props.id ?? 'new')} {...props} />
}

function ServerExpertForm({ id, onCreated, onClose }: ExpertDialogProps) {
  const { t } = useTranslation()
  const userId = useAuth((s) => s.account?.user.id)
  const config = useLocalizedConfig()
  const save = useSettings((s) => s.saveResource)
  const state = useResourceDetail('expert', id)
  const [avatar, setAvatar] = useState<string | null>()
  const [preparingAvatar, setPreparingAvatar] = useState(false)
  const [form, setForm] = useState<ExpertForm>({ name: '', description: '', prompt: '', model: '', rules: [], skills: [], books: [], connectors: [] })
  useEffect(() => {
    if (!state.detail) return
    const expert = state.detail.resource
    setAvatar(undefined)
    setPreparingAvatar(false)
    setForm({ name: expert.name, description: expert.description ?? '', prompt: expert.prompt ?? '', model: expert.default_model_id ?? '', rules: expert.rule_ids ?? [], skills: expert.skill_ids ?? [], books: expert.knowledge_base_ids ?? [], connectors: expert.connectors ?? [] })
  }, [state.detail])

  /** slugOf：显示名被翻译时补进括号的原始标识；规则没有，技能用命令名 */
  function choices(items: ChoiceSource[], slugOf?: (item: ChoiceSource) => string): Choice[] {
    const counts = new Map<string, number>()
    for (const item of items) counts.set(item.name, (counts.get(item.name) ?? 0) + 1)
    return items.map((item) => {
      const slug = slugOf?.(item)
      const displayName = localizedNameWithSlug(item, slug)
      const source = [t('settings.resources.categories.' + resourceCategory(item, userId)), (counts.get(item.name) ?? 0) > 1 ? item.id.slice(0, 8) : ''].filter(Boolean).join(' · ')
      return {
        id: item.id, name: item.name,
        label: [displayName, source].join(' · '),
        meta: [displayName !== item.name ? slug : '', source].filter(Boolean).join(' · '),
        search: listFindText(item),
      }
    })
  }
  const modelItems: Record<string, string> = { [FOLLOW]: t('settings.experts.followDefault') }
  for (const item of choices((config?.models.all ?? []).filter(isChatModel).map((model) => ({ ...model, name: model.display_name })))) modelItems[item.id] = item.label
  if (form.model && !modelItems[form.model]) modelItems[form.model] = t('settings.experts.unavailableDependency', { id: form.model })

  async function saveExpert() {
    const original = state.detail?.resource
    const input: UserExpertInput = { name: form.name }
    if (JSON.stringify(form.books) !== JSON.stringify(original?.knowledge_base_ids ?? [])) input.knowledge_base_ids = form.books
    if (avatar !== undefined) input.avatar = avatar
    if (!original || form.description !== (original.description ?? '')) input.description = form.description
    if (!original || form.prompt !== (original.prompt ?? '')) input.prompt = form.prompt
    if (!original || form.model !== (original.default_model_id ?? '')) input.default_model_id = form.model || null
    if (!original || JSON.stringify(form.rules) !== JSON.stringify(original.rule_ids ?? [])) input.rule_ids = form.rules
    if (!original || JSON.stringify(form.skills) !== JSON.stringify(original.skill_ids ?? [])) input.skill_ids = form.skills
    if (!original || JSON.stringify(form.connectors) !== JSON.stringify(original.connectors ?? [])) input.connectors = form.connectors
    return save('expert', input, id ?? undefined, resourceEditVersion(state.detail))
  }

  const connectorCount = form.connectors.filter(item => item.connector_id !== KNOWLEDGE_BASE_CONNECTOR_ID).length
  const resourceTabs = [
    { value: 'skills', label: t('settings.sections.skills'), count: form.skills.length },
    { value: 'rules', label: t('settings.sections.rules'), count: form.rules.length },
    { value: 'connectors', label: t('settings.sections.tools'), count: connectorCount },
    { value: 'knowledge', label: t('settings.sections.knowledgeBases'), count: form.books.length },
  ]

  return (
    <ResourceDialog review={state.detail?.resource} memberWrite
      className={id ? 'expert-dialog expert-edit-dialog' : 'expert-dialog'}
      title={t(id ? 'settings.experts.editServer' : 'settings.experts.addTitle')}
      successText={t('settings.common.savedNextSession')}
      onClose={onClose}
      onSaved={id ? undefined : onCreated}
      loading={state.loading}
      error={state.error}
      reload={id ? state.reload : undefined}
      validateFields
      valid={!preparingAvatar && (!id || Boolean(state.detail))}
      onSave={saveExpert}
    >
      <div className="expert-dialog-layout">
        <div className="expert-dialog-main">
          <div className="expert-dialog-identity resource-avatar-identity">
            <ExpertAvatarField key={state.detail?.etag ?? 'new'} id={id} path={state.detail?.resource.avatar_path} value={avatar} onChange={setAvatar} onBusy={setPreparingAvatar} />
            <ResourceTextField autoFocus id="server-expert-name" label={t('settings.experts.displayName')} placeholder={t('settings.experts.displayNamePlaceholder')}
              value={form.name} maxLength={200} onChange={event => setForm({ ...form, name: event.target.value })} />
          </div>
          <Field>
            <FieldLabel htmlFor="server-expert-description">{t('settings.experts.description')}</FieldLabel>
            <Input id="server-expert-description" placeholder={t('settings.experts.descriptionPlaceholder')} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
          </Field>
          <ResourceTextareaField id="server-expert-prompt" label={t('settings.experts.systemPrompt')} fieldClassName="expert-dialog-instructions"
            placeholder={t('settings.experts.systemPromptPlaceholder')} value={form.prompt} rows={9} onChange={event => setForm({ ...form, prompt: event.target.value })} />
          {id && <Field>
            <FieldLabel htmlFor="server-expert-model">{t('settings.experts.defaultModel')}</FieldLabel>
            <Select items={modelItems} value={form.model || FOLLOW} onValueChange={(value) => setForm({ ...form, model: value && value !== FOLLOW ? String(value) : '' })}>
              <SelectTrigger id="server-expert-model"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(modelItems).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>}
        </div>
        <section className="expert-dialog-resources" aria-label={t('settings.experts.capabilities')}>
          <Tabs defaultValue="skills" className="expert-dialog-tabs">
            <TabsList aria-label={t('settings.experts.capabilities')}>
              {resourceTabs.map(tab => <TabsTrigger key={tab.value} value={tab.value} aria-label={tab.count ? `${tab.label} · ${t('settings.experts.selectedResources', { count: tab.count })}` : tab.label}>
                {tab.label}{tab.count > 0 && <span className="expert-dialog-tab-count">{tab.count}</span>}
              </TabsTrigger>)}
            </TabsList>
            <div className="expert-dialog-tab-panels">
              <TabsContent value="knowledge"><ExpertKnowledgePicker ids={form.books} onChange={books => setForm({...form, books})} /></TabsContent>
              <TabsContent value="skills" keepMounted>
                <DependencyPicker label={t('settings.sections.skills')} findLabel={t('settings.experts.findSkills')} prefix="expert-skill" items={choices(config?.server.skills ?? [], skillSlug)} selected={form.skills} onChange={(skills) => setForm({ ...form, skills })} />
              </TabsContent>
              <TabsContent value="rules" keepMounted>
                <DependencyPicker label={t('settings.sections.rules')} findLabel={t('settings.experts.findRules')} prefix="expert-rule" items={choices(config?.server.rules ?? [])} selected={form.rules} onChange={(rules) => setForm({ ...form, rules })} />
              </TabsContent>
              <TabsContent value="connectors" keepMounted>
                <ConnectorDependencies embedded items={config?.server.connectors ?? []} value={form.connectors} onChange={connectors => setForm({ ...form, connectors })} />
              </TabsContent>
            </div>
          </Tabs>
          <p className="sr-only" role="status">{t('settings.experts.selectedResources', { count: form.skills.length + form.rules.length + connectorCount })}</p>
        </section>
      </div>
    </ResourceDialog>
  )
}

function DependencyPicker({ label, findLabel, prefix, items, selected, onChange }: { label: string; findLabel: string; prefix: string; items: Choice[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const choices = [...items]
  for (const id of selected) if (!choices.some((item) => item.id === id)) {
    const name = t('settings.experts.unavailableDependency', { id })
    choices.push({ id, label: name, name, meta: '', search: id })
  }
  const visible = choices.filter((item) => listMatches(query, item.search))
  return <fieldset aria-label={label} className="expert-dependencies">
    <ListFind inline label={findLabel} query={query} onChange={setQuery} matches={visible.length} total={choices.length} />
    <div className="expert-dependencies-list">
      {visible.map((item) => (
        <label key={item.id} className="expert-dependency-row" data-selected={selected.includes(item.id) || undefined}>
          <Checkbox id={prefix + '-' + item.id} aria-label={item.label} checked={selected.includes(item.id)} onCheckedChange={(checked) => onChange(checked ? [...new Set([...selected, item.id])] : selected.filter((id) => id !== item.id))} />
          <span className="expert-dependency-text"><span>{item.name}</span><small>{item.meta}</small></span>
        </label>
      ))}
      {!visible.length && <p className="expert-dependencies-empty">{t(choices.length ? 'settings.experts.findNoMatches' : 'settings.experts.noDependencies')}</p>}
    </div>
  </fieldset>
}
