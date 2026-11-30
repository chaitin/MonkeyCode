/**
 * [INPUT]: 依赖设置仓库的专家详情、资源头像、共享 ExpertPreview 与只读资源弹窗。
 * [OUTPUT]: 导出 ExpertDetails：从目录或回执按身份读取角色与资源，加载失败可重试；允许管理时可进入编辑器。
 * [POS]: 设置与聊天共用的只读预览；按来源读取设备内置包或账号清单，不下载技能或写入配置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ExpertDetailsView } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { BookOpen01Icon, McpServerIcon, Shield01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { useAuth } from '@/entities/account/store'
import { useSettings, type ServerExpert } from '@/features/settings/store'
import { localizeExpertDetails } from '@/features/settings/localized'
import { resourceOwnerSummary } from '@/features/settings/resources'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'
import { ResourceDetailsDialog } from './ResourceEditor'
import { SectionLoading } from './shared'
import { ExpertPreview, ExpertResourceRow } from './ExpertPreview'

const KNOWN_ISSUES = ['rule_missing', 'skill_disabled', 'missing_connector', 'authorization_required', 'credential_selection_required']

type PreviewExpert = Pick<ServerExpert, 'id' | 'name' | 'description'> & Partial<Pick<ServerExpert, 'version' | 'user' | 'avatar_path'>>

export function ExpertDetails({ expert, onClose, onEdit, builtin = false }: { expert: PreviewExpert; onClose: () => void; onEdit?: () => void; builtin?: boolean }) {
  const { t, i18n } = useTranslation()
  const models = useSettings(s => s.config?.models.all) ?? []
  // 连接器图标只在目录里；详情里的依赖只有 id 与名称，按 id 回查一次
  const connectorIcons = useSettings(s => s.config?.server.connectors) ?? []
  const getDetails = useSettings(s => s.getExpertDetails)
  const accountKey = useAuth(s => [s.account?.user.id, s.account?.server?.url].join('\n'))
  const [loaded, setLoaded] = useState<ExpertDetailsView | null>(null)
  const details = useMemo(() => loaded && localizeExpertDetails(loaded, i18n.language), [loaded, i18n.language])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<'load' | 'runtime' | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setLoaded(null)
    setLoading(true)
    setFailure(null)
    void getDetails(expert.id, builtin).then(value => {
      if (active) setLoaded(value)
    }).catch(error => {
      if (active) setFailure(error && typeof error === 'object' && error.code === -32601 ? 'runtime' : 'load')
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [expert.id, expert.version, accountKey, getDetails, retry, builtin])
  const issues = [...new Set((details?.issues ?? []).map(issue => KNOWN_ISSUES.includes(issue.code)
    ? t('settings.experts.detailIssues.' + issue.code, { name: details?.connectors.find(connector => connector.id === issue.connector_id)?.name ?? t('settings.sections.tools') })
    : t('settings.experts.dependenciesUnavailable')))]
  if (details && !details.available && !issues.length) issues.push(t('settings.experts.dependenciesUnavailable'))
  const owner = resourceOwnerSummary(expert.user)
  const modelName = details?.default_model_id
    ? models.find(model => model.id === details.default_model_id)?.display_name ?? t('settings.experts.unavailableDependency', { id: details.default_model_id })
    : null
  return <ResourceDetailsDialog
    className="expert-dialog expert-details"
    media={<span className="expert-details-avatar">
      <ResourceAvatar kind="expert" id={expert.id} path={expert.avatar_path} className="size-full object-cover" fallback={<ExpertAvatarFallback id={expert.id} className="size-full" />} />
    </span>}
    title={details?.name || expert.name}
    description={expert.description || undefined}
    metadata={(owner || modelName) && <dl className="expert-details-meta">
      {owner && <div><dt>{t('settings.resources.owner')}</dt><dd>{owner}</dd></div>}
      {modelName && <div><dt>{t('settings.experts.defaultModel')}</dt><dd>{modelName}</dd></div>}
    </dl>}
    onClose={onClose}
  >
    {loading ? <div className="expert-details-state"><SectionLoading /></div> : failure ? <div role="alert" className="expert-details-state space-y-3 text-sm">
      <p className="text-destructive">{t(failure === 'runtime' ? 'settings.experts.detailsRuntimeOutdated' : 'settings.experts.detailsUnavailable')}</p>
      {failure === 'load' && <Button size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>{t('settings.resources.reload')}</Button>}
    </div> : details && <>
      {issues.length > 0 && <div role="status" className="expert-details-issues">
        {issues.map(issue => <p key={issue}>{issue}</p>)}
      </div>}
      <ExpertContent key={details.expert_id} details={details} icons={new Map(connectorIcons.map(item => [item.id, item.icon_path]))} />
      {onEdit && <div className="flex justify-end"><Button size="sm" variant="outline" onClick={onEdit}>{t('settings.common.edit')}</Button></div>}
    </>}
  </ResourceDetailsDialog>
}

function ExpertContent({ details, icons }: { details: ExpertDetailsView; icons: ReadonlyMap<string, string | undefined> }) {
  const { t } = useTranslation()
  const groups = [
    { id: 'skills', label: t('settings.sections.skills'), count: details.skills.length, content:
      <ul data-expert-skills className="expert-details-resource-list" aria-label={t('settings.sections.skills')}>
        {details.skills.map(skill => <ExpertResourceRow key={skill.id} name={skill.name} description={skill.description}
          icon={<HugeiconsIcon icon={BookOpen01Icon} className="size-4" />} />)}
      </ul> },
    { id: 'rules', label: t('settings.sections.rules'), count: details.rules.length, content:
      <ul data-expert-rules className="expert-details-resource-list" aria-label={t('settings.sections.rules')}>
        {details.rules.map(rule => <ExpertResourceRow key={rule.id} name={rule.name} description={rule.content} required={rule.required ? t('settings.rules.required') : undefined}
          icon={<HugeiconsIcon icon={Shield01Icon} className="size-4" />} />)}
      </ul> },
    { id: 'connectors', label: t('settings.sections.tools'), count: details.connectors.length, content:
      <ul data-expert-connectors className="expert-details-resource-list" aria-label={t('settings.sections.tools')}>
        {details.connectors.map(connector => <ExpertResourceRow key={connector.id} name={connector.name} required={connector.required ? t('settings.experts.requiredConnection') : undefined}
          icon={<ResourceAvatar kind="connector" id={connector.id} path={icons.get(connector.id)} className="size-full object-cover" fallback={<HugeiconsIcon icon={McpServerIcon} className="size-4" />} />} />)}
      </ul> },
  ]
  return <ExpertPreview prompt={details.prompt} groups={groups} />
}
