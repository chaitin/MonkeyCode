import { isChatModel } from '@monkeyai/protocol/models'
import type { ChatModelListing } from '@monkeyai/protocol'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import { toast } from 'sonner'
import { Empty, EmptyDescription, EmptyHeader } from '@monkeyai/ui/components/empty'
import { useSessions } from '@/features/sessions/store'
import { useSettings, type ModelListing } from '@/features/settings/store'
import { SessionControls } from '@/widgets/session-controls/SessionControls'
import { SessionHeader } from '@/features/sessions/SessionHeader'
import { ConversationCapabilities } from '@/widgets/capabilities/ConversationCapabilities'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { ConversationComposer, type ComposerHandle } from '@/features/sessions/ConversationComposer'
import { sessionDraftKey } from '@/features/sessions/drafts'
import { ConversationOutline } from '@/features/sessions/ConversationOutline'
import { PendingMessages } from '@/features/sessions/PendingMessages'
import { useSessionSkillCommands } from '@/widgets/capabilities/useSessionSkillCommands'
import { useAuth } from '@/entities/account/store'
import { useProjects } from '@/features/projects/store'
import { PageHeader } from '@/shared/layout/PageHeader'
import { DisconnectedBanner } from '@/features/sessions/DisconnectedBanner'
import { TaskProgress } from '@/features/sessions/TaskProgress'
import { ToolProgressSummary } from '@/features/sessions/ToolProgressSummary'
import { BackgroundActivity } from '@/features/sessions/BackgroundActivity'
import { SubagentDialog } from '@/features/sessions/SubagentDialog'
import { TranscriptView } from '@/features/sessions/TranscriptView'
import { useContextPanel } from '@/features/workspace/useContextPanel'

// Zustand 的快照必须保持引用稳定，包括配置尚未加载或断线清空后的空列表。
const EMPTY_MODELS: ModelListing[] = []

