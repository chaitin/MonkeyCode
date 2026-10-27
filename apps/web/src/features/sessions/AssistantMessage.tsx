/**
 * [INPUT]: 助手消息分片、工具调用投影、来源会话和文件打开回调。
 * [OUTPUT]: 带已验证文件引用的正文与实时活动流；思考单行刷新、工具日志默认收起，标题显示真实用途，点击后在限高视口查看，代码模式默认只展示实际工具动作，程序代码与输出收进详情，调用失败仅在展开记录后查看，不在正文旁重复提示，结束后可展开完整思考。生成图片跟在对应生成步骤后并横排，一排放不下时滚轮翻看，不集中接到回复末尾。
 * [POS]: 会话消息展示；活动中思考单行预览、工具日志由用户按需展开，历史记录可手动展开，整轮阶段与耗时仍由回复末尾活动行提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowRight01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { MessagePart, SessionFileChange } from '@monkeyai/protocol'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import { useMessageFiles } from './useMessageFiles'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Markdown, type MarkdownImages } from '@/shared/markdown/Markdown'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import { continuedAgentId, describeTool, toolIdentity, toolInputPreview, toolProgress } from '@/entities/tool-call/presentation'
import { useServerLabels } from '@/entities/tool-call/server-labels'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import { ToolName } from '@/entities/tool-call/ToolName'
import type { ViewToolCall } from './store'
import { groupAssistantParts, groupExecutionSteps, type ProcessBlock, type ProcessStep } from './message-blocks'
import { CompactionNotice } from './CompactionNotice'
import { ErrorNotice } from './ErrorNotice'
import { SubagentStep } from './SubagentStep'
import { ActivityViewport } from './ActivityViewport'
import { thoughtTail } from './thought-preview'
import { useGenerationCopy } from './generation-copy'
import { GeneratedVideo, GeneratingVideo } from './GeneratedVideo'
import { isPendingVideoGeneration, isVideoGeneration } from './generated-video'
import { GeneratedImage } from './GeneratedImage'
import { GeneratedImageRow } from './GeneratedImageRow'
import { isImageGeneration, isPendingImageGeneration } from './generated-image'
import './execution-trace.css'

// memo：只接收自己这条消息的 parts 和用到的工具卡片；流式期间其它消息的 props 不变，不重渲染。
export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  parts,
  toolCalls,
  streaming,
  running,
  cwd = '',
  files,
  onOpenWorkspaceFile,
  inlineGeneratedImages = true,
}: {
  sessionId?: string
  parts: MessagePart[]
  toolCalls: Record<string, ViewToolCall>
  streaming: boolean
  running: boolean
  cwd?: string
  files?: readonly SessionFileChange[]
  onOpenWorkspaceFile?: OpenWorkspaceFile
  /** 设计任务的图落在画布上，不再在对话里重复贴一张。 */
  inlineGeneratedImages?: boolean
}) {
  const fileReferences = useMessageFiles(sessionId, cwd, files, running, onOpenWorkspaceFile)
  const copy = useGenerationCopy()
  const blocks = useMemo(() => groupAssistantParts(parts, toolCalls), [parts, toolCalls])
  const videos = useMemo(() => [...new Set(parts.flatMap(part => part.type === 'tool_call' ? [part.toolCallId] : []))]
    .map(id => toolCalls[id]).filter(isVideoGeneration), [parts, toolCalls])
  const mediaCalls = useMemo(() => [...new Set(parts.flatMap(part => part.type === 'tool_call' ? [part.toolCallId] : []))].map(id => toolCalls[id]), [parts, toolCalls])
  const pendingVideos = useMemo(() => mediaCalls.filter(call => isPendingVideoGeneration(call, running)), [mediaCalls, running])
  // 回复里引用的工作区图片经本会话读取，相对路径按会话工作目录解析，工作区之外的读不到；远程图片点击后由宿主抓取
  const images = useMemo<MarkdownImages | undefined>(
    () =>
      sessionId
        ? {
            render: (path, alt) => <AttachmentImage variant="inline" source={{ kind: 'workspace', sessionId, path }} name={alt} />,
            renderRemote: (url, alt) => <AttachmentImage variant="inline" deferred source={{ kind: 'remote', url }} name={alt} />,
          }
        : undefined,
    [sessionId],
  )
  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === 'text') return <Markdown key={block.index} variant="chat" text={block.text} streaming={streaming && block.index === parts.length - 1} images={images} files={fileReferences} />
        if (block.type === 'compaction') return <CompactionNotice key={block.index} part={block.part} />
        if (block.type === 'error') return <ErrorNotice key={block.index} part={block.part} />
        const pictures = sessionId ? imageCallsIn(block, toolCalls, inlineGeneratedImages, running) : []
        return [
          <ExecutionTrace
            key={block.index}
            block={block}
            toolCalls={toolCalls}
            running={running}
            current={streaming && index === blocks.length - 1}
            lastPartIndex={parts.length - 1}
            cwd={cwd}
            sessionId={sessionId}
          />,
          pictures.length ? <GeneratedImageRow key={`${block.index}-images`} label={copy('row', 'imageGeneration.row')}>{pictures.map(call => <GeneratedImage key={call.id} sessionId={sessionId!} call={call} />)}</GeneratedImageRow> : null,
        ]
      })}
      {sessionId && pendingVideos.map(call => <GeneratingVideo key={call.id} call={call} />)}
      {sessionId && videos.map(call => <GeneratedVideo key={call.id} sessionId={sessionId} call={call} />)}
    </>
  )
})

