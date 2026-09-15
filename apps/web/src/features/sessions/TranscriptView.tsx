import { Fragment, memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { StickToBottom } from 'use-stick-to-bottom'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, File01Icon } from '@hugeicons/core-free-icons'
import type { SessionFileChange } from '@monkeyai/protocol'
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
import { describeTool } from '@/entities/tool-call/presentation'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import type { FileOpenMode } from '@/entities/session-file/ChangedFileList'
import { friendlyError } from '@/shared/errors'
import { useSessions, type PermissionAsk, type QuestionAsk, type SessionView, type ViewMessage, type ViewToolCall } from './store'
import { AssistantMessage } from './AssistantMessage'
import { AssistantMessageBoundary } from './AssistantMessageBoundary'
import { MessageDateSeparator, MessageFooter, messageDay } from './MessageMetadata'
import { ReplyFiles } from './ReplyFiles'

// 消息流。每条消息是一个 memo 过的行，只订阅自己的消息对象和用到的工具卡片；
// 流式期间一个 chunk 只让正在生成的那条重渲染，其它行的 props 和订阅结果都不变。

const NO_TOOLS: Record<string, ViewToolCall> = {}

/** 一条消息用到的工具卡片子集；浅比较后，无关工具的更新不会触发这条消息重渲染 */
export function pickToolCalls(toolCalls: Record<string, ViewToolCall>, parts: ViewMessage['parts']): Record<string, ViewToolCall> {
  let picked: Record<string, ViewToolCall> | null = null
  for (const part of parts) {
    if (part.type !== 'tool_call' || !toolCalls[part.toolCallId]) continue
    picked ??= {}
    picked[part.toolCallId] = toolCalls[part.toolCallId]
  }
  return picked ?? NO_TOOLS
}

export function TranscriptView({ view, onOpenFile }: { view: SessionView; onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void }) {
  const { t } = useTranslation()
  const answer = useSessions((s) => s.answer)
  const loadOlder = useSessions((s) => s.loadOlder)
  const loadNewer = useSessions((s) => s.loadNewer)
  const showLatest = useSessions((s) => s.showLatest)
  const answerQuestion = useSessions((s) => s.answerQuestion)
  const dismissQuestion = useSessions((s) => s.dismissQuestion)
  const last = view.messages.length - 1
  const running = !view.historyCursor && view.status === 'running'
  const waiting = running && !view.ask && !view.question

  return (
    <StickToBottom className="min-h-0 flex-1" resize="smooth" initial="instant">
      <StickToBottom.Content scrollClassName="chat-scroll" className="chat-column flex flex-col gap-4 py-6">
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
            {friendlyError(view.historyError, t)}
          </p>
        )}

        {view.messages.length === 0 && !view.loadingHistory && (
          <Empty>
            <EmptyHeader>
              <EmptyDescription>{t('session.empty')}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {view.messages.map((m, i) => (
          <MessageRow
            key={m.id}
            sessionId={view.id}
            index={i}
            messageId={m.id}
            previousAt={view.messages[i - 1]?.at}
            streaming={running && i === last}
            waiting={waiting && i === last}
            running={running}
            cwd={view.cwd}
            onOpenFile={onOpenFile}
          />
        ))}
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

interface MessageRowProps {
  sessionId: string
  index: number
  messageId: string
  previousAt: number | undefined
  streaming: boolean
  waiting: boolean
  running: boolean
  cwd: string
  onOpenFile: (file: SessionFileChange, mode: FileOpenMode) => void
}

const MessageRow = memo(function MessageRow({ sessionId, index, messageId, previousAt, streaming, waiting, running, cwd, onOpenFile }: MessageRowProps) {
  const { t } = useTranslation()
  // 按位置取消息并核对 id：分页替换整页时位置会变，但那时行本身也会被重建
  const message = useSessions((s) => {
    const m = s.views[sessionId]?.messages[index]
    return m && m.id === messageId ? m : undefined
  })
  const toolCalls = useSessions(
    useShallow((s) => {
      const v = s.views[sessionId]
      const m = v?.messages[index]
      return v && m && m.id === messageId ? pickToolCalls(v.toolCalls, m.parts) : NO_TOOLS
    }),
  )
  if (!message) return null
  const day = messageDay(message.at)
  return (
    <Fragment>
      {day && day !== messageDay(previousAt) && <MessageDateSeparator at={message.at} />}
      {message.role === 'user' ? (
        <div className="chat-message ml-12 flex min-w-0 max-w-[calc(100%_-_3rem)] flex-col items-end gap-0.5 self-end">
          <div className="flex min-w-0 max-w-full flex-col gap-2 rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-[length:var(--chat-text-body)] whitespace-pre-wrap wrap-break-word text-primary-foreground">
            {message.parts.map((part, partIndex) =>
              part.type === 'text' ? (
                <span key={partIndex}>{part.text}</span>
              ) : part.type === 'file' ? (
                <span key={partIndex} title={part.name} className="flex min-w-0 items-center gap-2 rounded-md border border-current/15 px-2 py-1.5 text-xs">
                  <HugeiconsIcon icon={File01Icon} size={14} className="shrink-0" />
                  <span className="truncate">{part.name}</span>
                </span>
              ) : null,
            )}
          </div>
          <MessageFooter message={message} />
        </div>
      ) : (
        <div className="chat-message flex min-w-0 flex-col gap-0.5">
          <div className="flex min-w-0 flex-col gap-2">
            <AssistantMessageBoundary messageId={message.id} parts={message.parts} streaming={streaming}>
              <AssistantMessage sessionId={sessionId} parts={message.parts} toolCalls={toolCalls} streaming={streaming} running={running} cwd={cwd} />
              {!streaming && message.files?.length ? <ReplyFiles files={message.files} cwd={cwd} onOpenFile={onOpenFile} /> : null}
            </AssistantMessageBoundary>
            {waiting && message.parts.length === 0 && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Spinner />
                {t('session.thinking')}
              </div>
            )}
          </div>
          {!streaming && (message.parts.length > 0 || message.files?.length) ? <MessageFooter message={message} /> : null}
        </div>
      )}
    </Fragment>
  )
})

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
