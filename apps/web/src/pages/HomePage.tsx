import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { SidebarTrigger, useSidebar } from '@monkeyai/ui/components/sidebar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@monkeyai/ui/components/dropdown-menu'
import { useSessions } from '@/features/sessions/store'
import { useSettings, type Expert } from '@/features/settings/store'
import { useAuth } from '@/features/auth/store'
import { host } from '@/services/host'
import type { ModelThinking, SessionPermissionMode } from '@monkeyai/protocol'
import type { FileAttachment } from '@monkeyai/host-bridge'
import { SessionControls } from '@/features/sessions/SessionControls'
import { ConversationComposer, type ComposerHandle } from '@/features/sessions/ConversationComposer'
import { thinkingForModel } from '@/features/sessions/thinking'
import { useProjects } from '@/features/projects/store'
import { ProjectFolderSelect } from '@/features/projects/ProjectFolderSelect'
import './home.css'

// 新建会话：工作区 + 任务描述 → session/new → 进入会话页，首条消息由 store 直接发出。
export function HomePage() {
  const { t } = useTranslation()
  const accountId = useAuth((s) => s.account?.id)
  const { open: sidebarOpen, isMobile } = useSidebar()
  const navigate = useNavigate()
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
  const experts = config?.experts ?? []
  const [expert, setExpert] = useState('')
  const [modelChoice, setModelChoice] = useState<string>()
  const [thinkingChoice, setThinkingChoice] = useState<{ model: string; value: ModelThinking } | null>(null)
  const [mode, setMode] = useState<SessionPermissionMode>('auto')
  const models = config?.models.all ?? []
  const expertModel = experts.find((item) => item.id === expert)?.model
  const defaultModel =
    [expertModel, config?.models.default_model_id].find((id) => models.some((model) => model.id === id && model.ready)) ?? models.find((model) => model.ready)?.id
  const selectedModel = models.find((model) => model.id === (modelChoice ?? defaultModel))
  const selectedThinking = selectedModel
    ? thinkingForModel(thinkingChoice?.model === selectedModel.id ? thinkingChoice.value : config?.models.thinking?.[selectedModel.id], selectedModel.protocol)
    : null
  const configError = useSettings((s) => s.error)

  // 专家画像和模型目录来自服务端配置。
  useEffect(() => {
    if (ready && !config) void loadConfig()
  }, [ready, config, loadConfig])
  const [cwd, setCwd] = useState('')
  useEffect(() => {
    setCwd(requestedProject?.cwd ?? '')
  }, [projectId, requestedProject?.id, requestedProject?.cwd])
  const composer = useRef<ComposerHandle>(null)
  const [busy, setBusy] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selectedProject = projects.find((project) => project.cwd === cwd)
  const missingProject = Boolean(projectId && !requestedProject)

  const pick = async () => {
    if (pickingFolder) return
    setPickingFolder(true)
    setError(null)
    try {
      const dir = await host.pickFolder()
      if (dir) setCwd(dir)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setPickingFolder(false)
    }
  }

  const start = async (text: string, attachments: FileAttachment[]) => {
    if (!selectedModel) throw new Error(t('session.selectModel'))
    setBusy(true)
    setError(null)
    try {
      const dir = cwd.trim()
      const id = await createSession(
        dir,
        text,
        { projectId: selectedProject?.id, profile: expert || undefined, model: selectedModel.id, thinking: selectedThinking, mode },
        attachments,
      )
      navigate(`/sessions/${id}`)
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
      throw err
    }
  }

  return (
    <div className="new-session-page">
      {(isMobile || !sidebarOpen) && <SidebarTrigger className="new-session-sidebar-toggle" aria-label={t('nav.showSidebar')} title={t('nav.showSidebar')} />}
      <div className="new-session-main">
        <div className="new-session-intro">
          <h1>{t('home.title')}</h1>
          <p>{t('home.subtitle')}</p>
        </div>

        <section>
          <ConversationComposer
            ref={composer}
            draftKey={'new:' + accountId + ':' + (projectId ?? 'general')}
            newSession
            disabled={!ready || busy || pickingFolder || missingProject || !selectedModel?.ready}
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
                  setError(null)
                }}
                onPickFolder={host.kind === 'electron' ? () => void pick() : undefined}
              />
            }
            profileControl={experts.length > 0 ? <ExpertSelect experts={experts} value={expert} onChange={setExpert} disabled={!ready || busy} /> : undefined}
            mode={mode}
            onModeChange={setMode}
            context={{ used: 0, size: selectedModel?.context_window_tokens }}
            onSubmit={start}
            error={
              (missingProject ? projectsError || (projectsLoaded ? t('projects.notFound') : null) : null) ??
              error ??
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

function ExpertSelect({ experts, value, onChange, disabled }: { experts: Expert[]; value: string; onChange(value: string): void; disabled: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])
  const current = experts.find((expert) => expert.id === value)
  return (
    <div className="new-session-expert">
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          disabled={disabled}
          render={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="composer-tool home-expert-trigger"
              disabled={disabled}
              aria-label={t('home.expert')}
              title={current?.description || t('home.generalExpertHint')}
            />
          }
        >
          <HugeiconsIcon icon={SparklesIcon} size={13} strokeWidth={1.6} />
          <span>{current?.name || t('home.generalExpert')}</span>
          <HugeiconsIcon icon={ArrowDown01Icon} size={10} strokeWidth={1.6} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={7} className="composer-menu home-expert-menu">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t('home.expert')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={value}
              onValueChange={(next) => {
                setOpen(false)
                onChange(next)
              }}
            >
              <DropdownMenuRadioItem value="" closeOnClick>
                {t('home.generalExpert')}
              </DropdownMenuRadioItem>
              {experts.map((expert) => (
                <DropdownMenuRadioItem key={expert.id} value={expert.id} closeOnClick label={expert.name} title={expert.description}>
                  <span className="composer-menu-option">
                    <span>{expert.name}</span>
                    {expert.description && <span className="composer-menu-help line-clamp-2">{expert.description}</span>}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
