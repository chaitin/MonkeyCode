/**
 * [INPUT]: 依赖设置仓库的专家详情、Markdown 展示与只读资源弹窗。
 * [OUTPUT]: 导出 ExpertDetails，展示可选择复制的专家指令、技能、规则和连接器依赖正文。
 * [POS]: 设置专家的只读预览；数据来自可见资源接口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ExpertDetailsView } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@monkeyai/ui/components/item'
import { useAuth } from '@/entities/account/store'
import { useSettings, type ServerExpert } from '@/features/settings/store'
import { localizeExpertDetails } from '@/features/settings/localized'
import { resourceOwnerSummary } from '@/features/settings/resources'
import { Markdown } from '@/shared/markdown/Markdown'
import { ResourceDetailsDialog } from './ResourceEditor'
import { SectionLoading } from './shared'

const KNOWN_ISSUES = ['rule_missing', 'skill_disabled', 'missing_connector', 'authorization_required', 'credential_selection_required']

export function ExpertDetails({ expert, onClose }: { expert: ServerExpert; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const models = useSettings(s => s.config?.models.all ?? [])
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
    void getDetails(expert.id).then(value => {
      if (active) setLoaded(value)
    }).catch(error => {
      if (active) setFailure(error && typeof error === 'object' && error.code === -32601 ? 'runtime' : 'load')
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [expert.id, expert.version, accountKey, getDetails, retry])
  const issues = [...new Set((details?.issues ?? []).map(issue => KNOWN_ISSUES.includes(issue.code)
    ? t('settings.experts.detailIssues.' + issue.code, { name: details?.connectors.find(connector => connector.id === issue.connector_id)?.name ?? t('settings.sections.tools') })
    : t('settings.experts.dependenciesUnavailable')))]
  if (details && !details.available && !issues.length) issues.push(t('settings.experts.dependenciesUnavailable'))
  return <ResourceDetailsDialog title={details?.name || expert.name} description={expert.description} onClose={onClose}>
    {loading ? <SectionLoading /> : failure ? <div role="alert" className="space-y-3 text-sm">
      <p className="text-destructive">{t(failure === 'runtime' ? 'settings.experts.detailsRuntimeOutdated' : 'settings.experts.detailsUnavailable')}</p>
      {failure === 'load' && <Button size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>{t('settings.resources.reload')}</Button>}
    </div> : details && <>
      <dl className="grid gap-4 text-sm sm:grid-cols-2">
        <div className="space-y-1">
          <dt className="text-xs text-muted-foreground">{t('settings.resources.owner')}</dt>
          <dd className="break-words">{resourceOwnerSummary(expert.user) || t('settings.resources.ownerUnknown')}</dd>
        </div>
        {details.default_model_id !== undefined && <div className="space-y-1">
          <dt className="text-xs text-muted-foreground">{t('settings.experts.defaultModel')}</dt>
          <dd>{details.default_model_id ? models.find(model => model.id === details.default_model_id)?.display_name ?? t('settings.experts.unavailableDependency', { id: details.default_model_id }) : t('settings.experts.followDefault')}</dd>
        </div>}
      </dl>
      {issues.length > 0 && <div role="status" className="space-y-1 rounded-md border border-destructive/20 bg-destructive/5 p-3 text-sm text-destructive select-text">
        {issues.map(issue => <p key={issue}>{issue}</p>)}
      </div>}
      <section className="space-y-3">
        <h3 className="text-sm font-medium">{t('settings.experts.systemPrompt')}</h3>
        {details.prompt.trim() ? <Markdown text={details.prompt} /> : <p className="text-sm text-muted-foreground">{t('settings.experts.noInstructions')}</p>}
      </section>
      <section className="space-y-3">
        <h3 className="text-sm font-medium">{t('settings.sections.rules')}</h3>
        {details.rules.length ? <div className="space-y-2">{details.rules.map(rule => <Collapsible key={rule.id} className="rounded-md border">
          <CollapsibleTrigger render={<Button variant="ghost" aria-label={rule.name} className="h-auto w-full justify-between gap-3 px-3 py-2.5 text-left" />}>
            <span className="min-w-0 flex-1 truncate">{rule.name}</span>
            {rule.required && <Badge variant="secondary">{t('settings.rules.required')}</Badge>}
            <HugeiconsIcon icon={ArrowDown01Icon} className="size-4 shrink-0" />
          </CollapsibleTrigger>
          <CollapsibleContent className="border-t p-3"><div className="whitespace-pre-wrap break-words text-sm leading-relaxed select-text">{rule.content}</div></CollapsibleContent>
        </Collapsible>)}</div> : <p className="text-sm text-muted-foreground">{t('settings.experts.noLinkedRules')}</p>}
      </section>
      <section className="space-y-3">
        <h3 className="text-sm font-medium">{t('settings.sections.skills')}</h3>
        {details.skills.length ? <ItemGroup className="gap-2">{details.skills.map(skill => <Item key={skill.id} variant="outline" size="sm">
          <ItemContent className="min-w-0 select-text"><ItemTitle>{skill.name}</ItemTitle>{skill.description && <ItemDescription>{skill.description}</ItemDescription>}</ItemContent>
        </Item>)}</ItemGroup> : <p className="text-sm text-muted-foreground">{t('settings.experts.noLinkedSkills')}</p>}
      </section>
      <section className="space-y-3">
        <h3 className="text-sm font-medium">{t('settings.sections.tools')}</h3>
        {details.connectors.length ? <ItemGroup className="gap-2">{details.connectors.map(connector => <Item key={connector.id} variant="outline" size="sm">
          <ItemContent className="min-w-0 select-text">
            <ItemTitle>{connector.name}{connector.required && <Badge variant="secondary">{t('settings.experts.requiredConnection')}</Badge>}</ItemTitle>
            {connector.tool_allowlist.length > 0 && <ItemDescription>{t('settings.liveResources.whitelist')}：{connector.tool_allowlist.join(', ')}</ItemDescription>}
            {connector.tool_denylist.length > 0 && <ItemDescription>{t('settings.liveResources.blacklist')}：{connector.tool_denylist.join(', ')}</ItemDescription>}
          </ItemContent>
        </Item>)}</ItemGroup> : <p className="text-sm text-muted-foreground">{t('settings.experts.noLinkedTools')}</p>}
      </section>
    </>}
  </ResourceDetailsDialog>
}
