/**
 * [INPUT]: 依赖设置仓库的专家详情、资源头像与固定配色兜底、Markdown 展示和只读资源弹窗。
 * [OUTPUT]: 导出 ExpertDetails：头像与大号名称的头部，规则、技能（两列卡片）、连接器（三列图标墙），以及限高 480px 的角色设定卡片；正文均可选中复制。
 * [POS]: 设置专家的只读预览；数据来自可见资源接口，名称与描述按界面语言显示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ExpertDetailsView } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { BookOpen01Icon, McpServerIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { useAuth } from '@/entities/account/store'
import { useSettings, type ServerExpert } from '@/features/settings/store'
import { localizeExpertDetails } from '@/features/settings/localized'
import { resourceOwnerSummary } from '@/features/settings/resources'
import { ResourceAvatar } from '@/features/settings/ResourceAvatar'
import { ExpertAvatarFallback } from '@/features/settings/ExpertAvatarFallback'
import { Markdown } from '@/shared/markdown/Markdown'
import { ResourceDetailsDialog } from './ResourceEditor'
import { SectionLoading } from './shared'

const KNOWN_ISSUES = ['rule_missing', 'skill_disabled', 'missing_connector', 'authorization_required', 'credential_selection_required']

export function ExpertDetails({ expert, onClose }: { expert: ServerExpert; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const models = useSettings(s => s.config?.models.all ?? [])
  // 连接器图标只在目录里；详情里的依赖只有 id 与名称，按 id 回查一次
  const connectorIcons = useSettings(s => s.config?.server.connectors ?? [])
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
  return <ResourceDetailsDialog
    media={<span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-muted/60 text-muted-foreground">
      <ResourceAvatar kind="expert" id={expert.id} path={expert.avatar_path} className="size-full object-cover" fallback={<ExpertAvatarFallback id={expert.id} className="size-full" />} />
    </span>}
    title={details?.name || expert.name}
    description={expert.description || undefined}
    onClose={onClose}
  >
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
      {/* 没有规则就整块不出现，避免用空状态占掉一屏高度 */}
      {details.rules.length > 0 && <section className="space-y-2">
        <h3 className="text-sm font-medium">{t('settings.sections.rules')}</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm select-text">
          {details.rules.map(rule => <li key={rule.id} className="break-words">
            {rule.name}{rule.required && <Badge variant="secondary" className="ml-2 align-middle">{t('settings.rules.required')}</Badge>}
          </li>)}
        </ul>
      </section>}
      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t('settings.sections.skills')}</h3>
        {details.skills.length ? <ul data-expert-skills className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {details.skills.map(skill => <li key={skill.id} className="flex min-w-0 items-start gap-3 rounded-lg border p-3 select-text">
            {/* 技能没有自己的图标，用统一的书籍图标占位，保证两列卡片对齐 */}
            <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted/60 text-muted-foreground"><HugeiconsIcon icon={BookOpen01Icon} className="size-4" /></span>
            <span className="min-w-0 flex-1 space-y-1">
              <span className="block truncate text-sm font-semibold" title={skill.name}>{skill.name}</span>
              {skill.description && <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">{skill.description}</span>}
            </span>
          </li>)}
        </ul> : <p className="text-sm text-muted-foreground">{t('settings.experts.noLinkedSkills')}</p>}
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t('settings.sections.tools')}</h3>
        {details.connectors.length ? <ul data-expert-connectors className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {details.connectors.map(connector => <li key={connector.id} className="flex min-w-0 items-center gap-2 text-sm select-text">
            <span className="grid size-7 shrink-0 place-items-center overflow-hidden rounded-md bg-muted/60 text-muted-foreground">
              <ResourceAvatar kind="connector" id={connector.id} path={connectorIcons.find(item => item.id === connector.id)?.icon_path} className="size-full object-cover" fallback={<HugeiconsIcon icon={McpServerIcon} className="size-4" />} />
            </span>
            <span className="min-w-0 truncate" title={connector.name}>{connector.name}</span>
            {connector.required && <Badge variant="secondary" className="shrink-0">{t('settings.experts.requiredConnection')}</Badge>}
          </li>)}
        </ul> : <p className="text-sm text-muted-foreground">{t('settings.experts.noLinkedTools')}</p>}
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t('settings.experts.systemPrompt')}</h3>
        {/* 角色设定可能很长：卡片限高并在内部滚动，别把下面的关闭按钮顶出视口。整体缩到 0.8：
            标题是绝对 rem，只改根字号不会跟着缩，所以用 zoom 统一缩小字号、行高与间距 */}
        <div className="max-h-[480px] overflow-y-auto overscroll-contain rounded-lg border bg-muted/30 p-4">
          <div data-expert-prompt className="select-text" style={{ zoom: 0.8 }}>
            {details.prompt.trim() ? <Markdown text={details.prompt} /> : <p className="text-sm text-muted-foreground">{t('settings.experts.noInstructions')}</p>}
          </div>
        </div>
      </section>
    </>}
  </ResourceDetailsDialog>
}
