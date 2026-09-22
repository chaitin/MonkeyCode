import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen01Icon, McpServerIcon, Shield01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { ComposerSubmenu } from '@/features/sessions/ComposerMenu'
import type { ResourcePreferenceChange } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { ExpertPanel, RulesPanel, SkillsPanel, ToolsPanel, type CapabilitySection } from './CapabilityPickers'
import { draftPreferences, ruleChoices, skillChoices, toolChoices } from './capability-choices'
import { errorMessage } from '@/shared/errors'

interface CapabilityProps {
  expertId?: string
  disabled?: boolean
  onManage(section: CapabilitySection): void
  onCloseMenu(): void
  onUseSkill?(): void
}

/** New conversations edit a draft; existing conversations use only their own saved choices. */
export function ConversationCapabilities(props: CapabilityProps & ({
  sessionId: string
  draft?: never
} | {
  sessionId?: never
  draft: { changes: ResourcePreferenceChange[]; onChange(change: ResourcePreferenceChange): void; onExpertChange(id: string): void }
})) {
  const { t } = useTranslation()
  const config = useSettings(s => s.config)
  const state = useSettings(s => props.sessionId ? s.sessionResources[props.sessionId] : undefined)
  const load = useSettings(s => s.loadResources)
  const setResource = useSettings(s => s.setSessionResourceEnabled)
  const setTool = useSettings(s => s.setSessionToolEnabled)
  const setCredential = useSettings(s => s.setSessionCredential)
  const setBuiltin = useSettings(s => s.setSessionBuiltinToolEnabled)
  const confirmSkills = useSettings(s => s.confirmSessionSkills)
  const prepareSkill = useSettings(s => s.prepareSkill)
  const [error, setError] = useState<string | null>(null)
  const request = useRef(0)
  const refresh = () => {
    if (!props.sessionId || props.disabled) return
    const current = ++request.current
    setError(null)
    void load(props.sessionId).catch(error => { if (request.current === current) setError(errorMessage(error)) })
  }
  useEffect(() => () => { request.current++ }, [props.sessionId, load])
  const expert = state?.expert ?? config?.expertSummaries.find(e => e.id === props.expertId)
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
  const failure = (error || state?.error) && <div role="alert" className="flex items-center gap-2 text-xs text-destructive"><span className="min-w-0 flex-1">{error || state?.error}</span><Button size="xs" variant="ghost" onClick={refresh}>{t('session.retry')}</Button></div>
  const feedback = <>
    {failure}
    {common.loading && <p role="status" className="capability-note">{t('session.loading')}</p>}
  </>
  const saving = state?.updating && <p role="status" className="capability-save-state">{t('capabilities.saving')}</p>
  return <>
    <ComposerSubmenu label={t('capabilities.rules.label')} icon={Shield01Icon} disabled={props.disabled} onOpen={refresh}>
      {failure}<RulesPanel {...common} loading={common.loading || config?.rulesReady === false} items={rules} onChange={change} />{saving}
    </ComposerSubmenu>
    {props.draft && <ComposerSubmenu label={t('capabilities.experts.label')} icon={SparklesIcon} disabled={props.disabled || !config}>
      <ExpertPanel {...common} experts={config?.expertSummaries ?? []} value={expert?.id ?? props.expertId ?? ''} onSelect={props.draft.onExpertChange} />
    </ComposerSubmenu>}
    <ComposerSubmenu label={t('capabilities.skills.label')} icon={BookOpen01Icon} disabled={props.disabled} onOpen={refresh}>
      {state?.skillSelectionNeedsReview && <div className="space-y-2 p-3"><p className="text-xs text-muted-foreground">{t('settings.skills.reviewSelection')}</p><Button size="sm" onClick={() => void change({ kind: 'skill_selection', ids: skills.filter(skill => skill.selected && !skill.locked).map(skill => skill.id) }).catch(error => setError(errorMessage(error)))}>{t('settings.skills.confirmSelection')}</Button></div>}
      {feedback}<SkillsPanel {...common} items={skills} onChange={change}
        onUseSkill={props.onUseSkill ? () => { props.onCloseMenu(); props.onUseSkill?.() } : undefined} />
    </ComposerSubmenu>
    <ComposerSubmenu label={t('capabilities.tools.label')} icon={McpServerIcon} disabled={props.disabled} onOpen={refresh}>
      {feedback}<ToolsPanel {...common} {...tools} onChange={change} />{saving}
    </ComposerSubmenu>
  </>
}
