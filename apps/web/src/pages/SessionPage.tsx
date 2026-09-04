import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { StickToBottom } from 'use-stick-to-bottom'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  Delete02Icon,
  Loading03Icon,
  SentIcon,
  StopIcon,
} from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Button } from '@monkeyai/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@monkeyai/ui/components/dropdown-menu'
import { cn } from '@monkeyai/ui/lib/utils'
import { useSessions, type PermissionAsk, type SessionView, type ViewToolCall } from '@/features/sessions/store'
import { PageHeader } from '@/shared/layout/PageHeader'
import { Markdown } from '@/shared/markdown/Markdown'

const MODES = ['auto', 'default', 'plan', 'bypassPermissions'] as const

// 会话页：消息流是 store 里的投影；发送/停止/权限回答都经 store 走 ACP。
export function SessionPage() {
  const { t } = useTranslation()
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const view = useSessions((s) => s.views[id])
  const known = useSessions((s) => s.sessions.some((x) => x.id === id))
  const ready = useSessions((s) => s.ready)
  const open = useSessions((s) => s.open)
  const send = useSessions((s) => s.send)
  const cancel = useSessions((s) => s.cancel)
  const setMode = useSessions((s) => s.setMode)
  const remove = useSessions((s) => s.remove)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    if (!ready || !id) return
    setLoadError(null)
    open(id).catch((err: Error) => setLoadError(err.message))
  }, [ready, id, open])

  if (!view) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader title={t('nav.newSession')} />
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          {loadError || (ready && !known) ? t('session.notFound') : t('session.loading')}
        </div>
      </div>
    )
  }

  const running = view.status === 'running'

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title={view.title || view.cwd.split('/').pop()}
        right={
          <>
            {view.model && <Badge variant="outline">{view.model}</Badge>}
            {view.context && view.context.size > 0 && (
              <Badge variant="outline" title={t('session.context')}>
                {Math.round((view.context.used / view.context.size) * 100)}%
              </Badge>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
                {t(`mode.${view.mode}`, { defaultValue: view.mode })}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {MODES.map((m) => (
                  <DropdownMenuItem key={m} disabled={m === view.mode} onClick={() => void setMode(view.id, m)}>
                    {t(`mode.${m}`)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('session.delete')}
              disabled={running}
              onClick={() => void remove(view.id).then(() => navigate('/', { replace: true }))}
            >
              <HugeiconsIcon icon={Delete02Icon} size={16} />
            </Button>
          </>
        }
      >
        <Badge variant={running ? 'default' : 'secondary'}>{t(`status.${view.status}`)}</Badge>
      </PageHeader>

      <Transcript view={view} />

      <Composer running={running} onSend={(text) => void send(view.id, text)} onCancel={() => void cancel(view.id)} />
    </div>
  )
}

function Transcript({ view }: { view: SessionView }) {
  const { t } = useTranslation()
  const answer = useSessions((s) => s.answer)
  const last = view.messages.length - 1

  // use-stick-to-bottom：内容增长时贴底，用户往上翻就不再跟随
  return (
    <StickToBottom className="min-h-0 flex-1" resize="smooth" initial="instant">
      <StickToBottom.Content className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
        {view.messages.length === 0 && <p className="text-center text-sm text-muted-foreground">{t('session.empty')}</p>}
        {view.messages.map((m, i) =>
          m.role === 'user' ? (
            <div
              key={m.id}
              className="ml-12 self-end rounded-2xl rounded-br-sm bg-primary px-4 py-2.5 text-sm whitespace-pre-wrap text-primary-foreground"
            >
              {m.text}
            </div>
          ) : (
            <div key={m.id} className="mr-12 flex flex-col gap-2">
              {m.toolCalls.map((tid) => view.toolCalls[tid] && <ToolCallCard key={tid} call={view.toolCalls[tid]} />)}
              {m.text ? (
                <Markdown text={m.text} streaming={i === last && view.status === 'running'} />
              ) : (
                i === last &&
                view.status === 'running' &&
                !view.ask && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <HugeiconsIcon icon={Loading03Icon} size={14} className="animate-spin" />
                    {t('session.thinking')}
                  </div>
                )
              )}
            </div>
          ),
        )}
        {view.ask && <PermissionCard ask={view.ask} onAnswer={(optionId) => answer(view.id, optionId)} />}
        {view.error && (
          <div className="mr-12 flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
            <HugeiconsIcon icon={Alert02Icon} size={14} />
            <span className="break-all">{view.error}</span>
          </div>
        )}
      </StickToBottom.Content>
    </StickToBottom>
  )
}

function ToolCallCard({ call }: { call: ViewToolCall }) {
  const { t } = useTranslation()
  const done = call.status === 'completed'
  const failed = call.status === 'failed'
  const summary = summarizeInput(call.input)
  return (
    <details className="group rounded-md border bg-card text-xs">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 select-none [&::-webkit-details-marker]:hidden">
        <HugeiconsIcon
          icon={failed ? Alert02Icon : done ? CheckmarkCircle02Icon : Loading03Icon}
          size={14}
          className={cn(
            failed ? 'text-destructive' : done ? 'text-emerald-500' : 'animate-spin text-muted-foreground',
            'shrink-0',
          )}
        />
        <code className="font-medium">{call.name ?? call.kind}</code>
        <span className="truncate text-muted-foreground">{summary || call.title}</span>
      </summary>
      {(call.input !== undefined || call.output) && (
        <div className="flex flex-col gap-2 border-t px-3 py-2">
          {call.input !== undefined && (
            <div>
              <div className="mb-1 text-[10px] tracking-wide text-muted-foreground uppercase">{t('session.input')}</div>
              <pre className="max-h-48 overflow-auto rounded bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap">
                {JSON.stringify(call.input, null, 2)}
              </pre>
            </div>
          )}
          {call.output && (
            <div>
              <div className="mb-1 text-[10px] tracking-wide text-muted-foreground uppercase">{t('session.output')}</div>
              <pre className="max-h-48 overflow-auto rounded bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap">{call.output}</pre>
            </div>
          )}
        </div>
      )}
    </details>
  )
}

/** 工具参数的一行摘要：常见的路径 / 命令字段优先 */
function summarizeInput(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const o = input as Record<string, unknown>
  for (const k of ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description']) {
    if (typeof o[k] === 'string') return o[k] as string
  }
  return ''
}

function PermissionCard({ ask, onAnswer }: { ask: PermissionAsk; onAnswer: (optionId: string) => void }) {
  const { t } = useTranslation()
  const tc = ask.toolCall
  const summary = summarizeInput(tc.rawInput)
  const title = tc.title ?? tc.toolCallId
  const label = summary ? title.replace(summary, '').trim() || title : title
  return (
    <div className="mr-12 flex flex-col gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3">
      <div className="text-sm font-medium">{t('session.permissionTitle')}</div>
      <div className="flex items-center gap-2 text-xs">
        <code className="font-medium">{label}</code>
        {summary && <span className="truncate text-muted-foreground">{summary}</span>}
      </div>
      {tc.rawInput !== undefined && !summary && (
        <pre className="max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap">
          {JSON.stringify(tc.rawInput, null, 2)}
        </pre>
      )}
      <div className="flex flex-wrap gap-2">
        {ask.options.map((o) => (
          <Button
            key={o.optionId}
            size="sm"
            variant={o.kind.startsWith('reject') ? 'outline' : o.kind === 'allow_always' ? 'secondary' : 'default'}
            onClick={() => onAnswer(o.optionId)}
          >
            {o.name}
          </Button>
        ))}
      </div>
    </div>
  )
}

function Composer({ running, onSend, onCancel }: { running: boolean; onSend: (text: string) => void; onCancel: () => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)

  const submit = () => {
    const v = text.trim()
    if (!v || running) return
    onSend(v)
    setText('')
    ref.current?.focus()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      submit()
    }
  }

  return (
    <div className="shrink-0 border-t p-3">
      <div className="mx-auto flex max-w-3xl flex-col gap-2 rounded-lg border bg-card p-2">
        <textarea
          ref={ref}
          className="min-h-16 w-full resize-none bg-transparent px-2 py-1 text-sm outline-none placeholder:text-muted-foreground"
          placeholder={t('session.composer')}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="flex items-center gap-1">
          {running ? (
            <Button size="sm" variant="outline" className="ml-auto" onClick={onCancel}>
              <HugeiconsIcon icon={StopIcon} size={14} />
              {t('session.cancel')}
            </Button>
          ) : (
            <Button size="sm" className="ml-auto" disabled={!text.trim()} onClick={submit}>
              {t('session.send')}
              <HugeiconsIcon icon={SentIcon} size={14} />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
