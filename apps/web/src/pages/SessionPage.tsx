import { Fragment, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import { StickToBottom } from 'use-stick-to-bottom'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, File01Icon } from '@hugeicons/core-free-icons'
import { Alert, AlertDescription } from '@monkeyai/ui/components/alert'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Empty, EmptyDescription, EmptyHeader } from '@monkeyai/ui/components/empty'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { RadioGroup, RadioGroupItem } from '@monkeyai/ui/components/radio-group'
import { Spinner } from '@monkeyai/ui/components/spinner'
import type { Answer, Question } from '@/services/acp'
import { useSessions, type PermissionAsk, type QuestionAsk, type SessionView, type ViewToolCall } from '@/features/sessions/store'
import { useSettings, type ModelListing } from '@/features/settings/store'
import { SessionControls } from '@/features/sessions/SessionControls'
import { SessionHeader } from '@/features/sessions/SessionHeader'
import { ConversationCapabilities } from '@/features/sessions/ConversationCapabilities'
import { useSettingsDialog } from '@/features/settings/useSettingsDialog'
import { ConversationComposer } from '@/features/sessions/ConversationComposer'
import { useSessionSkillCommands } from '@/features/sessions/useSessionSkillCommands'
import { useAuth } from '@/features/auth/store'
import { useProjects } from '@/features/projects/store'
import { PageHeader } from '@/shared/layout/PageHeader'
import { AssistantMessage } from '@/features/sessions/AssistantMessage'
import { MessageDateSeparator, MessageFooter, messageDay } from '@/features/sessions/MessageMetadata'
import { describeTool } from '@/features/sessions/tool-presentation'
import { ToolDetails } from '@/features/sessions/ToolDetails'
import { TaskProgress } from '@/features/sessions/TaskProgress'
import { ReplyFiles } from '@/features/sessions/ChangedFiles'

// Zustand 的快照必须保持引用稳定，包括配置尚未加载或断线清空后的空列表。
const EMPTY_MODELS: ModelListing[] = []

// 会话页：消息流是 store 里的投影；发送/停止/审批/答题都经 store 走 ACP。
export function SessionPage() {
  const { t } = useTranslation()
  const { id = '' } = useParams()
  const settingsDialog = useSettingsDialog()
  const accountId = useAuth((s) => s.account?.id)
  const view = useSessions((s) => s.views[id])
  const project = useProjects((s) => s.projects.find((project) => project.id === view?.projectId))
  const known = useSessions((s) => s.sessions.some((x) => x.id === id))
  const ready = useSessions((s) => s.ready)
  const skills = useSessionSkillCommands(id, ready && Boolean(view))
  const open = useSessions((s) => s.open)
  const send = useSessions((s) => s.send)
  const cancel = useSessions((s) => s.cancel)
  const setMode = useSessions((s) => s.setMode)
  const setModel = useSessions((s) => s.setModel)
  const setThinking = useSessions((s) => s.setThinking)
  const modelList = useSettings((s) => s.config?.models.all ?? EMPTY_MODELS)
  const loadConfig = useSettings((s) => s.load)
  const hasConfig = useSettings((s) => s.config !== null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    if (ready && !hasConfig) void loadConfig()
  }, [ready, hasConfig, loadConfig])

  useEffect(() => {
    if (!ready || !id) return
    setLoadError(null)
    open(id).catch((err: Error) => setLoadError(err.message))
  }, [ready, id, open])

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

  const running = view.status === 'running'
  const activity =
    view.status === 'error'
      ? 'error'
      : view.ask
        ? 'awaitingApproval'
        : view.question
          ? 'awaitingInput'
          : running
            ? 'running'
            : view.status === 'interrupted'
              ? 'interrupted'
              : undefined

  return (
    <div className="chat-page flex h-full flex-col">
      <SessionHeader session={view} projectName={project?.name ?? (view.projectId ? t('projects.title') : undefined)} />

      <DisconnectedBanner />
      <Transcript view={view} />

      <div className="chat-column shrink-0 pb-4 pt-2">
        <ConversationComposer
          draftKey={accountId + ':' + view.id}
          running={running}
          activity={activity}
          activitySlot={view.plan.length > 0 ? <TaskProgress plan={view.plan} running={running} activity={activity} /> : undefined}
          disabled={!ready}
          configuring={view.configuring}
          mode={view.mode}
          onModeChange={(mode) => setMode(view.id, mode)}
          context={view.context ?? { size: modelList.find((model) => model.id === view.model)?.context_window_tokens }}
          workspace={view.cwd}
          onSubmit={(text, files) => send(view.id, text, files)}
          onCancel={() => cancel(view.id)}
          skillCommands={skills.commands}
          skillsLoading={skills.loading}
          skillsError={skills.error}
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
  )
}

