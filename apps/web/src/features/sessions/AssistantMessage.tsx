/**
 * [INPUT]: 助手消息分片、工具调用投影、来源会话和文件打开回调。
 * [OUTPUT]: 带已验证文件引用的正文与执行过程；成功生成的视频直接在记录内播放，普通任务的图片在同一条回复里从生成面变成成图，实时阶段交给回复末尾活动行。
 * [POS]: 会话消息展示，保留执行过程的自动展开与手动折叠状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { memo, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowRight01Icon, Tick02Icon } from '@hugeicons/core-free-icons'
import type { MessagePart, SessionFileChange } from '@monkeyai/protocol'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import { useMessageFiles } from './useMessageFiles'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Markdown, type MarkdownImages } from '@/shared/markdown/Markdown'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import { continuedAgentId, describeTool, toolIdentity, toolInputPreview } from '@/entities/tool-call/presentation'
import { useServerLabels } from '@/entities/tool-call/server-labels'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import { ToolName } from '@/entities/tool-call/ToolName'
import type { ViewToolCall } from './store'
import { groupAssistantParts, type ProcessBlock } from './message-blocks'
import { CompactionNotice } from './CompactionNotice'
import { ErrorNotice } from './ErrorNotice'
import { SubagentStep } from './SubagentStep'
import { thoughtTail } from './thought-preview'
import { GeneratedVideo, GeneratingVideo } from './GeneratedVideo'
import { isPendingVideoGeneration, isVideoGeneration } from './generated-video'
import { GeneratedImage } from './GeneratedImage'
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
  const blocks = useMemo(() => groupAssistantParts(parts, toolCalls), [parts, toolCalls])
  const videos = useMemo(() => [...new Set(parts.flatMap(part => part.type === 'tool_call' ? [part.toolCallId] : []))]
    .map(id => toolCalls[id]).filter(isVideoGeneration), [parts, toolCalls])
  const mediaCalls = useMemo(() => [...new Set(parts.flatMap(part => part.type === 'tool_call' ? [part.toolCallId] : []))].map(id => toolCalls[id]), [parts, toolCalls])
  const pendingVideos = useMemo(() => mediaCalls.filter(call => isPendingVideoGeneration(call, running)), [mediaCalls, running])
  const generatedImages = useMemo(() => mediaCalls.filter(call => inlineGeneratedImages ? isImageGeneration(call) : isPendingImageGeneration(call, running)), [inlineGeneratedImages, mediaCalls, running])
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
      {blocks.map((block, index) =>
        block.type === 'text' ? (
          <Markdown key={block.index} variant="chat" text={block.text} streaming={streaming && block.index === parts.length - 1} images={images} files={fileReferences} />
        ) : block.type === 'compaction' ? (
          <CompactionNotice key={block.index} part={block.part} />
        ) : block.type === 'error' ? (
          <ErrorNotice key={block.index} part={block.part} />
        ) : (
          <ExecutionTrace
            key={block.index}
            block={block}
            toolCalls={toolCalls}
            running={running}
            current={streaming && index === blocks.length - 1}
            lastPartIndex={parts.length - 1}
            cwd={cwd}
            sessionId={sessionId}
          />
        ),
      )}
      {sessionId && pendingVideos.map(call => <GeneratingVideo key={call.id} call={call} />)}
      {sessionId && videos.map(call => <GeneratedVideo key={call.id} sessionId={sessionId} call={call} />)}
      {sessionId && generatedImages.map(call => <GeneratedImage key={call.id} sessionId={sessionId} call={call} />)}
    </>
  )
})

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
  // 整段只有思考时不套第二层折叠：外层直接当这段思考的标题，正文内联。
  // 判断放在组件内部而不是分发处，这样块从纯思考长出工具时只是换渲染分支，不会重挂载丢掉展开状态。
  const pureThought = block.steps.every(({ part }) => part.type === 'thought')
  // 带工具的执行段生成中自动展开，能看到在读什么、跑什么；后续正文出现或执行结束时收起，当前段追加步骤时保留手动展开状态。
  // 纯思考段不自动展开：原始思考流是半句半句的草稿，盯着看没有信息量，还把正文往下顶；点开的保留。
  const autoOpen = executing && !pureThought
  const [open, setOpen] = useState(autoOpen)
  useEffect(() => setOpen(autoOpen), [autoOpen])
  const calls = block.steps.flatMap(({ part }) => (part.type === 'tool_call' && toolCalls[part.toolCallId] ? [toolCalls[part.toolCallId]] : []))
  const thoughts = pureThought ? block.steps.map(({ part }) => (part.type === 'thought' ? part.text : '')).join('') : null
  // 正在思考且收起时露出最新的一截：有些模型一想几分钟，只写"正在思考"像是卡住了
  const thoughtPreview = thoughts !== null && executing && !open ? thoughtTail(thoughts) : ''

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-trace">
      <CollapsibleTrigger className="execution-summary" title={t(thoughts !== null ? (open ? 'session.thoughtCollapse' : 'session.thoughtExpand') : open ? 'session.executionCollapse' : 'session.executionExpand')}>
        <span className="execution-summary-label">{t(thoughts !== null ? 'session.thought' : 'session.executionProcess')}</span>
        {/* 副标题位放引擎生成的批次小结，没有才退回调用次数。
            纯思考只在进行中、收起时放最新的一截，表明还在想；想完就不放了：截出来的半句话事后没有信息量，点开就能看全文。 */}
        {thoughtPreview && <span className="execution-thought-preview" aria-hidden="true">{thoughtPreview}</span>}
        {thoughts === null &&
          (block.summary ? (
            <span className="execution-summary-detail" title={block.summary}>{block.summary}</span>
          ) : (
            calls.length > 0 && <span className="execution-summary-count">{t('session.executionCalls', { count: calls.length })}</span>
          ))}
        <span className="execution-toggle-hint" aria-hidden="true">{t(open ? 'session.executionCollapseAction' : 'session.executionExpandAction')}</span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        {open && thoughts !== null && <Markdown variant="chat" text={thoughts} streaming={executing} className="execution-thought-text" />}
        {open && thoughts === null && (
          <ol className="execution-steps">
            {block.steps.map(({ part, index }) => (
              <li key={index} className="execution-step">
                {part.type === 'thought' ? (
                  <ThoughtStep text={part.text} streaming={current && running && index === lastPartIndex} />
                ) : toolCalls[part.toolCallId]?.name === 'Agent' || continuedAgentId(toolCalls[part.toolCallId]) ? (
                  <SubagentStep call={toolCalls[part.toolCallId]} running={running} cwd={cwd} sessionId={sessionId} />
                ) : (
                  <ToolStep call={toolCalls[part.toolCallId]} running={running} cwd={cwd} sessionId={sessionId} />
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
  // 正在想的那一步露出最新的一截，内容到了就往前走；展开后下面就是全文，不再重复
  const preview = streaming && !open ? thoughtTail(text) : ''
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-thought" data-active={streaming || undefined}>
      <span className="execution-marker" aria-hidden="true">
        {streaming ? <span className="running-node" /> : <span className="execution-thought-dot" />}
      </span>
      <CollapsibleTrigger className="execution-tool-trigger execution-thought-trigger">
        <span className="execution-thought-label">{t('session.thought')}</span>
        {preview && <span className="execution-thought-preview" aria-hidden="true">{preview}</span>}
        <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>{open && <Markdown variant="chat" text={text} streaming={streaming} className="execution-thought-text" />}</CollapsibleContent>
    </Collapsible>
  )
}

function ToolStep({ call, running, cwd, sessionId }: { call: ViewToolCall; running: boolean; cwd: string; sessionId?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const active = running && (call.status === 'in_progress' || call.status === 'pending')
  const labels = useServerLabels()
  const { action, summary, fullSummary, code, isPath } = describeTool(call, cwd, labels)
  const identity = action === 'other' && call.name ? toolIdentity(call.name, labels) : null
  const parameter = identity ? toolInputPreview(call.input) : undefined
  const hasDetail = call.input !== undefined || call.output !== undefined
  const status = call.status === 'failed' ? 'failed' : call.status === 'completed' ? 'completed' : active ? 'running' : 'unfinished'

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-tool" data-active={active || undefined}>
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
      <CollapsibleContent>{open && hasDetail && <ToolDetails call={call} cwd={cwd} running={running} sessionId={sessionId} />}</CollapsibleContent>
    </Collapsible>
  )
}