/** 图片跟在包含这次生成的执行段后面，后续正文仍留在原位；同一调用只出现一次。 */
function imageCallsIn(block: ProcessBlock, toolCalls: Record<string, ViewToolCall>, inlineGeneratedImages: boolean, running: boolean) {
  const seen = new Set<string>()
  return block.steps.flatMap(({ part }) => {
    if (part.type !== 'tool_call' || seen.has(part.toolCallId)) return []
    const call = toolCalls[part.toolCallId]
    const visible = inlineGeneratedImages ? isImageGeneration(call) : isPendingImageGeneration(call, running)
    if (!visible) return []
    seen.add(part.toolCallId)
    return [call]
  })
}

function ExecutionTrace({
  block,
  toolCalls,
  running,
  current,
  lastPartIndex,
  cwd,
  sessionId,
}: {
  block: ProcessBlock
  toolCalls: Record<string, ViewToolCall>
  running: boolean
  current: boolean
  lastPartIndex: number
  cwd: string
  sessionId?: string
}) {
  const { t } = useTranslation()
  const executing = running && current
  // 思考长出工具时保留同一个组件；后续工具追加复用视口，避免滚动位置重置。
  const pureThought = block.steps.every(({ part }) => part.type === 'thought')
  const [expanded, setExpanded] = useState(false)
  const open = executing && pureThought ? false : expanded
  useEffect(() => setExpanded(false), [executing])
  const groups = groupExecutionSteps(block.steps, toolCalls)
  const visibleSteps = groups.flatMap(group => group.children.length ? group.children : [group])
  const calls = visibleSteps.flatMap(({ part }) => (part.type === 'tool_call' && toolCalls[part.toolCallId] ? [toolCalls[part.toolCallId]] : []))
  const thoughts = pureThought ? block.steps.map(({ part }) => (part.type === 'thought' ? part.text : '')).join('') : null
  const label = t(pureThought ? 'session.thought' : 'session.executionProcess')
  const progress = toolProgress(calls, block.summary, executing, cwd)
  const purpose = progress.text || [t('tools.actions.' + progress.action), progress.target].filter(Boolean).join(' ')
  const renderStep = ({ part, index }: ProcessStep, parentProgram?: ViewToolCall): ReactNode => {
    const call = part.type === 'tool_call' ? toolCalls[part.toolCallId] : undefined
    return (
      <li key={index} className="execution-step" data-program-id={call?.parentToolCallId}>
        {part.type === 'thought' ? (
          <ThoughtStep text={part.text} live={executing} streaming={executing && index === lastPartIndex} />
        ) : call?.name === 'Agent' || continuedAgentId(call) ? (
          <SubagentStep call={call!} parentProgram={parentProgram} running={running} cwd={cwd} sessionId={sessionId} />
        ) : (
          <ToolStep call={call!} parentProgram={parentProgram} running={running} cwd={cwd} sessionId={sessionId} />
        )}
      </li>
    )
  }
  const heading = <>
    <span className="execution-summary-label" data-purpose={thoughts === null || undefined} title={thoughts === null ? purpose : undefined}><span className={executing ? 'activity-shine' : undefined}>{thoughts === null ? purpose : label}</span></span>
    {executing && thoughts !== null && <span className="execution-thought-preview"><span>{thoughtTail(thoughts)}</span></span>}
    {open && thoughts === null && calls.length > 0 && <span className="execution-summary-count">{t('session.executionCalls', { count: calls.length })}</span>}
  </>

  return (
    <Collapsible open={open} onOpenChange={next => { if (!(executing && pureThought)) setExpanded(next) }} className="execution-trace" data-working={executing || undefined} aria-busy={executing}>
      {executing && pureThought ? <div className="execution-summary" role="status">{heading}</div> : (
        <CollapsibleTrigger className="execution-summary" title={t(pureThought ? (open ? 'session.thoughtCollapse' : 'session.thoughtExpand') : open ? 'session.executionCollapse' : 'session.executionExpand')}>
          {heading}
          <span className="execution-toggle-hint" aria-hidden="true">{t(open ? 'session.executionCollapseAction' : 'session.executionExpandAction')}</span>
        </CollapsibleTrigger>
      )}
      <CollapsibleContent role="region" aria-label={label}>
        {open && <ActivityViewport active={executing} label={label}>
          {thoughts !== null ? <Markdown variant="chat" text={thoughts} streaming={executing} className="execution-thought-text" /> : (
            <ol className="execution-steps">
              {groups.flatMap(group => {
                const parentProgram = group.part.type === 'tool_call' ? toolCalls[group.part.toolCallId] : undefined
                return group.children.length ? group.children.map(child => renderStep(child, parentProgram)) : [renderStep(group)]
              })}
            </ol>
          )}
        </ActivityViewport>}
      </CollapsibleContent>
    </Collapsible>
  )
}