function DisconnectedBanner() {
  const { t } = useTranslation()
  const ready = useSessions((s) => s.ready)
  const error = useSessions((s) => s.connectError)
  const init = useSessions((s) => s.init)
  if (ready) return null
  return (
    <Alert variant="destructive" className="mx-6 mt-3 rounded-md">
      <Spinner />
      <AlertDescription className="flex items-center gap-2">
        {error ? `${t('session.connectError')}: ${error}` : t('session.reconnecting')}
        <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => void init()}>
          {t('session.retry')}
        </Button>
      </AlertDescription>
    </Alert>
  )
}

function Transcript({ view }: { view: SessionView }) {
  const { t } = useTranslation()
  const answer = useSessions((s) => s.answer)
  const loadOlder = useSessions((s) => s.loadOlder)
  const loadNewer = useSessions((s) => s.loadNewer)
  const showLatest = useSessions((s) => s.showLatest)
  const answerQuestion = useSessions((s) => s.answerQuestion)
  const dismissQuestion = useSessions((s) => s.dismissQuestion)
  const last = view.messages.length - 1
  const waiting = !view.historyCursor && view.status === 'running' && !view.ask && !view.question

  return (
    <StickToBottom className="min-h-0 flex-1" resize="smooth" initial="instant">
      <StickToBottom.Content className="chat-column flex flex-col gap-4 py-6">
        <div className="flex items-center justify-center gap-2">
          {view.hasMore && (
            <Button variant="outline" size="sm" disabled={view.loadingHistory} onClick={() => void loadOlder(view.id)}>
              {t('session.older')}
            </Button>
          )}
          {view.newerCursors.length > 0 && (
            <Button variant="outline" size="sm" disabled={view.loadingHistory} onClick={() => void loadNewer(view.id)}>
              {t('session.newer')}
            </Button>
          )}
          {(view.historyCursor || view.newMessages || view.historyError) && (
            <Button variant="ghost" size="sm" disabled={view.loadingHistory} onClick={() => void showLatest(view.id)}>
              {t(view.newMessages ? 'session.newMessages' : 'session.latest')}
            </Button>
          )}
          {view.loadingHistory && <Spinner />}
        </div>
        {view.historyError && (
          <p role="alert" className="text-sm text-destructive">
            {view.historyError}
          </p>
        )}

        {view.messages.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyDescription>{t('session.empty')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {view.messages.map((m, i) => {
          const isLast = i === last
          const streaming = !view.historyCursor && isLast && view.status === 'running'
          const day = messageDay(m.at)
          return (
            <Fragment key={m.id}>
              {day && day !== messageDay(view.messages[i - 1]?.at) && <MessageDateSeparator at={m.at} />}
              {m.role === 'user' ? (
                <div className="chat-message ml-12 flex min-w-0 max-w-[calc(100%_-_3rem)] flex-col items-end gap-0.5 self-end">
                  <div className="flex min-w-0 max-w-full flex-col gap-2 rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-[length:var(--chat-text-body)] whitespace-pre-wrap wrap-break-word text-primary-foreground">
                    {m.parts.map((part, index) =>
                      part.type === 'text' ? (
                        <span key={index}>{part.text}</span>
                      ) : part.type === 'file' ? (
                        <span key={index} title={part.name} className="flex min-w-0 items-center gap-2 rounded-md border border-current/15 px-2 py-1.5 text-xs">
                          <HugeiconsIcon icon={File01Icon} size={14} className="shrink-0" />
                          <span className="truncate">{part.name}</span>
                        </span>
                      ) : null,
                    )}
                  </div>
                  <MessageFooter message={m} />
                </div>
              ) : (
                <div className="chat-message mr-12 flex min-w-0 flex-col gap-0.5">
                  <div className="flex min-w-0 flex-col gap-2">
                    <AssistantMessage parts={m.parts} toolCalls={view.toolCalls} streaming={streaming} running={!view.historyCursor && view.status === 'running'} cwd={view.cwd} />
                    {!streaming && m.files?.length ? <ReplyFiles files={m.files} cwd={view.cwd} /> : null}
                    {isLast && waiting && m.parts.length === 0 && (
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Spinner />
                        {t('session.thinking')}
                      </div>
                    )}
                  </div>
                  {!streaming && (m.parts.length > 0 || m.files?.length) ? <MessageFooter message={m} /> : null}
                </div>
              )}
            </Fragment>
          )
        })}
        {view.ask && <PermissionCard ask={view.ask} cwd={view.cwd} onAnswer={(optionId) => answer(view.id, optionId)} />}
        {view.question && <QuestionCard ask={view.question} onSubmit={(answers) => answerQuestion(view.id, answers)} onSkip={() => dismissQuestion(view.id)} />}
        {view.error && (
          <Alert variant="destructive" className="mr-12">
            <HugeiconsIcon icon={Alert02Icon} size={16} />
            <AlertDescription className="break-all">{view.error}</AlertDescription>
          </Alert>
        )}
      </StickToBottom.Content>
    </StickToBottom>
  )
}

function PermissionCard({ ask, cwd, onAnswer }: { ask: PermissionAsk; cwd: string; onAnswer: (optionId: string) => void }) {
  const { t } = useTranslation()
  const tc = ask.toolCall
  const call: ViewToolCall = { id: tc.toolCallId, name: tc.name ?? '', title: tc.title ?? '', kind: tc.kind ?? 'other', status: 'pending', input: tc.rawInput }
  const { action, summary, fullSummary } = describeTool(call, cwd)
  const optionLabels: Record<string, string> = { allow_once: 'session.allow', allow_always: 'session.allowAlways', reject_once: 'session.reject' }
  return (
    <div className="mr-12 flex flex-col gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3">
      <div className="text-sm font-medium">{t('session.permissionTitle')}</div>
      <div className="flex items-center gap-2 text-xs">
        <span className="shrink-0 font-medium">{t('tools.actions.' + action)}</span>
        {summary && <span className="truncate text-muted-foreground" title={fullSummary}>{summary}</span>}
      </div>
      <ToolDetails call={call} cwd={cwd} approval />
      <div className="flex flex-wrap gap-2">
        {ask.options.map((o) => (
          <Button
            key={o.optionId}
            size="sm"
            variant={o.kind.startsWith('reject') ? 'outline' : o.kind === 'allow_always' ? 'secondary' : 'default'}
            onClick={() => onAnswer(o.optionId)}
          >
            {optionLabels[o.kind] ? t(optionLabels[o.kind]) : o.name}
          </Button>
        ))}
      </div>
    </div>
  )
}

const OTHER = '__other__'

/** 引擎的提问：单选用 RadioGroup，多选用 Checkbox，都带一个"其他"自由输入 */
function QuestionCard({ ask, onSubmit, onSkip }: { ask: QuestionAsk; onSubmit: (answers: Answer[]) => void; onSkip: () => void }) {
  const { t } = useTranslation()
  const [picked, setPicked] = useState<Record<number, string[]>>({})
  const [custom, setCustom] = useState<Record<number, string>>({})

  const selectedOf = (i: number) => picked[i] ?? []
  const toggle = (i: number, q: Question, label: string) =>
    setPicked((p) => {
      const cur = p[i] ?? []
      if (!q.multiSelect) return { ...p, [i]: [label] }
      return { ...p, [i]: cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label] }
    })

  const complete = ask.questions.every((_, i) => {
    const sel = selectedOf(i)
    if (sel.includes(OTHER)) return (custom[i] ?? '').trim() !== ''
    return sel.length > 0
  })

  const submit = () => {
    onSubmit(
      ask.questions.map((q, i) => {
        const sel = selectedOf(i)
        const isCustom = sel.includes(OTHER)
        const selected = isCustom ? [...sel.filter((x) => x !== OTHER), (custom[i] ?? '').trim()] : sel
        return { header: q.header, question: q.question, selected, ...(isCustom ? { custom: true } : {}) }
      }),
    )
  }

  return (
    <div className="mr-12 flex flex-col gap-4 rounded-lg border border-primary/40 bg-primary/5 p-3">
      <div className="text-sm font-medium">{t('question.title')}</div>
      {ask.questions.map((q, i) => {
        const sel = selectedOf(i)
        const options = [
          ...q.options.map((o) => ({ value: o.label, label: o.label, description: o.description })),
          { value: OTHER, label: t('question.other'), description: undefined },
        ]
        return (
          <div key={i} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              {q.header && <Badge variant="secondary">{q.header}</Badge>}
              <span className="text-sm">{q.question}</span>
            </div>
            {q.multiSelect ? (
              <div className="grid gap-2">
                {options.map((o) => (
                  <Label key={o.value} className="flex cursor-pointer items-start gap-2 font-normal">
                    <Checkbox checked={sel.includes(o.value)} onCheckedChange={() => toggle(i, q, o.value)} className="mt-0.5" />
                    <OptionText label={o.label} description={o.description} />
                  </Label>
                ))}
              </div>
            ) : (
              <RadioGroup value={sel[0] ?? null} onValueChange={(v) => toggle(i, q, String(v))}>
                {options.map((o) => (
                  <Label key={o.value} className="flex cursor-pointer items-start gap-2 font-normal">
                    <RadioGroupItem value={o.value} className="mt-0.5" />
                    <OptionText label={o.label} description={o.description} />
                  </Label>
                ))}
              </RadioGroup>
            )}
            {sel.includes(OTHER) && (
              <Input
                autoFocus
                placeholder={t('question.otherPlaceholder')}
                value={custom[i] ?? ''}
                onChange={(e) => setCustom((c) => ({ ...c, [i]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && complete) submit()
                }}
              />
            )}
          </div>
        )
      })}
      <div className="flex gap-2">
        <Button size="sm" disabled={!complete} onClick={submit}>
          {t('question.submit')}
        </Button>
        <Button size="sm" variant="outline" onClick={onSkip}>
          {t('question.skip')}
        </Button>
      </div>
    </div>
  )
}

function OptionText({ label, description }: { label: string; description?: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="text-sm">{label}</span>
      {description && <span className="text-xs text-muted-foreground">{description}</span>}
    </span>
  )
}
