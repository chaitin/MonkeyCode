import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowRight01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { MessagePart } from '@monkeyai/protocol'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Markdown } from '@/shared/markdown/Markdown'
import type { ViewToolCall } from './store'
import { groupAssistantParts, summarizeInput, type ProcessBlock } from './message-blocks'
import './execution-trace.css'

export function AssistantMessage({
  parts,
  toolCalls,
  streaming,
  running,
}: {
  parts: MessagePart[]
  toolCalls: Record<string, ViewToolCall>
  streaming: boolean
  running: boolean
}) {
  const blocks = useMemo(() => groupAssistantParts(parts, toolCalls), [parts, toolCalls])
  return (
    <>
      {blocks.map((block, index) =>
        block.type === 'text' ? (
          <Markdown key={block.index} text={block.text} streaming={streaming && block.index === parts.length - 1} />
        ) : (
          <ExecutionTrace
            key={block.index}
            block={block}
            toolCalls={toolCalls}
            running={running}
            current={streaming && index === blocks.length - 1}
            lastPartIndex={parts.length - 1}
          />
        ),
      )}
    </>
  )
}

function ExecutionTrace({
  block,
  toolCalls,
  running,
  current,
  lastPartIndex,
}: {
  block: ProcessBlock
  toolCalls: Record<string, ViewToolCall>
  running: boolean
  current: boolean
  lastPartIndex: number
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const calls = block.steps.flatMap(({ part }) => (part.type === 'tool_call' && toolCalls[part.toolCallId] ? [toolCalls[part.toolCallId]] : []))
  const active = running && (current || calls.some((call) => call.status === 'in_progress' || call.status === 'pending'))
  const failed = calls.filter((call) => call.status === 'failed').length

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-trace">
      <CollapsibleTrigger className="execution-summary" title={t(open ? 'session.executionCollapse' : 'session.executionExpand')}>
        <HugeiconsIcon icon={ArrowRight01Icon} size={12} strokeWidth={1.7} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
        <span className="execution-summary-label">{t('session.executionProcess')}</span>
        {calls.length > 0 && <span className="execution-summary-count">{t('session.executionCalls', { count: calls.length })}</span>}
        {active && (
          <span className="execution-running" role="status" aria-label={t('status.running')}>
            <Spinner />
          </span>
        )}
        {failed > 0 && <span className="execution-failed">{t('session.executionFailures', { count: failed })}</span>}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && (
          <ol className="execution-steps">
            {block.steps.map(({ part, index }) => (
              <li key={index} className="execution-step">
                {part.type === 'thought' ? (
                  <ThoughtStep text={part.text} streaming={current && running && index === lastPartIndex} />
                ) : (
                  <ToolStep call={toolCalls[part.toolCallId]} running={running} />
                )}
              </li>
            ))}
          </ol>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

function ThoughtStep({ text, streaming }: { text: string; streaming: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-thought">
      <span className="execution-marker" aria-hidden="true">
        {streaming ? <Spinner /> : <span className="execution-thought-dot" />}
      </span>
      <CollapsibleTrigger className="execution-tool-trigger execution-thought-trigger">
        <span className="execution-thought-label">{t(streaming ? 'session.thoughtStreaming' : 'session.thought')}</span>
        <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>{open && <Markdown text={text} streaming={streaming} className="execution-thought-text" />}</CollapsibleContent>
    </Collapsible>
  )
}

function ToolStep({ call, running }: { call: ViewToolCall; running: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const active = running && (call.status === 'in_progress' || call.status === 'pending')
  const summary = summarizeInput(call.input) || (call.title !== call.name ? call.title : '')
  const hasDetail = call.input !== undefined || call.output !== undefined
  const status = call.status === 'failed' ? 'failed' : call.status === 'completed' ? 'completed' : active ? 'running' : 'unfinished'

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-tool">
      <span className="execution-marker" data-status={status} title={t('session.executionStatus.' + status)} aria-label={t('session.executionStatus.' + status)}>
        {active ? (
          <Spinner />
        ) : call.status === 'failed' ? (
          <HugeiconsIcon icon={Alert02Icon} size={12} strokeWidth={1.6} />
        ) : call.status === 'completed' ? (
          <HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={1.8} />
        ) : (
          <span className="execution-thought-dot" />
        )}
      </span>
      <CollapsibleTrigger className="execution-tool-trigger" disabled={!hasDetail} title={summary}>
        <code className="execution-tool-name">{call.name || call.kind || t('session.executionTool')}</code>
        {summary && <span className="execution-tool-summary">{summary}</span>}
        {hasDetail && <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />}
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && hasDetail && (
          <div className="execution-tool-details">
            {call.input !== undefined && (
              <div>
                <div className="execution-detail-label">{t('session.input')}</div>
                <pre>{JSON.stringify(call.input, null, 2)}</pre>
              </div>
            )}
            {call.output !== undefined && (
              <div>
                <div className="execution-detail-label">{t('session.output')}</div>
                <pre>{call.output || t('session.executionNoOutput')}</pre>
              </div>
            )}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
