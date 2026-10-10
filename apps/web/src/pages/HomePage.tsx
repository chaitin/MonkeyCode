/**
 * [INPUT]: 依赖会话、项目、设计选择与当前服务器的品牌状态。
 * [OUTPUT]: 提供 Work 与 Design 新建会话页面，并按任务类型展示模板与适用的设计资源。
 * [POS]: 页面组合层；收集初始偏好后交给会话 store 创建并导航。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useParams } from 'react-router'
import { Button } from '@monkeyai/ui/components/button'
import { BrandLogo } from '@/shared/ui/BrandLogo'
import { SidebarTrigger, useSidebar } from '@monkeyai/ui/components/sidebar'
import { useSessions } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { ConversationCapabilities } from '@/widgets/capabilities/ConversationCapabilities'
import { draftSkillCommands, replaceDraftChange } from '@/widgets/capabilities/capability-choices'
import { useAuth } from '@/entities/account/store'
import { useBranding } from '@/entities/branding/useBranding'
import { searchWorkspaceFiles } from '@/entities/workspace-search/search'
import { host } from '@/services/host'
import { isChatModel } from '@monkeyai/protocol/models'
import type { DesignCatalogItem, DesignTaskSelection, ModelThinking, ResourcePreferenceChange, SessionPermissionMode } from '@monkeyai/protocol'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { SessionControls } from '@/widgets/session-controls/SessionControls'
import { ConversationComposer, type ComposerHandle } from '@/features/sessions/ConversationComposer'
import { DesignResourcePicker, styleContextForPrimary } from '@/features/sessions/DesignResourcePicker'
import { saveDesignPreferences, withInitialDesignPreferences } from '@/features/sessions/initial-design-preferences'
import { newSessionDraftKey } from '@/features/sessions/drafts'
import { thinkingForModel } from '@/features/sessions/thinking'
import { notifyError } from '@/shared/notify-error'
import { useProjects } from '@/features/projects/store'
import { ProjectFolderSelect } from '@/features/projects/ProjectFolderSelect'
import { DesignCategoryPicker, DesignExamples, DesignSelectionChip, DesignTaskPicker, InspirationGuide, type DesignCategory, type DesignPrimaryCategory, useDesignCatalog } from '@/features/sessions/DesignTaskPicker'
import './home.css'

const genericDesignTask = (): DesignTaskSelection => ({
  templateRef: null,
  designSystemRef: null,
  styleRef: null,
  mediaModelId: null,
})

// 新建会话：工作区 + 任务描述 → session/new → 进入会话页，首条消息由 store 直接发出。
export function HomePage() {
  const { t, i18n } = useTranslation()
  const { productName } = useBranding()
  const accountId = useAuth((s) => s.account?.id)
  const { open: sidebarOpen, isMobile } = useSidebar()
  const navigate = useNavigate()
  const location = useLocation()
  const settingsDialog = useSettingsDialog()
  const requestedExpert = new URLSearchParams(location.search).get('expert') ?? ''
  const requestedCwd = typeof location.state?.cwd === 'string' ? location.state.cwd : ''
  const { projectId } = useParams()
  const projects = useProjects((state) => state.projects)
  const projectsLoaded = useProjects((state) => state.loaded)
  const projectsError = useProjects((state) => state.error)
  const requestedProject = projects.find((project) => project.id === projectId)
  const ready = useSessions((s) => s.ready)
  const connectError = useSessions((s) => s.connectError)
  const createSession = useSessions((s) => s.create)
  const init = useSessions((s) => s.init)
  const config = useSettings((s) => s.config)
  const loadConfig = useSettings((s) => s.load)
  const experts = config?.experts.filter(expert => !config.expertIssues[expert.id]) ?? []
  const [expert, setExpert] = useState(requestedExpert)
  const [resourceChanges, setResourceChanges] = useState<ResourcePreferenceChange[]>([])
  const [designMode, setDesignMode] = useState(false)
  const [design, setDesign] = useState<DesignTaskSelection>()
  const [designPrimary, setDesignPrimary] = useState<DesignPrimaryCategory>()
  const [designCategory, setDesignCategory] = useState<DesignCategory>()
  const [selectedTemplate, setSelectedTemplate] = useState<DesignCatalogItem | null>(null)
  const [selectedStyle, setSelectedStyle] = useState<DesignCatalogItem | null>(null)
  const [selectedSystem, setSelectedSystem] = useState<DesignCatalogItem | null>(null)
  const suggestedPrompt = useRef<string | null>(null)
  const { catalog: designCatalog, loading: designCatalogLoading } = useDesignCatalog(designPrimary && designCategory ? design?.designType : undefined, designCategory)
  useEffect(() => { setExpert(requestedExpert); setResourceChanges([]); setDesignMode(false); setDesign(undefined); setDesignPrimary(undefined); setDesignCategory(undefined); setSelectedTemplate(null); setSelectedStyle(null); setSelectedSystem(null); suggestedPrompt.current = null }, [accountId, projectId, requestedExpert])
  const [modelChoice, setModelChoice] = useState<string>()
  const [thinkingChoice, setThinkingChoice] = useState<{ model: string; value: ModelThinking } | null>(null)
  const [mode, setMode] = useState<SessionPermissionMode>('auto')
  const models = config?.models.all.filter(isChatModel) ?? []
  const expertModel = experts.find((item) => item.id === expert)?.default_model
  const defaultModel =
    [expertModel, config?.models.default_model_id].find((id) => models.some((model) => model.id === id && model.ready)) ?? models.find((model) => model.ready)?.id
  const selectedModel = models.find((model) => model.id === (modelChoice ?? defaultModel))
  const selectedThinking = selectedModel
    ? thinkingForModel(thinkingChoice?.model === selectedModel.id ? thinkingChoice.value : config?.models.thinking?.[selectedModel.id], selectedModel, config?.models.status?.gatewayBaseUrl ?? undefined)
    : null
  const configError = useSettings((s) => s.error)

  // 专家画像和模型目录来自服务端配置。
  useEffect(() => {
    if (ready && !config) void loadConfig()
  }, [ready, config, loadConfig])
  const [cwd, setCwd] = useState('')
  useEffect(() => {
    setCwd(requestedProject?.cwd ?? requestedCwd)
  }, [projectId, requestedProject?.id, requestedProject?.cwd, requestedCwd])
  const composer = useRef<ComposerHandle>(null)
  // `/` 和 `/projects/:id` 是同一个 HomePage，路由之间切换不会重新挂载，输入框上的 autoFocus 只在
  // 首次挂载时生效。换了项目就等于换了一个新任务的起点，光标得自己跟过去。
  useEffect(() => { composer.current?.focus() }, [projectId])
  const [busy, setBusy] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  const selectedProject = projects.find((project) => project.cwd === cwd)
  const missingProject = Boolean(projectId && !requestedProject)
  // 书签还在但文件夹已经不在了：说清楚原因，而不是等 session/new 回一个原因码
  const folderMissing = Boolean(selectedProject?.missing)

  const pick = async () => {
    if (pickingFolder) return
    setPickingFolder(true)
    try {
      const dir = await host.pickFolder()
      if (dir) setCwd(dir)
    } catch (err) {
      notifyError(err)
    } finally {
      setPickingFolder(false)
    }
  }

  const start = async (text: string, attachments: FileAttachment[]) => {
    if (!selectedModel) throw new Error(t('session.selectModel'))
    setBusy(true)
    try {
      const dir = cwd.trim()
      const stylePreference = selectedStyle ? t('design.preference.style', { name: selectedStyle.name, description: selectedStyle.description }) : ''
      const systemPreference = selectedSystem ? t('design.preference.system', { name: selectedSystem.name, description: selectedSystem.description, colors: selectedSystem.colors?.join(i18n.language === 'zh-CN' ? '、' : ', ') ?? t('design.notSelected'), capabilities: selectedSystem.capabilities?.join(i18n.language === 'zh-CN' ? '、' : ', ') ?? t('design.notSelected') }) : ''
      const id = await createSession(
        dir,
        withInitialDesignPreferences(text, design?.designType, t('design.preference.header'), stylePreference, systemPreference),
        { projectId: selectedProject?.id, profile: expert || undefined, model: selectedModel.id, thinking: selectedThinking, mode, resourceChanges, design },
        attachments,
      )
      if (selectedStyle || selectedSystem) {
        try {
          saveDesignPreferences(localStorage, accountId, id, {
            ...(selectedStyle ? { style: selectedStyle } : {}),
            ...(selectedSystem ? { designSystem: selectedSystem } : {}),
            skipped: false,
          })
        } catch { /* Storage may be unavailable. */ }
      }
      void navigate(`/sessions/${id}`, { flushSync: true })
    } catch (err) {
      setBusy(false)
      throw err
    }
  }

  return (
    <div className="chat-page new-session-page">
      {(isMobile || !sidebarOpen) && <SidebarTrigger className="new-session-sidebar-toggle" aria-label={t('nav.showSidebar')} title={t('nav.showSidebar')} />}
      <div className="chat-column new-session-main">
        <div className="new-session-intro">
          <h1><BrandLogo className="new-session-brand-logo" alt="" draggable={false} /><span className="min-w-0 truncate" title={`${productName} ${designMode ? 'Design' : 'Work'}`}>{productName} {designMode ? 'Design' : 'Work'}</span></h1>
          <DesignTaskPicker active={designMode} onChange={(active) => {
            setDesignMode(active)
            if (active) setDesign(current => current ?? genericDesignTask())
            else { setDesign(undefined); setDesignPrimary(undefined); setDesignCategory(undefined); setSelectedStyle(null); setSelectedSystem(null) }
          }} disabled={!ready || busy} />
        </div>

        {designMode && designPrimary !== 'logo' && designPrimary !== 'image' && <div className="new-session-resource">
          <DesignCategoryPicker
            primary={designPrimary}
            disabled={!ready || busy}
            onPrimaryChange={(primary, category) => {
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

        <section className="new-session-entry">
          <ConversationComposer
            ref={composer}
            draftKey={newSessionDraftKey(accountId, projectId)}
            newSession
            appearance={design?.designType === 'video' ? 'video' : 'default'}
            placeholder={designMode ? t('home.designPlaceholder') : undefined}
            headerSlot={design && designPrimary && designPrimary !== 'video' ? <DesignSelectionChip
              primary={designPrimary}
              template={selectedTemplate && selectedTemplate.ref.id === design.templateRef?.id ? selectedTemplate : undefined}
              disabled={busy}
              onRemove={() => { setDesignPrimary(undefined); setDesignCategory(undefined); setSelectedTemplate(null); setSelectedStyle(null); setSelectedSystem(null); setDesign(genericDesignTask()) }}
            /> : undefined}
            designControls={design && styleContextForPrimary(designPrimary) ? <>
              <DesignResourcePicker resource="style" compact context={styleContextForPrimary(designPrimary)} selected={selectedStyle} disabled={busy} onSelect={item => { setSelectedStyle(item); setDesign(current => current ? { ...current, styleRef: item?.ref ?? null } : current) }} />
              <DesignResourcePicker resource="design-system" compact selected={selectedSystem} disabled={busy} onSelect={item => { setSelectedSystem(item); setDesign(current => current ? { ...current, designSystemRef: item?.ref ?? null } : current) }} />
            </> : undefined}
            disabled={!ready || busy || pickingFolder || missingProject || folderMissing || !selectedModel?.ready}
            controlsDisabled={!ready || busy}
            configuring={busy}
            workspace={cwd}
            searchFiles={cwd && !folderMissing ? (query, signal) => searchWorkspaceFiles({ cwd }, query, signal) : undefined}
            workspaceControl={
              <ProjectFolderSelect
                projects={projects}
                workspace={cwd}
                loading={!projectsLoaded && !projectsError}
                error={projectsError}
                disabled={busy || pickingFolder}
                onSelect={(project) => {
                  setCwd(project?.cwd ?? '')
                }}
                onPickFolder={host.kind === 'electron' ? () => void pick() : undefined}
              />
            }
            skillCommands={draftSkillCommands(config, expert, resourceChanges)}
            skillsLoading={!config}
            capabilityControl={(closeMenu, useSkill) => <ConversationCapabilities expertId={expert} disabled={!ready || busy} onManage={settingsDialog.show} onCloseMenu={closeMenu} onUseSkill={useSkill}
              draft={{ changes: resourceChanges, onChange: change => setResourceChanges(previous => replaceDraftChange(previous, change)), onExpertChange: setExpert }} />}
            mode={mode}
            onModeChange={setMode}
            context={{ used: 0, size: selectedModel?.context_window_tokens }}
            onSubmit={start}
            error={
              (missingProject ? projectsError || (projectsLoaded ? t('projects.notFound') : null) : null) ??
              (folderMissing ? t('errors.codes.project_folder_missing') : null) ??
              configError ??
              config?.models.status?.error ??
              (connectError ? `${t('session.connectError')}: ${connectError}` : null)
            }
            modelControl={
              <SessionControls
                models={models}
                modelId={modelChoice ?? defaultModel}
                thinking={selectedThinking}
                disabled={!ready || busy}
                onModelChange={(model, choice) => {
                  setModelChoice(model)
                  setThinkingChoice({ model, value: choice })
                }}
                onThinkingChange={(choice) => {
                  if (selectedModel) setThinkingChoice({ model: selectedModel.id, value: choice })
                }}
              />
            }
          />
          {connectError && (
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void init()}>
              {t('session.retry')}
            </Button>
          )}
        </section>

        {designMode && <InspirationGuide />}

        {design && designPrimary && designCategory && <DesignExamples
          value={design}
          onChange={setDesign}
          catalog={designCatalog}
          loading={designCatalogLoading}
          onUse={(item) => {
            setSelectedTemplate(item)
            if (design.designType === 'prototype' || design.designType === 'slide_deck') {
              const request = t(design.designType === 'prototype' ? 'design.prototypeTemplateRequest' : 'design.pptxTemplateRequest', { name: item.name })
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
