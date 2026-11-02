/**
 * [INPUT]: 助手消息分片、工具调用投影、来源会话和文件、浏览器打开回调。
 * [OUTPUT]: 带已验证文件引用的正文与实时活动流；思考单行刷新、工具在限高视口展示，代码模式的内层调用默认随程序收起，点击程序后缩进展示，结束后可展开完整思考。生成图片跟在对应生成步骤后并横排，一排放不下时滚轮翻看，不集中接到回复末尾。
 * [POS]: 会话消息展示；活动中思考单行预览、工具保持展开，历史记录可手动展开，整轮阶段与耗时仍由回复末尾活动行提供。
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
  onOpenBrowser,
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
  onOpenBrowser?: (url: string) => void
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
            onOpenWorkspaceFile={onOpenWorkspaceFile}
            onOpenBrowser={onOpenBrowser}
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
  onOpenWorkspaceFile,
  onOpenBrowser,
}: {
  block: ProcessBlock
  toolCalls: Record<string, ViewToolCall>
  running: boolean
  current: boolean
  lastPartIndex: number
  cwd: string
  sessionId?: string
  onOpenWorkspaceFile?: OpenWorkspaceFile
  onOpenBrowser?: (url: string) => void
}) {
  const { t } = useTranslation()
  const executing = running && current
  // 思考长出工具时保留同一个组件；后续工具追加复用视口，避免滚动位置重置。
  const pureThought = block.steps.every(({ part }) => part.type === 'thought')
  const [expanded, setExpanded] = useState(false)
  const [programs, setPrograms] = useState<Record<string, boolean>>({})
  const open = executing ? !pureThought : expanded
  useEffect(() => setExpanded(false), [executing])
  const calls = block.steps.flatMap(({ part }) => (part.type === 'tool_call' && toolCalls[part.toolCallId] ? [toolCalls[part.toolCallId]] : []))
  const thoughts = pureThought ? block.steps.map(({ part }) => (part.type === 'thought' ? part.text : '')).join('') : null
  const label = t(pureThought ? 'session.thought' : 'session.executionProcess')
  const heading = <>
    <span className="execution-summary-label"><span className={executing ? 'activity-shine' : undefined}>{label}</span></span>
    {executing && thoughts !== null && <span className="execution-thought-preview"><span>{thoughtTail(thoughts)}</span></span>}
    {thoughts === null && (block.summary ? (
      <span className="execution-summary-detail" title={block.summary}>{block.summary}</span>
    ) : calls.length > 0 && <span className="execution-summary-count">{t('session.executionCalls', { count: calls.length })}</span>)}
  </>

  return (
    <Collapsible open={open} onOpenChange={next => { if (!executing) setExpanded(next) }} className="execution-trace" data-working={executing || undefined} aria-busy={executing}>
      {executing ? <div className="execution-summary" role="status">{heading}</div> : (
        <CollapsibleTrigger className="execution-summary" title={t(pureThought ? (open ? 'session.thoughtCollapse' : 'session.thoughtExpand') : open ? 'session.executionCollapse' : 'session.executionExpand')}>
          {heading}
          <span className="execution-toggle-hint" aria-hidden="true">{t(open ? 'session.executionCollapseAction' : 'session.executionExpandAction')}</span>
        </CollapsibleTrigger>
      )}
      <CollapsibleContent role="region" aria-label={label}>
        {open && <ActivityViewport active={executing} label={label}>
          {thoughts !== null ? <Markdown variant="chat" text={thoughts} streaming={executing} className="execution-thought-text" /> : (
            <ol className="execution-steps">
              {block.steps.map(({ part, index }) => {
                const call = part.type === 'tool_call' ? toolCalls[part.toolCallId] : undefined
                const parent = calls.find(parent => parent.id === call?.parentToolCallId && parent.name === 'ExecuteCode')
                if (parent && !programs[parent.id]) return null
                const nested = Boolean(call?.parentToolCallId && toolCalls[call.parentToolCallId])
                const program = call?.name === 'ExecuteCode'
                return (
                <li key={index} className="execution-step" data-nested={nested || undefined}>
                  {part.type === 'thought' ? (
                    <ThoughtStep text={part.text} live={executing} streaming={executing && index === lastPartIndex} />
                  ) : toolCalls[part.toolCallId]?.name === 'Agent' || continuedAgentId(toolCalls[part.toolCallId]) ? (
                    <SubagentStep call={toolCalls[part.toolCallId]} running={running} cwd={cwd} sessionId={sessionId} />
                  ) : (
                    <ToolStep
                      call={toolCalls[part.toolCallId]} running={running} cwd={cwd} sessionId={sessionId}
                      onOpenWorkspaceFile={onOpenWorkspaceFile} onOpenBrowser={onOpenBrowser}
                      programOpen={program ? Boolean(programs[call.id]) : undefined}
                      onProgramOpenChange={program ? next => setPrograms({ ...programs, [call.id]: next }) : undefined}
                      hasChildren={program && calls.some(child => child.parentToolCallId === call.id)}
                    />
                  )}
                </li>
                )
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

function ToolStep({ call, running, cwd, sessionId, onOpenWorkspaceFile, onOpenBrowser, programOpen, onProgramOpenChange, hasChildren = false }: { call: ViewToolCall; running: boolean; cwd: string; sessionId?: string; onOpenWorkspaceFile?: OpenWorkspaceFile; onOpenBrowser?: (url: string) => void; programOpen?: boolean; onProgramOpenChange?: (open: boolean) => void; hasChildren?: boolean }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const open = programOpen ?? expanded
  const setOpen = onProgramOpenChange ?? setExpanded
  const active = running && (call.status === 'in_progress' || call.status === 'pending')
  const labels = useServerLabels()
  const { action, summary, fullSummary, code, isPath, target } = describeTool(call, cwd, labels)
  const identity = action === 'other' && call.name ? toolIdentity(call.name, labels) : null
  const parameter = identity ? toolInputPreview(call.input) : undefined
  const hasDetail = call.input !== undefined || call.output !== undefined
  const openTarget = target?.kind === 'url' && onOpenBrowser ? () => onOpenBrowser(target.url)
    : target?.kind === 'file' && onOpenWorkspaceFile && sessionId ? () => onOpenWorkspaceFile(target.path, { origin: { sessionId, cwd }, mode: 'preview', ...(target.directory ? { kind: 'directory' } : {}) })
    : undefined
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
      {openTarget ? <div className="execution-tool-trigger execution-tool-navigation">
        <CollapsibleTrigger className="execution-tool-name" disabled={!hasDetail && !hasChildren} title={call.name}>{t('tools.actions.' + action)}</CollapsibleTrigger>
        <button type="button" className="execution-tool-summary execution-tool-link" data-code={code || undefined} title={fullSummary} onClick={openTarget}>
          {isPath && summary === '.' ? t('tools.currentFolder') : summary}
        </button>
        {(hasDetail || hasChildren) && <CollapsibleTrigger className="execution-tool-expand" aria-label={t('tools.actions.' + action)} title={call.name}>
          <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
        </CollapsibleTrigger>}
      </div> : <CollapsibleTrigger className="execution-tool-trigger" disabled={!hasDetail && !hasChildren} title={[identity?.source, call.name, identity ? '' : fullSummary].filter(Boolean).join(' · ')}>
        {identity ? <ToolName name={identity.name} title={[identity.source, call.name].filter(Boolean).join(' · ')} className="execution-tool-identity" /> : <span className="execution-tool-name">{t('tools.actions.' + action)}</span>}
        {identity && parameter ? <span className="execution-tool-summary execution-tool-parameter"><code>{parameter.key}:</code> {parameter.value}</span> : !identity && summary && (
          <span className="execution-tool-summary" data-code={code || undefined}>
            {isPath && summary === '.' ? t('tools.currentFolder') : summary}
          </span>
        )}
        {(hasDetail || hasChildren) && <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />}
      </CollapsibleTrigger>}
      <CollapsibleContent>{open && hasDetail && <ToolDetails call={call} cwd={cwd} running={running} sessionId={sessionId} />}</CollapsibleContent>
    </Collapsible>
  )
}