// 会话页只做组装：消息流是 store 里的投影；发送/停止/审批/答题都经 store 走 ACP。
// 工作区面板由这里接给头部和成果摘要，sessions 与 workspace 两个 feature 互不 import。
// 对话大纲导航轨浮在消息流左侧，在正文容器里找消息行做跳转与跟随。
export function SessionPage() {
  const { t } = useTranslation()
  const { id = '' } = useParams()
  const settingsDialog = useSettingsDialog()
  const accountId = useAuth((s) => s.account?.id)
  const view = useSessions((s) => s.views[id])
  const project = useProjects((s) => s.projects.find((project) => project.id === view?.projectId))
  const known = useSessions((s) => s.sessions.some((x) => x.id === id))
  const ready = useSessions((s) => s.ready)
  const skillCommands = useSessionSkillCommands(id, ready && Boolean(view), view?.expertId)
  const open = useSessions((s) => s.open)
  const acknowledge = useSessions((s) => s.acknowledge)
  const showSubagentList = useSessions((s) => s.showSubagentList)
  const send = useSessions((s) => s.send)
  const queue = useSessions((s) => s.queue)
  const cancel = useSessions((s) => s.cancel)
  const setMode = useSessions((s) => s.setMode)
  const setModel = useSessions((s) => s.setModel)
  const setThinking = useSessions((s) => s.setThinking)
  const compact = useSessions((s) => s.compact)
  const allModels = useSettings((s) => s.config?.models.all ?? EMPTY_MODELS)
  // 目录里还有生图这类模型，交给别的模式用；发消息只能选对话模型。过滤放在 selector 外，快照要稳定
  const modelList = useMemo(() => allModels.filter(isChatModel), [allModels])
  const loadConfig = useSettings((s) => s.load)
  const hasConfig = useSettings((s) => s.config !== null)
  const workspace = useContextPanel()
  const transcriptRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<ComposerHandle>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    if (ready && !hasConfig) void loadConfig()
  }, [ready, hasConfig, loadConfig])

  useEffect(() => {
    if (!ready || !id) return
    setLoadError(null)
    // 进入会话就算看过：完成、出错、中断的圆点在这里清掉，不依赖窗口焦点；待处理的请求要回答后才清
    open(id).then(() => acknowledge(id)).catch((err: Error) => setLoadError(err.message))
    void queue({ sessionId: id, action: 'get' }).catch(() => {})
  }, [ready, id, open, acknowledge, queue])

  if (!view) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader title={t('nav.newSession')} />
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyDescription>{loadError || (ready && !known) ? t('session.notFound') : t('session.loading')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    )
  }

  const running = view.status === 'running' || Boolean(view.queue?.submittingId)
  // 会话空闲但还有后台命令或子代理在跑：状态行提示数量，点击展开页头的子代理列表
  const backgroundTasks = view.tasks.filter((task) => task.status === 'running').length
  const activity =
    view.queue?.submittingId && view.queue.dispatchingId !== view.queue.submittingId
      ? 'preparing'
      : view.status === 'error'
      ? 'error'
      : view.ask
        ? 'awaitingApproval'
        : view.question
          ? 'awaitingInput'
          : running
            ? 'running'
            : view.compacting
              ? 'compacting'
              : view.status === 'interrupted'
                ? 'interrupted'
                : undefined

  return (
    <div className="chat-page flex h-full flex-col">
      <SessionHeader session={view} projectName={project?.name ?? (view.projectId ? t('projects.title') : undefined)} workspace={{ visible: workspace.visible, show: () => workspace.show() }} />

      <DisconnectedBanner />
      <div ref={transcriptRef} className="chat-body">
        <ConversationOutline sessionId={view.id} transcriptRef={transcriptRef} />
        <div className="chat-main">
          <TranscriptView view={view} onOpenFile={workspace.openFile} />

          <div className="chat-column shrink-0 pb-4 pt-2">
            <ConversationComposer
              ref={composerRef}
              queueEditingIds={view.queue?.editingIds}
              queueEventSeq={view.queueSeq}
              pendingSlot={<PendingMessages key={view.id} sessionId={view.id} queue={view.queue} error={view.queueError} disabled={!ready} onAction={queue} onEdit={message => composerRef.current?.editQueuedMessage(message)} />}
              draftKey={sessionDraftKey(accountId, view.id)}
              sessionId={view.id}
              running={running}
              activity={activity}
              activitySlot={!running && backgroundTasks > 0 ? <BackgroundActivity count={backgroundTasks} onClick={() => showSubagentList(true)} /> : view.plan.length > 0 ? <TaskProgress plan={view.plan} running={running} activity={activity} /> : view.toolProgress ? <ToolProgressSummary progress={view.toolProgress} running={running} activity={activity} /> : undefined}
              disabled={!ready}
              configuring={view.configuring}
              mode={view.mode}
              onModeChange={(mode) => setMode(view.id, mode)}
              context={view.context ?? { size: modelList.find((model) => model.id === view.model)?.context_window_tokens }}
              workspace={view.cwd}
              onSubmit={(text, files) => send(view.id, text, files)}
              onBeginQueuedEdit={async (id, editId) => {
                if (useAuth.getState().account?.id !== accountId) throw new Error('Account changed')
                await queue({ sessionId: view.id, action: 'beginEdit', id, editId })
                const current = useSessions.getState().views[view.id]?.queue?.messages.find(message => message.id === id)
                if (!current) throw new Error(t('session.queue.editUnavailable'))
                return current
              }}
              onCancelQueuedEdit={async (id, editId) => {
                if (useAuth.getState().account?.id !== accountId) return
                await queue({ sessionId: view.id, action: 'endEdit', id, editId })
              }}
              onSaveQueuedMessage={async (id, text, files, keepAttachments, editId) => {
                if (useAuth.getState().account?.id !== accountId) throw new Error('Account changed')
                try {
                  await queue({ sessionId: view.id, action: 'beginEdit', id, editId })
                  await queue({ sessionId: view.id, action: 'update', id, editId, text, keepAttachments, attachments: files.map(file => ({ uri: file.uri, name: file.name })) })
                }
                catch (error) { void queue({ sessionId: view.id, action: 'get' }).catch(() => {}); throw error }
              }}
              onCancel={() => cancel(view.id)}
              onCompact={async () => {
                // 压缩记录经 session/update 进入消息流；低于阈值时引擎不改历史，只提示
                const result = await compact(view.id)
                if (result?.skipped) toast.info(t('session.compaction.skipped'))
              }}
              skillCommands={skillCommands}
              skillsLoading={!hasConfig}
              capabilityControl={(closeMenu, useSkill) => <ConversationCapabilities key={view.id} sessionId={view.id} expertId={view.expertId} disabled={!ready} onCloseMenu={closeMenu} onUseSkill={useSkill}
                onManage={settingsDialog.show} />}
              modelControl={
                <SessionControls
                  models={modelList}
                  modelId={view.model}
                  thinking={view.thinking}
                  disabled={!ready || running || view.configuring}
                  onModelChange={(model, thinking) => setModel(view.id, model, thinking)}
                  onThinkingChange={(thinking) => setThinking(view.id, thinking)}
                />
              }
            />
          </div>
        </div>
      </div>
      <SubagentDialog onOpenFile={workspace.openFile} />
    </div>
  )
}
