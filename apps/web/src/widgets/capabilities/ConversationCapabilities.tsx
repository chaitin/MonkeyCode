/**
 * [INPUT]: 依赖设置目录、会话偏好、草稿变更回调与凭证配置请求入口。
 * [OUTPUT]: 导出 ConversationCapabilities，组合能力菜单并提交当前对话的资源选择。
 * [POS]: composer 的能力协调器；配置前保留全局有效默认值，启用动作只写当前对话；只有没凭证可用时才在面板顶部给修复入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen01Icon, McpServerIcon, Shield01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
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

interface CapabilityProps {
  expertId?: string
  disabled?: boolean
  onManage(section: CapabilitySection): void
  onCloseMenu(): void
  onUseSkill?(): void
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
  const prepareSkill = useSettings(s => s.prepareSkill)
  const preserveConnectorDefault = useSettings(s => s.preserveConnectorDefault)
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
  const expert = sessionExpert ?? config?.expertSummaries.find(e => e.id === props.expertId)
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
  }
  const common = { disabled: props.disabled, draft: Boolean(props.draft), loading: !config || !preferences,
    onManage: (section: CapabilitySection) => { props.onCloseMenu(); props.onManage(section) } }
  const configureConnection = async (connection: ToolConnection) => {
    const credential = connection.credential
    if (!credential) { common.onManage('tools'); return }
    const current = request.current
    // 凭证变动会改变隐式默认值；先固定原值，已有显式偏好不覆盖。
    await preserveConnectorDefault(credential.connectorId)
    if (current !== request.current) return
    // 草稿固定为关闭，避免新增唯一凭证后默认规则提前开启；已开启的可选连接先关闭。
    if (!connection.locked && (props.draft || connection.selected)) await change({ kind: 'resource', id: 'mcp/' + connection.id, enabled: false })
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
    <ComposerSubmenu label={t('capabilities.rules.label')} icon={Shield01Icon} disabled={props.disabled} onOpen={refresh}>
      {feedback(common.loading || config?.rulesReady === false)}<RulesPanel {...common} loading={common.loading || config?.rulesReady === false} items={rules} onChange={change} />
    </ComposerSubmenu>
    {props.draft?.onExpertChange && <ComposerSubmenu label={t('capabilities.experts.label')} icon={SparklesIcon} disabled={props.disabled || !config}>
      <ExpertPanel {...common} experts={config?.expertSummaries ?? []} value={expert?.id ?? props.expertId ?? ''} onSelect={props.draft.onExpertChange} />
    </ComposerSubmenu>}
    <ComposerSubmenu label={t('capabilities.skills.label')} icon={BookOpen01Icon} disabled={props.disabled} onOpen={refresh}>
      {state?.skillSelectionNeedsReview && <div className="space-y-2 p-3"><p className="text-xs text-muted-foreground">{t('settings.skills.reviewSelection')}</p><Button size="sm" onClick={() => void change({ kind: 'skill_selection', ids: skills.filter(skill => skill.selected && !skill.locked).map(skill => skill.id) }).catch(error => setError(errorMessage(error)))}>{t('settings.skills.confirmSelection')}</Button></div>}
      {feedback()}<SkillsPanel {...common} items={skills} onChange={change}
        onUseSkill={props.onUseSkill ? () => { props.onCloseMenu(); props.onUseSkill?.() } : undefined} />
    </ComposerSubmenu>
    <ComposerSubmenu label={t('capabilities.tools.label')} icon={McpServerIcon} disabled={props.disabled} onOpen={refresh}>
      {feedback()}
      {blockedConnection && <Button size="xs" variant="outline" className="m-2" disabled={common.disabled || common.loading} onClick={() => void configureConnection(blockedConnection).catch(notifyError)}>
        {t('capabilities.tools.configureConnection', { name: blockedConnection.name })}
      </Button>}
      <ToolsPanel {...common} {...tools} onChange={change} onConfigureConnection={configureConnection} />
    </ComposerSubmenu>
  </>
}
