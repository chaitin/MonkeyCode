import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useParams } from 'react-router'
import { Button } from '@monkeyai/ui/components/button'
import { SidebarTrigger, useSidebar } from '@monkeyai/ui/components/sidebar'
import { useSessions } from '@/features/sessions/store'
import { useSettings } from '@/features/settings/store'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { ConversationCapabilities } from '@/widgets/capabilities/ConversationCapabilities'
import { draftSkillCommands, replaceDraftChange } from '@/widgets/capabilities/capability-choices'
import { useAuth } from '@/entities/account/store'
import { host } from '@/services/host'
import { isChatModel } from '@monkeyai/protocol/models'
import type { ModelThinking, ResourcePreferenceChange, SessionPermissionMode } from '@monkeyai/protocol'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { SessionControls } from '@/widgets/session-controls/SessionControls'
import { ConversationComposer, type ComposerHandle } from '@/features/sessions/ConversationComposer'
import { newSessionDraftKey } from '@/features/sessions/drafts'
import { thinkingForModel } from '@/features/sessions/thinking'
import { notifyError } from '@/shared/notify-error'
import { useProjects } from '@/features/projects/store'
import { ProjectFolderSelect } from '@/features/projects/ProjectFolderSelect'
import './home.css'

// 新建会话：工作区 + 任务描述 → session/new → 进入会话页，首条消息由 store 直接发出。
export function HomePage() {
  const { t } = useTranslation()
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
  useEffect(() => { setExpert(requestedExpert); setResourceChanges([]) }, [accountId, projectId, requestedExpert])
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
      const id = await createSession(
        dir,
        text,
        { projectId: selectedProject?.id, profile: expert || undefined, model: selectedModel.id, thinking: selectedThinking, mode, resourceChanges },
        attachments,
      )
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
          <h1>{t('home.title')}</h1>
          <p>{t('home.subtitle')}</p>
        </div>

        <section>
          <ConversationComposer
            ref={composer}
            draftKey={newSessionDraftKey(accountId, projectId)}
            newSession
            disabled={!ready || busy || pickingFolder || missingProject || folderMissing || !selectedModel?.ready}
            controlsDisabled={!ready || busy}
            configuring={busy}
            workspace={cwd}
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

        <div className="new-session-suggestions" role="group" aria-label={t('home.templates')}>
          {['notes', 'report', 'todos', 'compare'].map((key) => (
            <Button key={key} type="button" variant="outline" size="sm" onClick={() => composer.current?.setText(t('home.quickPrompts.' + key))}>
              {t('home.quickTasks.' + key)}
            </Button>
          ))}
        </div>
      </div>
    </div>
  )
}
