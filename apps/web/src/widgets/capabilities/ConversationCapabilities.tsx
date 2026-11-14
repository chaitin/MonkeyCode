/**
 * [INPUT]: 依赖设置目录、会话偏好、草稿变更回调与凭证配置请求入口。
 * [OUTPUT]: 组合能力、知识库与专家菜单；多选入口显示当前勾选数量，知识库范围、资源选择和执行专家选择分别提交。
 * [POS]: composer 的能力协调器；配置凭证不写全局开关，启用动作只写当前对话；只有没凭证可用时才在面板顶部给修复入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen01Icon, GraduationCapIcon, LibraryIcon, McpServerIcon, Shield01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { ComposerSubmenu } from '@/features/sessions/ComposerMenu'
import type { ResourcePreferenceChange } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { useLocalizedConfig, useLocalizedExpert } from '@/features/settings/useLocalized'
import { useConnectorSetup } from '@/features/settings/connector-setup'
import { ExpertPanel, RulesPanel, SkillsPanel, ToolsPanel, type CapabilitySection } from './CapabilityPickers'
import { draftPreferences, ruleChoices, skillChoices, toolChoices, type ToolConnection } from './capability-choices'
import { errorMessage } from '@/shared/errors'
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
  expertDisabled?: boolean
}

/** New conversations edit a draft; existing conversations use only their own saved choices. Drafts without onExpertChange hide expert choice. */
export function ConversationCapabilities(props: CapabilityProps & ({
  sessionId: string
  draft?: never
} | {
  sessionId?: never
  draft: { changes: ResourcePreferenceChange[]; onChange(change: ResourcePreferenceChange): void; onExpertChange?(id: string): void }
})) {
  const { t } = useTranslation()
  const config = useLocalizedConfig()
  const state = useSettings(s => props.sessionId ? s.sessionResources[props.sessionId] : undefined)
  const load = useSettings(s => s.loadResources)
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
  const sessionExpert = useLocalizedExpert(state?.expert)
  const useSnapshot = state && (state.configurationRevision ?? 0) >= (props.configurationRevision ?? 0)
  const activeId = useSnapshot ? sessionExpert?.id ?? '' : props.expertId
  const expert = (useSnapshot ? sessionExpert : undefined) ?? config?.expertSummaries.find(e => e.id === activeId)
  const preferences = props.draft && config ? draftPreferences(config, props.draft.changes, expert) : state?.preferences
  const rules = config && preferences ? ruleChoices(config, preferences, expert, state) : []
  const skills = config && preferences ? skillChoices(config, preferences, expert, state) : []
  const tools = config && preferences ? toolChoices(config, preferences, state, expert) : { builtin: [], connections: [] }
  const change = async (change: ResourcePreferenceChange) => {
    if (props.draft) {
      props.draft.onChange(change)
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
  const common = { disabled: props.disabled, draft: Boolean(props.draft), loading: !config || !preferences,
    onManage: (section: CapabilitySection) => { props.onCloseMenu(); props.onManage(section) } }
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
  const failure = (error || state?.error) && <div role="alert" className="flex items-center gap-2 text-xs text-destructive"><span className="min-w-0 flex-1">{error || state?.error}</span><Button size="xs" variant="ghost" onClick={refresh}>{t('session.retry')}</Button></div>
  const feedback = (loading = common.loading) => <>
    {failure}
    {loading && <p role="status" className="capability-note">{t('session.loading')}</p>}
  </>
  return <>
    <ComposerSubmenu label={t('capabilities.rules.label')} count={rules.filter(rule => rule.selected).length} icon={Shield01Icon} disabled={props.disabled} onOpen={refresh}>
      {feedback(common.loading || config?.rulesReady === false)}<RulesPanel {...common} loading={common.loading || config?.rulesReady === false} items={rules} onChange={change} />
    </ComposerSubmenu>
    {(props.onExpertChange || props.draft?.onExpertChange) && <ComposerSubmenu label={t('capabilities.experts.label')} icon={GraduationCapIcon} disabled={props.disabled || props.expertDisabled || !config}>
      <ExpertPanel {...common} experts={config?.expertSummaries ?? []} value={props.expertId ?? ''} onSelect={id => { props.onCloseMenu(); (props.onExpertChange ?? props.draft?.onExpertChange)?.(id) }} />
    </ComposerSubmenu>}
    <ComposerSubmenu label={t('capabilities.skills.label')} count={skills.filter(skill => skill.selected).length} icon={BookOpen01Icon} disabled={props.disabled} onOpen={refresh}>
      {state?.skillSelectionNeedsReview && <div className="space-y-2 p-3"><p className="text-xs text-muted-foreground">{t('settings.skills.reviewSelection')}</p><Button size="sm" onClick={() => void change({ kind: 'skill_selection', ids: skills.filter(skill => skill.selected && !skill.locked).map(skill => skill.id) }).catch(error => setError(errorMessage(error)))}>{t('settings.skills.confirmSelection')}</Button></div>}
      {feedback()}<SkillsPanel {...common} items={skills} onChange={change}
        onUseSkill={props.onUseSkill ? () => { props.onCloseMenu(); props.onUseSkill?.() } : undefined} />
    </ComposerSubmenu>
    <ComposerSubmenu label={t('settings.sections.knowledgeBases')} count={preferences?.knowledge_base_ids?.length ?? 0} icon={LibraryIcon} disabled={props.disabled} onOpen={refresh}>
      {failure}<KnowledgePicker ids={preferences?.knowledge_base_ids ?? []} disabled={props.disabled || common.loading} onChange={change} onManage={() => common.onManage('knowledgeBases')} />
    </ComposerSubmenu>
    <ComposerSubmenu label={t('capabilities.tools.label')} count={tools.connections.filter(connection => connection.selected).length} icon={McpServerIcon} disabled={props.disabled} onOpen={refresh}>
      {feedback()}
      {blockedConnection && <Button size="xs" variant="outline" className="m-2" disabled={common.disabled || common.loading} onClick={() => void configureConnection(blockedConnection).catch(notifyError)}>
        {t('capabilities.tools.configureConnection', { name: blockedConnection.name })}
      </Button>}
      <ToolsPanel {...common} {...tools} onChange={change} onConfigureConnection={configureConnection} />
    </ComposerSubmenu>
  </>
}
