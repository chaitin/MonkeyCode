/**
 * [INPUT]: 依赖宿主能力、窗口设备目标、路由聚焦请求、会话、项目、目录选择、设计、共享资源选择投影、页面持有的草稿变更入口、凭证配置入口和服务器品牌名称与 Logo。
 * [OUTPUT]: 发送前检查已启用连接器的凭证选择，未确定时保留草稿并打开选择弹窗，确认后先保存默认绑定再更新草稿；通过后交接到创建中对话页，再创建会话与提交首条消息。页面自上而下只有标题、任务卡片和设计分类三块：分类快捷入口放在卡片下方，选择类型时切入设计专家并换成该类型的输入提示，分类按钮留在原位并高亮当前项，不在输入框里再放一枚标签；再点已选分类会清除并恢复手动选择的专家。专家选择留在输入框内，切入设计专家即显示风格和设计系统，不要求先选类型。同步提交项目身份与目录。 目标模式使用同一创建入口并交给真实引擎，创建交接保留目标输入标记以显示气泡上方标签。
 * 按发送时的语言保存设计偏好文字，资源引用保留目录身份。
 * [POS]: 创建失败保留原稿，账号错误交给工作台通知；对话与媒体模型共用分类菜单；媒体选择优先使用页面草稿，否则回显执行设备的账号默认值；创建只提交显式选择，其余由 runtime 继承。页面组合层；远程设计入口禁用，普通任务按目标目录创建。
 * 专家回执沿用可选目录；目录刷新失败保留原因，已准备但编译失败的账号专家阻止提交。账号专家的默认模型与思考档位由设备解析，仅显式选择覆盖。设计偏好随首条消息提交。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useDesignAvailable, useDesignCatalogAvailable, useDesignImagesOnly, useDesignUnavailableKey } from '@/services/design/availability'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ExpertDetailsView, ExpertSummary } from '@monkeyai/protocol'
import { beginSessionCreation, updateSessionCreation } from '@/features/sessions/creation'
import { errorMessage, friendlyError, ReportedError } from '@/shared/errors'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useParams } from 'react-router'
import { Button } from '@monkeyai/ui/components/button'
import { BrandLogo } from '@/entities/branding/BrandLogo'
import { oemBrandLogoUrl } from '@/entities/branding/oem'
import { SidebarTrigger, useSidebar } from '@monkeyai/ui/components/sidebar'
import { supportsGoalMode } from '@/services/acp'
import { useSessions } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { useConnectorSetup } from '@/features/settings/connector-setup'
import { useLocalizedConfig } from '@/features/settings/useLocalized'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { ConversationCapabilities } from '@/widgets/capabilities/ConversationCapabilities'
import { useCapabilitySelection } from '@/widgets/capabilities/useCapabilitySelection'
import { useDraftResourceChange } from '@/widgets/capabilities/useDraftResourceChange'
import { ExpertChip } from '@/widgets/capabilities/ExpertChip'
import { usePrepareSkillCommand } from '@/widgets/capabilities/usePrepareSkillCommand'
import { catalogSkills, draftSkillCommands, replaceDraftChange } from '@/widgets/capabilities/capability-choices'
import { useAuth } from '@/entities/account/store'
import { useBranding } from '@/entities/branding/useBranding'
import { searchWorkspaceFiles } from '@/entities/workspace-search/search'
import { useFolderPicker } from '@/features/projects/useFolderPicker'
import { host, windowTarget } from '@/services/host'
import { isChatModel } from '@monkeyai/protocol/models'
import { connectorServerKey } from '@monkeyai/protocol'
import type { DesignCatalogItem, DesignTaskSelection, ModelThinking, ResourcePreferenceChange, SessionPermissionMode } from '@monkeyai/protocol'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { SessionControls } from '@/widgets/session-controls/SessionControls'
import { ConversationComposer, type ComposerHandle } from '@/features/sessions/ConversationComposer'
import { designResourceCopy, designPreferenceText } from '@/features/sessions/design-resource-copy'
import { DesignResourcePicker, styleContextForPrimary } from '@/features/sessions/DesignResourcePicker'
import { composerMediaKind } from '@/features/sessions/useMediaModels'
import { saveDesignPreferences, withInitialDesignPreferences } from '@/features/sessions/initial-design-preferences'
import { newSessionDraftKey } from '@/features/sessions/drafts'
import { EXPERT_BUILDER_COMMAND, expertBuilderChanges } from '@/features/sessions/expert-builder'
import { followsModelDefault, thinkingForModel } from '@/features/sessions/thinking'
import { notifyError, reportAccountError } from '@/shared/notify-error'
import { useProjects } from '@/features/projects/store'
import { ProjectFolderSelect } from '@/features/projects/ProjectFolderSelect'
import { DesignCategoryPicker, DesignExamples, type DesignCategory, type DesignPrimaryCategory, useDesignCatalog } from '@/features/sessions/DesignTaskPicker'
import './home.css'

const genericDesignTask = (): DesignTaskSelection => ({
  templateRef: null,
  designSystemRef: null,
  styleRef: null,
  mediaModelId: null,
})

// 新建会话：工作区 + 任务描述 → session/new → 进入会话页，首条消息由 store 直接发出。
export function HomePage() {
  const account = useAuth(s => s.account?.id)
  const { projectId } = useParams()
  const receipt = new URLSearchParams(useLocation().search).get('draft')
  return <HomeDraft key={JSON.stringify([account, projectId, receipt])} />
}

function HomeDraft() {
  const { t, i18n } = useTranslation()
  const designAvailable = useDesignAvailable()
  const catalogAvailable = useDesignCatalogAvailable()
  const imagesOnly = useDesignImagesOnly()
  const unavailableKey = useDesignUnavailableKey()
  const remote = windowTarget()?.transport === 'relay' && !designAvailable
  const folderPicker = useFolderPicker()
  const { productName } = useBranding()
  const brandLogo = oemBrandLogoUrl()
  const accountId = useAuth((s) => s.account?.id)
  const { open: sidebarOpen, isMobile } = useSidebar()
  const navigate = useNavigate()
  const location = useLocation()
  const settingsDialog = useSettingsDialog()
  const params = new URLSearchParams(location.search)
  const requestedExpert = params.get('expert') ?? ''
  const receiptDraft = params.get('draft')
  const requestedCwd = typeof location.state?.cwd === 'string' ? location.state.cwd : ''
  const { projectId } = useParams()
  const projects = useProjects((state) => state.projects)
  const projectsLoaded = useProjects((state) => state.loaded)
  const projectsError = useProjects((state) => state.error)
  const ready = useSessions((s) => s.ready)
  const connectError = useSessions((s) => s.connectError)
  const createSession = useSessions((s) => s.create)
  const init = useSessions((s) => s.init)
  const config = useLocalizedConfig()
  const loadConfig = useSettings((s) => s.load)
  const showConnectorSetup = useConnectorSetup(s => s.show)
  const experts = config?.experts.filter(expert => !config.expertIssues[expert.id]) ?? []
  const [expert, setExpert] = useState(requestedExpert)
  const [resourceChanges, setResourceChanges] = useState<ResourcePreferenceChange[]>([])
  const changeResource = useDraftResourceChange(JSON.stringify([accountId, projectId, requestedExpert]), change => setResourceChanges(previous => replaceDraftChange(previous, change)))
  const prepareSkillCommand = usePrepareSkillCommand({ onDraftChange: change => setResourceChanges(previous => replaceDraftChange(previous, change)) })
  const [design, setDesign] = useState<DesignTaskSelection | undefined>(() => requestedExpert === 'monkeyai-design' ? genericDesignTask() : undefined)
  const [designPrimary, setDesignPrimary] = useState<DesignPrimaryCategory>()
  const [designCategory, setDesignCategory] = useState<DesignCategory>()
  const activeExpert = designPrimary ? 'monkeyai-design' : expert
  const serverExpert = config?.server.experts.find(item => item.id === activeExpert)
  // 未准备的专家也有编译占位错误；只有依赖已准备且编译确实失败时才拦截。
  const compileIssue = serverExpert?.prepared ? config?.expertIssues[activeExpert] : undefined
  const expertResourceError = compileIssue === 'expert_skill_unavailable' ? t('settings.experts.detailIssues.skill_disabled')
    : compileIssue === 'expert_rule_unavailable' ? t('settings.experts.detailIssues.rule_missing')
    : compileIssue && compileIssue !== 'expert_unavailable' ? friendlyError(compileIssue, t) : null
  const missingReceiptExpert = Boolean(receiptDraft && requestedExpert && activeExpert === requestedExpert &&
    !config?.expertSummaries.some(item => item.id === activeExpert))
  const syncExperts = useSettings(s => s.syncNow)
  const [syncAttempt, setSyncAttempt] = useState(0)
  const receiptCheck = JSON.stringify([accountId, requestedExpert, receiptDraft, syncAttempt])
  const [checkedReceipt, setCheckedReceipt] = useState<{ key: string; error?: string } | null>(null)
  const receiptResult = ready && missingReceiptExpert && checkedReceipt?.key === receiptCheck ? checkedReceipt : null
  const receiptError = receiptResult ? receiptResult.error ?? t('session.receiptExpertUnavailable') : null
  useEffect(() => {
    if (!ready || !missingReceiptExpert) { setCheckedReceipt(null); return }
    let current = true
    void syncExperts('expert').then(
      () => { if (current) setCheckedReceipt({ key: receiptCheck }) },
      err => { if (current) setCheckedReceipt({ key: receiptCheck, error: errorMessage(err) }) },
    )
    return () => { current = false }
  }, [ready, missingReceiptExpert, syncExperts, receiptCheck])
  const designMode = activeExpert === 'monkeyai-design'
  const [selectedStyle, setSelectedStyle] = useState<DesignCatalogItem | null>(null)
  const [selectedSystem, setSelectedSystem] = useState<DesignCatalogItem | null>(null)
  const suggestedPrompt = useRef<string | null>(null)
  const { catalog: designCatalog, loading: designCatalogLoading, retry: retryDesignCatalog } = useDesignCatalog(catalogAvailable && designPrimary && designCategory ? design?.designType : undefined, designCategory)
  useEffect(() => { setExpert(requestedExpert); setResourceChanges([]); setDesign(requestedExpert === 'monkeyai-design' ? genericDesignTask() : undefined); setDesignPrimary(undefined); setDesignCategory(undefined); setSelectedStyle(null); setSelectedSystem(null); setMediaModelChoices({}); suggestedPrompt.current = null }, [accountId, projectId, requestedExpert])
  const modelDraft = JSON.stringify([accountId, projectId, receiptDraft])
  const [pickedModel, setPickedModel] = useState<{ draft: string; id: string; thinking: ModelThinking | null }>()
  const modelChoice = pickedModel?.draft === modelDraft ? pickedModel : undefined
  const inheritExpertModel = Boolean(serverExpert && !modelChoice)
  const [mode, setMode] = useState<SessionPermissionMode>('auto')
  // 草稿选择覆盖账号默认；异步配置到达时无需重置用户已选的模型。
  const [mediaModelChoices, setMediaModelChoices] = useState<{ image?: string; video?: string }>({})
  const mediaModels = {
    image: mediaModelChoices.image ?? (config?.models.default_image_model_id || undefined),
    video: mediaModelChoices.video ?? (config?.models.default_video_model_id || undefined),
  }
  const models = config?.models.all.filter(isChatModel) ?? []
  const selectExpert = (id: string) => {
    if (id === 'monkeyai-design' && (remote || host.features?.design === false)) { notifyError(new Error(t(unavailableKey))); return }
    setExpert(id)
    if (id === 'monkeyai-design') setDesign(current => current ?? genericDesignTask())
    else { setDesign(undefined); setDesignPrimary(undefined); setDesignCategory(undefined); setSelectedStyle(null); setSelectedSystem(null) }
  }
  const listedModel = serverExpert?.default_model_id || experts.find((item) => item.id === activeExpert)?.default_model
  const getExpertDetails = useSettings(s => s.getExpertDetails)
  const lookupExpert = serverExpert?.available && !serverExpert.prepared ? serverExpert.id : undefined
  const [detailAttempt, setDetailAttempt] = useState(0)
  const lookupKey = JSON.stringify([accountId, lookupExpert, serverExpert?.version, detailAttempt])
  const [lookup, setLookup] = useState<{ key: string; details?: ExpertDetailsView; error?: string }>()
  useEffect(() => {
    if (!lookupExpert) return
    let current = true
    void getExpertDetails(lookupExpert).then(details => {
      if (current) setLookup({ key: lookupKey, details })
    }).catch(error => { if (current) setLookup({ key: lookupKey, error: errorMessage(error) }) })
    return () => { current = false }
  }, [lookupExpert, lookupKey, getExpertDetails])
  const result = lookupExpert && lookup?.key === lookupKey ? lookup : undefined
  const details = result?.details
  const awaitingDetails = Boolean(lookupExpert && !result)
  const detailError = result?.error ?? (details?.available === false ? t('session.receiptExpertUnavailable') : null)
  const summary = config?.expertSummaries.find(item => item.id === activeExpert)
  const draftExpert = useMemo<ExpertSummary | undefined>(() => details && summary ? { ...summary,
    ruleIds: details.rules.map(rule => rule.id), knowledgeBaseIds: details.knowledge_base_ids ?? summary.knowledgeBaseIds,
    connectors: details.connectors.map(({ id, ...dependency }) => ({ ...dependency, connector_id: id })),
    skills: details.skills.map(skill => ({ ...skill, id: 'skill/server/' + skill.id, name: skill.command_name || skill.name, title: skill.name })),
  } : summary, [details, summary])
  const { total: resourceCount, tools } = useCapabilitySelection({ expertId: activeExpert, changes: resourceChanges, draftExpert })
  const expertModel = details ? details.default_model_id : listedModel
  const defaultModel =
    [expertModel, config?.models.default_model_id].find((id) => models.some((model) => model.id === id && model.ready)) ?? models.find((model) => model.ready)?.id
  const selectedModel = models.find((model) => model.id === (modelChoice?.id ?? defaultModel))
  const preference = modelChoice ? modelChoice.thinking : selectedModel ? config?.models.thinking?.[selectedModel.id] : null
  const selectedThinking = selectedModel
    ? thinkingForModel(preference, selectedModel, config?.models.status?.gatewayBaseUrl ?? undefined)
    : null
  const sessionThinking = selectedModel && followsModelDefault(preference, selectedModel) ? null : selectedThinking
  const configError = useSettings((s) => s.error)

  // 专家画像和模型目录来自服务端配置。
  useEffect(() => {
    if (ready && !config) void loadConfig()
  }, [ready, config, loadConfig])
  const workspaceContext = JSON.stringify([accountId, projectId, requestedCwd])
  const [workspaceChoice, setWorkspaceChoice] = useState<{ context: string; projectId?: string; cwd: string }>()
  const choice = workspaceChoice?.context === workspaceContext ? workspaceChoice : undefined
  const selectedProjectId = choice ? choice.projectId : projectId ?? projects.find((project) => project.cwd === requestedCwd)?.id
  const selectedProject = projects.find((project) => project.id === selectedProjectId)
  // 路由项目在本次渲染直接生效，不能等 effect 填目录，否则输入框可能用上一页的目录（或空目录）提交。
  const cwd = selectedProject?.cwd ?? choice?.cwd ?? requestedCwd
  const composer = useRef<ComposerHandle>(null)
  const authoring = new URLSearchParams(location.search).get('compose') === 'skill'
  const initialScope = typeof location.state?.skillScope === 'string' ? location.state.skillScope : ''
  useEffect(() => {
    if (authoring && initialScope) composer.current?.setTextIfEmpty([t('skillDraft.expense', { scope: initialScope }), t('skillDraft.requirements')].join(' '))
  }, [authoring, initialScope, t])
  // 页面复用时 autoFocus 不会重跑；切换项目或再次点击“新建会话”都显式聚焦。
  // 设置弹窗沿用原路由 state，不会产生新的聚焦请求。
  useEffect(() => { composer.current?.focus() }, [projectId, location.state?.focusComposer])
  // 「AI 创建专家」用一次性令牌带过来：同一上下文只预填一次，之后用户改了输入或资源选择都不会被重置。
  // 账号、项目或专家变化会触发上面的重置，令牌键跟着变，重新补上技能选择；输入框已有内容时不会被覆盖。
  const builderRequest = typeof location.state?.expertBuilder === 'string' ? location.state.expertBuilder : ''
  const appliedBuilder = useRef('')
  useEffect(() => {
    const request = [builderRequest, accountId, projectId ?? '', requestedExpert].join('\n')
    if (!builderRequest || !config || appliedBuilder.current === request) return
    appliedBuilder.current = request
    selectExpert('')
    // 目录相关的取值留在页面层：技能来自能力投影，连接键按本机服务名与 server/<id> 组装
    setResourceChanges(expertBuilderChanges({
      skills: catalogSkills(config).filter(skill => !skill.error).map(skill => skill.id),
      rules: (config.resourceRules ?? []).filter(rule => !rule.required).map(rule => rule.id),
      connections: [...config.mcp.map(server => server.name), ...config.server.connectors.map(connector => connectorServerKey(connector.id))],
    }))
    composer.current?.setTextIfEmptyOrMatching(`${EXPERT_BUILDER_COMMAND}\n${t('settings.experts.aiPrompt')}`, null)
    composer.current?.focus()
  }, [builderRequest, config, accountId, projectId, requestedExpert, t])
  const [busy, setBusy] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  const missingProject = Boolean(selectedProjectId && !selectedProject)
  // 书签还在但文件夹已经不在了：说清楚原因，而不是等 session/new 回一个原因码
  const folderMissing = Boolean(selectedProject?.missing)

  const pick = async () => {
    if (pickingFolder) return
    setPickingFolder(true)
    try {
      const dir = await folderPicker.pick(cwd)
      if (dir) setWorkspaceChoice({ context: workspaceContext, projectId: projects.find((project) => project.cwd === dir)?.id, cwd: dir })
    } catch (err) {
      notifyError(err)
    } finally {
      setPickingFolder(false)
    }
  }

  const start = async (text: string, attachments: FileAttachment[], inputOptions?: { goal?: boolean }) => {
    if (awaitingDetails || detailError) throw new Error(detailError ?? t('settings.common.loading'))
    if (expertResourceError) throw new Error(expertResourceError)
    if (missingReceiptExpert) throw new Error(receiptError ?? t('settings.common.loading'))
    if (designMode && remote) throw new Error(t(unavailableKey))
    if (missingProject) throw new Error(projectsError || t('projects.notFound'))
    if (!selectedModel) throw new Error(t('session.selectModel'))
    const unresolved = tools.connections.find(({ selected, credential }) => selected && credential &&
      !credential.choices.some(choice => choice.id === credential.selectedId))
    if (unresolved?.credential) {
      const { connectorId, selectedId } = unresolved.credential
      showConnectorSetup({ connectorId, credentialId: selectedId,
        onEnable: credentialId => changeResource({ kind: 'connector_credential', connectorId, credentialId }) })
      // 弹窗已提供恢复入口；提交失败让输入框保留原稿，不创建等待页或重复报错。
      throw new ReportedError(t('capabilities.issues.credentialRequired'))
    }
    setBusy(true)
    const query = new URLSearchParams(location.search)
    if (activeExpert) query.set('expert', activeExpert)
    else query.delete('expert')
    const search = query.toString()
    const returnTo = location.pathname + (search ? '?' + search : '') + (location.hash || '')
    const creationId = beginSessionCreation({ text, attachments, goal: inputOptions?.goal, returnTo, mode, modelName: inheritExpertModel ? undefined : selectedModel.display_name })
    try {
      void navigate(`/sessions/creating/${creationId}`, { flushSync: true })
      const dir = cwd
      const stylePreference = designPreferenceText(selectedStyle, i18n.language, t)
      const systemPreference = designPreferenceText(selectedSystem, i18n.language, t)
      await createSession(
        dir,
        withInitialDesignPreferences(authoring ? text+'\n\n'+t('skillDraft.authorBrief') : text, designMode, t('design.preference.header'), stylePreference, systemPreference),
        { goal: inputOptions?.goal, projectId: selectedProject?.id, profile: activeExpert || undefined, ...(inheritExpertModel ? {} : { model: selectedModel.id, thinking: sessionThinking }), mode, resourceChanges, design, ...(mediaModelChoices.image || mediaModelChoices.video ? { mediaModels: mediaModelChoices } : {}) },
        attachments,
        id => {
          if (selectedStyle || selectedSystem) {
            try {
              saveDesignPreferences(localStorage, accountId, id, {
                ...(selectedStyle ? { style: selectedStyle } : {}),
                ...(selectedSystem ? { designSystem: selectedSystem } : {}),
                skipped: false,
              })
            } catch { /* Storage may be unavailable. */ }
          }
          updateSessionCreation(creationId, { sessionId: id })
        },
      )
    } catch (err) {
      const message = errorMessage(err)
      updateSessionCreation(creationId, { error: err instanceof Error ? err : message, accountErrorReported: reportAccountError(err, accountId) })
      setBusy(false)
      throw new ReportedError(message)
    }
  }

  return (
    <div className="chat-page new-session-page" data-composer-region>
      {folderPicker.dialog}
      {(isMobile || !sidebarOpen) && <SidebarTrigger className="new-session-sidebar-toggle" aria-label={t('nav.showSidebar')} title={t('nav.showSidebar')} />}
      <div className="chat-column new-session-main">
        <div className="new-session-intro">
          {/* 设计类型直接展示，专家标识留在输入框内。 */}
          <h1>{brandLogo ? (
            <img className="new-session-brand-wordmark" src={brandLogo} alt={productName} draggable={false} />
          ) : (
            <><BrandLogo className="new-session-brand-logo" alt="" draggable={false} /><span className="min-w-0 truncate" title={productName}>{productName}</span></>
          )}</h1>
          {remote && designMode && <p className="text-sm text-muted-foreground">{t(unavailableKey)}</p>}
        </div>

        <section className="new-session-entry">
          <ConversationComposer
            ref={composer}
            headerSlot={authoring ? <Button size="xs" variant="ghost" onClick={()=>{const q=new URLSearchParams(location.search);q.delete('compose');void navigate({pathname:location.pathname,search:q.toString()},{replace:true})}}>{t('skillDraft.exit')}</Button> : undefined}
            draftKey={newSessionDraftKey(accountId, receiptDraft ? 'receipt:' + receiptDraft : projectId)}
            newSession
            goalControl={{ available: ready && supportsGoalMode() && mode !== 'plan' }}
            appearance={designMode ? design?.designType === 'video' ? 'video' : 'canvas' : 'default'}
            placeholder={designMode ? t(designPrimary ? `home.designPlaceholders.${designPrimary}` : 'home.designPlaceholder') : undefined}
            designControls={catalogAvailable && designMode && design ? <>
              <DesignResourcePicker resource="style" compact context={styleContextForPrimary(designPrimary)} selected={selectedStyle} disabled={busy} onSelect={item => { setSelectedStyle(item); setDesign(current => current ? { ...current, styleRef: item?.ref ?? null } : current) }} />
              <DesignResourcePicker resource="design-system" compact selected={selectedSystem} disabled={busy} onSelect={item => { setSelectedSystem(item); setDesign(current => current ? { ...current, designSystemRef: item?.ref ?? null } : current) }} />
            </> : undefined}
            disabled={!ready || busy || pickingFolder || missingProject || folderMissing || !selectedModel?.ready || missingReceiptExpert || Boolean(expertResourceError || detailError) || awaitingDetails}
            controlsDisabled={!ready || busy}
            configuring={busy}
            searchFiles={cwd && !folderMissing ? (query, signal) => searchWorkspaceFiles({ cwd }, query, signal) : undefined}
            workspaceControl={
              <ProjectFolderSelect
                projects={projects}
                workspace={cwd}
                loading={!projectsLoaded && !projectsError}
                error={projectsError}
                disabled={busy || pickingFolder}
                onSelect={(project) => {
                  setWorkspaceChoice({ context: workspaceContext, projectId: project?.id, cwd: project?.cwd ?? '' })
                }}
                onPickFolder={folderPicker.available ? () => void pick() : undefined}
              />
            }
            skillCommands={draftSkillCommands(config, activeExpert, resourceChanges, draftExpert)}
            onPrepareSkill={prepareSkillCommand}
            skillsLoading={!config}
            resourceCount={resourceCount}
            capabilityControl={(closeMenu, useSkill) => <ConversationCapabilities expertId={activeExpert} disabled={!ready || busy} onManage={settingsDialog.show} onCloseMenu={closeMenu} onUseSkill={useSkill}
              draft={{ expert: draftExpert, changes: resourceChanges, onChange: changeResource, onExpertChange: selectExpert }} />}
            expertControl={<ExpertChip expertId={activeExpert} disabled={!ready || busy} onSelect={selectExpert} onManage={settingsDialog.show} />}
            mode={mode}
            onModeChange={setMode}
            onSubmit={start}
            error={
              (missingProject ? projectsError || (projectsLoaded ? t('projects.notFound') : null) : null) ??
              (folderMissing ? t('errors.codes.project_folder_missing') : null) ??
              expertResourceError ?? detailError ?? receiptError ??
              configError ??
              config?.models.status?.error ??
              (connectError ? `${t('session.connectError')}: ${friendlyError(connectError, t)}` : null)
            }
            modelControl={
              <SessionControls
                models={config?.models.all ?? []}
                media={{ kind: composerMediaKind(design?.designType), value: mediaModels, onChange: patch => setMediaModelChoices(choices => ({ ...choices, ...patch })) }}
                modelId={modelChoice?.id ?? defaultModel}
                inheritedModel={inheritExpertModel}
                thinking={sessionThinking}
                disabled={!ready || busy}
                onModelChange={(model, choice) => {
                  setPickedModel({ draft: modelDraft, id: model, thinking: choice })
                }}
                onThinkingChange={(choice) => {
                  if (selectedModel) setPickedModel({ draft: modelDraft, id: selectedModel.id, thinking: choice })
                }}
              />
            }
          />
          {expertResourceError && <Button size="sm" variant="link" onClick={() => settingsDialog.show('experts')}>{t('settings.experts.openSettings')}</Button>}
          {awaitingDetails && <span role="status" className="text-sm text-muted-foreground">{t('settings.common.loading')}</span>}
          {detailError && <Button size="sm" variant="link" onClick={() => setDetailAttempt(n => n + 1)}>{t('settings.resources.reload')}</Button>}
          {ready && missingReceiptExpert && !expertResourceError && (receiptResult
            ? <Button size="sm" variant="link" onClick={() => setSyncAttempt(n => n + 1)}>{t('settings.resources.reload')}</Button>
            : <span role="status" className="text-sm text-muted-foreground">{t('settings.common.loading')}</span>)}
          {connectError && (
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void init()}>
              {t('session.retry')}
            </Button>
          )}
        </section>

        {catalogAvailable && host.features?.design !== false && <div className="new-session-resource">
          <DesignCategoryPicker
            imagesOnly={imagesOnly}
            primary={designPrimary}
            disabled={!ready || busy}
            onPrimaryChange={(primary, category) => {
              if (primary === designPrimary) {
                setDesignPrimary(undefined)
                setDesignCategory(undefined)
                setSelectedStyle(null)
                setSelectedSystem(null)
                setDesign(expert === 'monkeyai-design' ? genericDesignTask() : undefined)
                return
              }
              const nextContext = styleContextForPrimary(primary)
              const styleStillFits = Boolean(nextContext && selectedStyle?.ref.id.startsWith(`${nextContext}-`))
              setDesignPrimary(primary)
              setDesignCategory(category)
              if (!styleStillFits) setSelectedStyle(null)
              if (primary !== 'prototype') setSelectedSystem(null)
              setDesign({ designType: primary === 'pptx' ? 'slide_deck' : primary === 'prototype' ? 'prototype' : primary === 'video' ? 'video' : 'image', designTypeSource: 'user', initialArtifactType: primary, templateRef: null, styleRef: styleStillFits ? design?.styleRef ?? null : null, designSystemRef: primary === 'prototype' ? design?.designSystemRef ?? null : null, mediaModelId: null })
            }}
          />
        </div>}

        {catalogAvailable && design && designPrimary && designCategory && <DesignExamples
          value={design}
          onChange={setDesign}
          catalog={designCatalog}
          loading={designCatalogLoading}
          onRetry={retryDesignCatalog}
          onUse={(item) => {
            if (design.designType === 'prototype' || design.designType === 'slide_deck') {
              const request = t(design.designType === 'prototype' ? 'design.prototypeTemplateRequest' : 'design.pptxTemplateRequest', designResourceCopy(item, i18n.language))
              const style = (item.examplePrompt || item.description || '').trim()
              const prompt = style ? `${request}\n\n${t('design.templateStyle')}${style}` : request
              composer.current?.setTextIfEmptyOrMatching(prompt, suggestedPrompt.current)
              suggestedPrompt.current = prompt
            } else {
              composer.current?.setText(item.examplePrompt || item.description || '')
              suggestedPrompt.current = null
            }
          }}
        />}

      </div>
    </div>
  )
}
