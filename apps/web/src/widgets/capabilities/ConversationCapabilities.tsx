/**
 * [INPUT]: 依赖当前账号、useCapabilitySelection 的共享选择投影、页面提供的异步草稿变更回调与凭证配置请求入口。
 * [OUTPUT]: 组合能力、知识库与专家菜单；多选入口显示当前勾选数量，知识库范围、资源选择和执行专家选择分别提交；草稿凭证的持久化与生命周期由页面负责。
 * [POS]: composer 的能力协调器；配置凭证不写全局开关，启用动作只写当前对话；只有没凭证可用时才在面板顶部给修复入口。
 * 会话锁定配置时，五类入口共用只读提示，可查看和搜索原列表。选择数量只决定角标。
 * 资源错误按当前语言显示，与操作失败通知共用改选专家的指引。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen01Icon, GraduationCapIcon, LibraryIcon, McpServerIcon, Shield01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { ComposerSubmenu } from '@/features/sessions/ComposerMenu'
import type { ExpertSummary, ResourcePreferenceChange } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { useAuth } from '@/entities/account/store'
import { useConnectorSetup } from '@/features/settings/connector-setup'
import { ExpertPanel, RulesPanel, SkillsPanel, ToolsPanel, type CapabilitySection } from './CapabilityPickers'
import type { ToolConnection } from './capability-choices'
import { useCapabilitySelection } from './useCapabilitySelection'
import { errorMessage, friendlyError } from '@/shared/errors'
import { notifyError } from '@/shared/notify-error'
import { KnowledgePicker } from './KnowledgePicker'

interface CapabilityProps {
  expertId?: string
  configurationRevision?: number
  disabled?: boolean
  onManage(section: CapabilitySection): void
  onCloseMenu(): void
  onUseSkill?(): void
  onExpertChange?(id: string): void
  readOnlyReason?: 'replyInProgress' | 'applyingSettings' | 'busySettings'
}

/** New conversations edit a draft; existing conversations use only their own saved choices. Drafts without onExpertChange hide expert choice. */
export function ConversationCapabilities(props: CapabilityProps & ({
  sessionId: string
  draft?: never
} | {
  sessionId?: never
  draft: { expert?: ExpertSummary; changes: ResourcePreferenceChange[]; onChange(change: ResourcePreferenceChange): void | Promise<void>; onExpertChange?(id: string): void }
})) {
  const { t } = useTranslation()
  const account = useAuth(s => s.account)
  const { config, state, expert, activeExpertId, preferences, rules, skills, tools, counts } = useCapabilitySelection({
    draftExpert: props.draft?.expert,
    sessionId: props.sessionId, expertId: props.expertId, configurationRevision: props.configurationRevision, changes: props.draft?.changes,
  })
  const load = useSettings(s => s.loadResources)
  const requiredBooks = props.draft ? expert?.knowledgeBaseIds ?? [] : preferences?.required_knowledge_base_ids ?? []
  const books = [...new Set([...(preferences?.knowledge_base_ids ?? []), ...requiredBooks])]
  const setResource = useSettings(s => s.setSessionResourceEnabled)
  const setTool = useSettings(s => s.setSessionToolEnabled)
  const setCredential = useSettings(s => s.setSessionCredential)
  const setBuiltin = useSettings(s => s.setSessionBuiltinToolEnabled)
  const confirmSkills = useSettings(s => s.confirmSessionSkills)
  const selectKnowledge = useSettings(s => s.setSessionKnowledgeBases)
  const prepareSkill = useSettings(s => s.prepareSkill)
  const showConnectorSetup = useConnectorSetup(s => s.show)
  const [error, setError] = useState<string | null>(null)
  const request = useRef(0)
  const refresh = () => {
    if (!props.sessionId || props.disabled) return
    const current = ++request.current
    setError(null)
    void load(props.sessionId).catch(error => { if (request.current === current) setError(errorMessage(error)) })
  }
  useEffect(() => () => { request.current++ }, [props.sessionId, load])
  const change = async (change: ResourcePreferenceChange) => {
    if (props.draft) {
      await props.draft.onChange(change)
      if (change.kind === 'resource' && change.enabled && change.id.startsWith('skill/server/')) {
        try { await prepareSkill(change.id.slice('skill/server/'.length)) }
        catch { throw new Error(t('capabilities.issues.skillUnavailable')) }
      }
      return
    }
    if (change.kind === 'connector_credential') await setCredential(props.sessionId, change.connectorId, change.credentialId)
    if (change.kind === 'resource') await setResource(props.sessionId, change.id, change.enabled)
    if (change.kind === 'mcp_tool') await setTool(props.sessionId, change.server, change.name, change.enabled)
    if (change.kind === 'builtin_tool') await setBuiltin(props.sessionId, change.name, change.enabled)
    if (change.kind === 'skill_selection') await confirmSkills(props.sessionId, change.ids)
    if (change.kind === 'knowledge_selection') await selectKnowledge(props.sessionId, change.ids)
  }
  const submenu = { disabled: props.disabled, readOnlyHint: props.readOnlyReason && t('capabilities.' + props.readOnlyReason) }
  const common = { disabled: props.disabled || Boolean(props.readOnlyReason), draft: Boolean(props.draft), loading: !config || !preferences,
    onManage: (section: CapabilitySection) => { props.onCloseMenu(); props.onManage(section) } }
  const rulesLoading = common.loading || config?.rulesReady === false
  const configureConnection = async (connection: ToolConnection) => {
    const credential = connection.credential
    if (!credential) { common.onManage('tools'); return }
    const current = request.current
    // 已开启的可选连接先关闭，修复凭证后由用户确认重新启用。
    if (!connection.locked && connection.selected) await change({ kind: 'resource', id: 'mcp/' + connection.id, enabled: false })
    if (current !== request.current) return
    showConnectorSetup({ connectorId: credential.connectorId, credentialId: credential.selectedId,
      onEnable: credentialId => change({ kind: 'connector_credential', connectorId: credential.connectorId, credentialId }) })
    props.onCloseMenu()
  }
  // 已开启却一份可用凭证都没有：顶部给修复入口。有凭证可选只是没定的，在连接器详情里就地选，不另给按钮
  const blockedConnection = tools.connections.find(connection => connection.selected && connection.credential && !connection.credential.choices.length)
  const reason = error || state?.error
  const failure = reason && <div role="alert" className="flex items-center gap-2 text-xs text-destructive"><span className="min-w-0 flex-1">{friendlyError(reason, t)}</span><Button size="xs" variant="ghost" onClick={refresh}>{t('session.retry')}</Button></div>
  const feedback = (loading = common.loading) => <>
    {failure}
    {loading && <p role="status" className="capability-note">{t('session.loading')}</p>}
  </>
  return <>
    <ComposerSubmenu {...submenu} label={t('capabilities.rules.label')} count={counts.rules} icon={Shield01Icon} onOpen={refresh}>
      {feedback(rulesLoading)}
      <RulesPanel {...common} loading={rulesLoading} items={rules} onChange={change} />
    </ComposerSubmenu>
    {(props.onExpertChange || props.draft?.onExpertChange) && <ComposerSubmenu {...submenu} label={t('capabilities.experts.label')} icon={GraduationCapIcon} disabled={props.disabled || !config}>
      <ExpertPanel {...common} experts={config?.expertSummaries ?? []} value={activeExpertId} onSelect={id => { props.onCloseMenu(); (props.onExpertChange ?? props.draft?.onExpertChange)?.(id) }} />
    </ComposerSubmenu>}
    <ComposerSubmenu {...submenu} label={t('capabilities.skills.label')} count={counts.skills} icon={BookOpen01Icon} onOpen={refresh}>
      {state?.skillSelectionNeedsReview && <div className="space-y-2 p-3"><p className="text-xs text-muted-foreground">{t('settings.skills.reviewSelection')}</p><Button size="sm" disabled={common.disabled} onClick={() => void change({ kind: 'skill_selection', ids: skills.filter(skill => skill.selected && !skill.locked).map(skill => skill.id) }).catch(error => setError(errorMessage(error)))}>{t('settings.skills.confirmSelection')}</Button></div>}
      {feedback()}<SkillsPanel {...common} items={skills} onChange={change}
        onUseSkill={props.onUseSkill ? () => { props.onCloseMenu(); props.onUseSkill?.() } : undefined} />
    </ComposerSubmenu>
    <ComposerSubmenu {...submenu} label={t('settings.sections.knowledgeBases')} count={books.length} icon={LibraryIcon} onOpen={refresh}>
      {failure}<KnowledgePicker ids={books} requiredIds={requiredBooks} disabled={common.disabled || common.loading} onChange={c => change(props.draft && c.kind==='knowledge_selection' ? {...c, ids:c.ids.filter(id => !requiredBooks.includes(id) || preferences?.knowledge_base_ids?.includes(id))} : c)} onManage={() => common.onManage('knowledgeBases')} />
    </ComposerSubmenu>
    <ComposerSubmenu {...submenu} label={t('capabilities.tools.label')} count={counts.connections} icon={McpServerIcon} onOpen={refresh}>
      {feedback()}
      {blockedConnection && <Button size="xs" variant="outline" className="m-2" disabled={common.disabled || common.loading} onClick={() => void configureConnection(blockedConnection).catch(notifyError)}>
        {t('capabilities.tools.configureConnection', { name: blockedConnection.name })}
      </Button>}
      <ToolsPanel key={JSON.stringify([account?.server?.url, account?.id, props.sessionId])} {...common} {...tools} onChange={change} onConfigureConnection={configureConnection} />
    </ComposerSubmenu>
  </>
}