function ThoughtStep({ text, streaming, live }: { text: string; streaming: boolean; live: boolean }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const open = !live && expanded
  const heading = <>
    <span className="execution-thought-label">{t('session.thought')}</span>
    {live && <span className="execution-thought-preview"><span>{thoughtTail(text)}</span></span>}
  </>
  return (
    <Collapsible open={open} onOpenChange={setExpanded} className="execution-thought" data-active={streaming || undefined}>
      <span className="execution-marker" aria-hidden="true">
        {streaming ? <span className="running-node" /> : <span className="execution-thought-dot" />}
      </span>
      {live ? <div className="execution-tool-trigger execution-thought-trigger">{heading}</div> : <CollapsibleTrigger className="execution-tool-trigger execution-thought-trigger">
        {heading}
        <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
      </CollapsibleTrigger>}
      <CollapsibleContent>{open && <Markdown variant="chat" text={text} streaming={streaming} className="execution-thought-text" />}</CollapsibleContent>
    </Collapsible>
  )
}

function ToolStep({ call, parentProgram, running, cwd, sessionId }: { call: ViewToolCall; parentProgram?: ViewToolCall; running: boolean; cwd: string; sessionId?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const active = running && (call.status === 'in_progress' || call.status === 'pending')
  const labels = useServerLabels()
  const { action, summary, fullSummary, code, isPath } = describeTool(call, cwd, labels)
  const inner = Boolean(call.parentToolCallId)
  const identity = action === 'other' && call.name ? toolIdentity(call.name, labels) : null
  const parameter = identity ? toolInputPreview(call.input) : undefined
  const hasDetail = call.input !== undefined || call.output !== undefined || Boolean(parentProgram)
  const status = call.status === 'failed' ? 'failed' : call.status === 'completed' ? 'completed' : active ? 'running' : 'unfinished'

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-tool" data-inner={inner || undefined} data-active={active || undefined}>
      <span className="execution-marker" data-status={status} title={t('session.executionStatus.' + status)} aria-label={t('session.executionStatus.' + status)}>
        {active ? (
          <span className="running-node" />
        ) : call.status === 'failed' ? (
          <HugeiconsIcon icon={Alert02Icon} size={12} strokeWidth={1.6} />
        ) : call.status === 'completed' ? (
          <HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={1.8} />
        ) : (
          <span className="execution-thought-dot" />
        )}
      </span>
      <CollapsibleTrigger className="execution-tool-trigger" disabled={!hasDetail} title={[identity?.source, call.name, identity ? '' : fullSummary].filter(Boolean).join(' · ')}>
        {identity ? <ToolName name={identity.name} title={[identity.source, call.name].filter(Boolean).join(' · ')} className="execution-tool-identity" /> : <span className="execution-tool-name">{t('tools.actions.' + action)}</span>}
        {identity && parameter ? <span className="execution-tool-summary execution-tool-parameter"><code>{parameter.key}:</code> {parameter.value}</span> : !identity && summary && (
          <span className="execution-tool-summary" data-code={code || undefined}>
            {isPath && summary === '.' ? t('tools.currentFolder') : summary}
          </span>
        )}
        {hasDetail && <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />}
      </CollapsibleTrigger>
      <CollapsibleContent>{open && hasDetail && <ToolDetails call={call} parentProgram={parentProgram} cwd={cwd} running={running} sessionId={sessionId} />}</CollapsibleContent>
    </Collapsible>
  )
}
