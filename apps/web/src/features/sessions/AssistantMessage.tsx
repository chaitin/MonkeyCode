/**
 * [INPUT]: 助手消息分片、工具调用投影、当前会话任务名称、共用最终答复分界、外层过程展开回调、来源会话和文件、浏览器打开回调与页面传入的摘要开关。
 * [OUTPUT]: 带已验证文件引用及搜索文字定位标记的正文与实时活动流；本地化卡片标题提供独立搜索定位标记；单操作批次命中子工具标题时揭示并保留真实子步骤，避免合并标题或批次小结丢失定位；工具搜索只展开目标执行段、父批次和卡片，匹配父脚本时可查看其自身记录；思考用 18px Y 形灯丝矢量灯泡标记，与执行步骤同级展示，操作图标占用原标记位置并表示状态，总览与步骤的展开箭头均紧跟标题且悬浮或键盘聚焦才显示，执行过程总览与步骤标题均不显示操作次数角标；通用工具行按图标、工具调用、工具原名展示，参数只留在详情；工具动作与对象以空格分隔，不插入分隔点；查看结果与停止任务在原任务 ID 位置显示对应任务名称，单操作及多操作批次保持同样规则，原始调用记录不变；任务更新保留真实操作并关联真实任务名称，找不到名称时仅显示动作，不展示 ID，不被长描述或父脚本摘要覆盖，不从源码猜测名称；工作流步骤显示动作与真实工作流名称，缺失时保留通用标签；多操作批次按真实动作汇总文件名、搜索词或命令说明，同类对象去重且悬停保留安全路径，开启摘要时优先展示真实批次小结，无小结才汇总操作对象；单操作批次用操作说明展示，点击单个工具只展示该工具的完整调用记录，不合并父脚本，不再展示“查看技术详情”；真实工具与技能搜索显示动作及查询，普通步骤与单操作批次均不被小结覆盖，不解析脚本；ExecuteCode 有子工具时只展示子工具列表，没有子工具时可展开自身完整调用记录，操作说明不打开文件或网页，只有文件名和网址可以打开预览，二者允许拖选复制且不误触导航，网址使用关闭原生拖放的文字链接；优先展示操作说明并在剩余空间露出对象，执行脚本的命令同时展示实际脚本文件名，读取和写入文件仅显示文件名且悬停保留路径，摘要生成缺省关闭，开启摘要时多操作批次默认收起；关闭摘要时只显示“批量执行”并默认展开子操作，手动选择不随追加或开关变化重置，单操作仍不自动展开正文。同一轮生成的图片、视频分别汇总为一个主预览和右侧可滚动缩略图组件，独立于正文分段与执行过程折叠，实时追加不重置选择。消息确认结束后将最终正文之前的过程收进一个默认折叠入口，内部执行段直接展示步骤而不重复同名折叠，思考和工具详情仍独立展开；面板保留挂载且每次开合均按真实高度过渡，搜索定位会揭示该入口，引用最终正文不展开该入口，仅引用过程内的正文时按需展开，压缩、错误保持可见，历史兼容提醒不展示。
 * [POS]: 任务引用仅显示动作及真实名称，不沿用批次小结；会话消息展示；助手附件独立可见且相邻文件共用等宽网格，工具文件经执行设备验证后导航，复用正文的点击再验证与来源身份；压缩完成以简短信息行展示，活动与历史均可手动收起，用户选择不随流式更新重置，整轮阶段与耗时仍由回复末尾活动行提供。
 * 成功的知识库取图回执在消息中提供按需预览。
 * 按需读取步骤只更新同一标题下的面板，首次展开不替换按钮或标题文字。冷读预览只排版正文，不接入会话资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Alert02Icon, ArrowRight01Icon, BookOpen01Icon, CodeIcon, ComputerTerminal01Icon, File01Icon, FileEditIcon, Globe02Icon, Search01Icon, Settings02Icon } from '@hugeicons/core-free-icons'
import type { MessagePart, SessionFileChange, SessionTask } from '@monkeyai/protocol'
import type { OpenWorkspaceFile } from '@/shared/workspace-reference'
import { useMessageFiles } from './useMessageFiles'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@monkeyai/ui/components/collapsible'
import { Markdown, type MarkdownImages } from '@/shared/markdown/Markdown'
import { AssistantMessageBoundary } from './AssistantMessageBoundary'
import { KnowledgeResultImage, isKnowledgeImageCall } from './KnowledgeResultImage'
import { CreatedResourceCard, isCreationCall } from './CreatedResourceCard'
import { FileReference, MarkdownFileContext } from '@/shared/markdown/MarkdownFile'
import { FileTypeIcon } from '@/shared/FileTypeIcon'
import '@/shared/ui/attachment-card.css'
import { AttachmentImage } from '@/entities/image-preview/AttachmentImage'
import { continuedAgentId, describeTool, describeToolBatch, inputRecord, inputText, toolIdentity } from '@/entities/tool-call/presentation'
import { useServerLabels } from '@/entities/tool-call/server-labels'
import { ToolSearchContext, useToolSearchOpen } from '@/entities/tool-call/ToolSearchContext'
import { ToolDetails } from '@/entities/tool-call/ToolDetails'
import { ToolName } from '@/entities/tool-call/ToolName'
import type { ViewToolCall } from './store'
import { completedReplyStart, groupAssistantParts, type ProcessBlock } from './message-blocks'
import { searchRanges, type SearchLocation } from './conversation-search-text'
import { CompactionNotice } from './CompactionNotice'
import { ErrorNotice } from './ErrorNotice'
import { SubagentStep } from './SubagentStep'
import { ActivityViewport } from './ActivityViewport'
import { ExecutionReveal } from './ExecutionReveal'
import { useGenerationCopy } from './generation-copy'
import { GeneratedVideo, GeneratingVideo } from './GeneratedVideo'
import { isPendingVideoGeneration, isVideoGeneration } from './generated-video'
import { GeneratedImage } from './GeneratedImage'
import { GeneratedImageRow } from './GeneratedImageRow'
import { isImageGeneration, isPendingImageGeneration } from './generated-image'
import './execution-trace.css'

export function AssistantTextPreview({ id, text }: { id?: string; text: string }) {
  return <AssistantMessageBoundary messageId={id ?? ''} parts={[{ type: 'text', text }]} streaming={false}>
    <Markdown variant="chat-preview" text={text} />
  </AssistantMessageBoundary>
}

const toolActionIcons: Record<string, typeof File01Icon> = {
  command: ComputerTerminal01Icon,
  commandBackground: ComputerTerminal01Icon,
  read: File01Icon,
  readResource: File01Icon,
  write: FileEditIcon,
  edit: FileEditIcon,
  taskUpdate: FileEditIcon,
  editNotebook: FileEditIcon,
  patch: FileEditIcon,
  glob: Search01Icon,
  grep: Search01Icon,
  webSearch: Search01Icon,
  toolSearch: Search01Icon,
  capabilitySearch: Search01Icon,
  skillSearch: Search01Icon,
  webFetch: Globe02Icon,
  code: CodeIcon,
  skill: BookOpen01Icon,
  skillLoad: BookOpen01Icon,
}

// memo：只接收自己这条消息的 parts 和用到的工具卡片；流式期间其它消息的 props 不变，不重渲染。
export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  parts,
  toolCalls,
  tasks,
  taskSubjects,
  streaming,
  running,
  cwd = '',
  files,
  onOpenWorkspaceFile,
  onOpenBrowser,
  inlineGeneratedImages = true,
  imageCalls,
  selectedImageId,
  onSelectImage,
  videoCalls,
  selectedVideoId,
  onSelectVideo,
  summariesEnabled = true,
  completed = false,
  initiallyOpen = false,
  loadSteps,
  restoreCalls,
  searchSelection,
  onHistoryOpenChange,
}: {
  sessionId?: string
  parts: MessagePart[]
  toolCalls: Record<string, ViewToolCall>
  tasks?: readonly SessionTask[]
  taskSubjects?: ReadonlyMap<string, string>
  streaming: boolean
  running: boolean
  cwd?: string
  files?: readonly SessionFileChange[]
  onOpenWorkspaceFile?: OpenWorkspaceFile
  onOpenBrowser?: (url: string) => void
  /** 设计任务的图落在画布上，不再在对话里重复贴一张。 */
  inlineGeneratedImages?: boolean
  /** 转录按真实轮次注入整轮图片；独立消息入口默认汇总自身全部分片。 */
  imageCalls?: readonly ViewToolCall[]
  selectedImageId?: string
  onSelectImage?: (imageId: string) => void
  /** 同轮视频与图片分别汇总，选择独立保留。 */
  videoCalls?: readonly ViewToolCall[]
  selectedVideoId?: string
  onSelectVideo?: (videoId: string) => void
  summariesEnabled?: boolean
  completed?: boolean
  initiallyOpen?: boolean
  loadSteps?: () => Promise<void>
  restoreCalls?: readonly string[]
  searchSelection?: object
  onHistoryOpenChange?: (open: boolean) => void
}) {
  const fileReferences = useMessageFiles(sessionId, cwd, files, running, onOpenWorkspaceFile)
  const copy = useGenerationCopy()
  const blocks = useMemo(() => groupAssistantParts(parts, toolCalls), [parts, toolCalls])
  const mediaCalls = useMemo(() => [...new Set(parts.flatMap(part => part.type === 'tool_call' ? [part.toolCallId] : []))].map(id => toolCalls[id]), [parts, toolCalls])
  const videos = useMemo(() => (videoCalls ?? mediaCalls).filter(call => isVideoGeneration(call) || isPendingVideoGeneration(call, running)), [videoCalls, mediaCalls, running])
  const pictures = useMemo(() => (imageCalls ?? mediaCalls).filter((call): call is ViewToolCall => inlineGeneratedImages ? isImageGeneration(call) : isPendingImageGeneration(call, running)), [imageCalls, mediaCalls, inlineGeneratedImages, running])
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
  const finalIndex = completedReplyStart(blocks, completed)
  const history = blocks.slice(0, finalIndex)
  const foldHistory = finalIndex > 0
  const renderBlock = (block: (typeof blocks)[number], index: number) => {
        if (block.type === 'text') return <Markdown key={block.index} className="conversation-search-text" variant="chat" text={block.text} streaming={streaming && block.index === parts.length - 1} images={images} files={fileReferences} />
        if (block.type === 'file') return <AssistantAttachment key={block.index} part={block.part} />
        if (block.type === 'compaction') return <CompactionNotice key={block.index} part={block.part} />
        if (block.type === 'error') return <ErrorNotice key={block.index} part={block.part} />
        if (block.type === 'history_notice') return null
        return (
          <ExecutionTrace
            key={block.index}
            block={block}
            toolCalls={toolCalls}
            tasks={tasks}
            taskSubjects={taskSubjects}
            running={running}
            current={streaming && index === blocks.length - 1}
            lastPartIndex={parts.length - 1}
            cwd={cwd}
            sessionId={sessionId}
            onOpenWorkspaceFile={onOpenWorkspaceFile}
            onOpenBrowser={onOpenBrowser}
            summariesEnabled={summariesEnabled}
            embedded={foldHistory}
            restoreCalls={restoreCalls}
          />
        )
      }
  const renderBlocks = (items: typeof blocks, offset = 0) => {
    const rendered: ReactNode[] = []
    for (let index = 0; index < items.length; index++) {
      const block = items[index]!
      if (block.type !== 'file') { rendered.push(renderBlock(block, offset + index)); continue }
      const attachments: ReactNode[] = []
      let next = block
      while (true) {
        attachments.push(<AssistantAttachment key={next.index} part={next.part} />)
        const following = items[index + 1]
        if (following?.type !== 'file') break
        index++
        next = following
      }
      rendered.push(<div key={'files:' + block.index} className="assistant-attachments attachment-grid">{attachments}</div>)
    }
    return rendered
  }
  return (
    <MarkdownFileContext.Provider value={fileReferences ?? null}>
      {foldHistory || loadSteps ? <>
        <CompletedHistory initiallyOpen={initiallyOpen} loadSteps={loadSteps} searchSelection={searchSelection} onOpenChange={onHistoryOpenChange}>
          <div className="flex min-w-0 flex-col gap-2">
            {renderBlocks(history.filter(block => block.type !== 'error' && block.type !== 'compaction' && block.type !== 'history_notice' && block.type !== 'file'))}
          </div>
        </CompletedHistory>
        {renderBlocks(history.filter(block => block.type === 'error' || block.type === 'compaction' || block.type === 'history_notice' || block.type === 'file'))}
        {renderBlocks(blocks.slice(finalIndex), finalIndex)}
      </> : renderBlocks(blocks)}
      {sessionId && mediaCalls.filter(isKnowledgeImageCall).map(call => <KnowledgeResultImage key={call.id} call={call} sessionId={sessionId} />)}
      {sessionId && mediaCalls.filter(isCreationCall).map(call => <CreatedResourceCard key={call.id} call={call} sessionId={sessionId} />)}
      {sessionId && pictures.length > 0 && <GeneratedImageRow key="generated-images" label={copy('row', 'imageGeneration.row')} selectedId={selectedImageId} onSelect={onSelectImage}>{pictures.map(call => <GeneratedImage key={call.id} sessionId={sessionId} call={call} />)}</GeneratedImageRow>}
      {sessionId && videos.length > 0 && <GeneratedImageRow key="generated-videos" media="video" label={copy('videoPreview', 'video.preview')} selectedId={selectedVideoId} onSelect={onSelectVideo}>{videos.map(call => call.status === 'completed' ? <GeneratedVideo key={call.id} sessionId={sessionId} call={call} /> : <GeneratingVideo key={call.id} call={call} />)}</GeneratedImageRow>}
    </MarkdownFileContext.Provider>
  )
})

function AssistantAttachment({ part }: { part: Extract<MessagePart, { type: 'file' }> }) {
  const files = useContext(MarkdownFileContext)
  const content = <><span className="attachment-card-preview"><FileTypeIcon path={part.name} size={20} /></span><span className="markdown-file-name attachment-card-title">{part.name}</span></>
  return <div className="markdown-file-row">
    {files ? <FileReference className="attachment-card" candidate={{ path: part.uri }}>{content}</FileReference> : <span className="attachment-card" title={part.name}>{content}</span>}
  </div>
}

function CompletedHistory({ initiallyOpen, loadSteps, searchSelection, onOpenChange, children }: { initiallyOpen: boolean; loadSteps?: () => Promise<void>; searchSelection?: object; onOpenChange?: (open: boolean) => void; children: ReactNode }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(initiallyOpen)
  const [readState, setReadState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [revealed, setRevealed] = useState<object>()
  const panel = useRef<HTMLDivElement>(null)
  const quoteSelection = searchSelection && 'source' in searchSelection && searchSelection.source === 'quote' ? searchSelection as SearchLocation & { source: 'quote' } : undefined
  const reveal = Boolean(!loadSteps && searchSelection && searchSelection !== revealed && !quoteSelection)
  useLayoutEffect(() => {
    if (!quoteSelection) return
    const content = panel.current
    const row = content?.closest<HTMLElement>('[data-message-id]')
    if (!content || !row) return
    // 引用最终正文不展开过程，只揭示实际选段所在的折叠正文。
    const inside = searchRanges(row, quoteSelection).some(range => {
      let node = range.startContainer
      while (!content.contains(node)) {
        const root = node.getRootNode()
        if (!(root instanceof ShadowRoot)) return false
        node = root.host
      }
      return true
    })
    if (inside) setExpanded(true)
  }, [quoteSelection, loadSteps])
  useEffect(() => {
    if (!reveal) return
    setRevealed(searchSelection)
    setExpanded(true)
  }, [reveal, searchSelection])
  const open = !loadSteps && (expanded || reveal)
  const loading = Boolean(loadSteps && readState === 'loading')
  const failed = Boolean(loadSteps && readState === 'failed')
  const toggle = (next: boolean) => {
    if (loading) return
    setExpanded(next)
    if (!next || !loadSteps) return
    setReadState('loading')
    void loadSteps().then(() => setReadState('idle'), () => { setExpanded(false); setReadState('failed') })
  }
  // 只同步最外层的实际可见状态，内层步骤仍独立展开。
  useEffect(() => { if (!loadSteps) onOpenChange?.(open) }, [open, onOpenChange, loadSteps])
  // 展开选择随会话视图缓存；卸载并不代表用户收起。
  const label = t('session.executionProcess')
  return (
    <Collapsible open={open} onOpenChange={toggle} className="execution-trace completed-reply-history">
      <CollapsibleTrigger className="execution-summary" aria-busy={loading || undefined} aria-disabled={loading || undefined} title={t(loading ? 'session.loading' : failed ? 'session.retry' : open ? 'session.executionCollapse' : 'session.executionExpand')}>
        <span className="execution-summary-label">{label}</span>
        <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
        <span className="execution-toggle-hint" data-retry={failed || undefined} aria-hidden={!failed}>{t(failed ? 'session.retry' : open ? 'session.executionCollapseAction' : 'session.executionExpandAction')}</span>
      </CollapsibleTrigger>
      <CollapsibleContent ref={panel} keepMounted className="completed-reply-history-panel" role="region" aria-label={label}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}

function ExecutionTrace({
  block,
  toolCalls,
  tasks,
  taskSubjects,
  running,
  current,
  lastPartIndex,
  summariesEnabled,
  embedded,
  restoreCalls,
  cwd,
  sessionId,
  onOpenWorkspaceFile,
  onOpenBrowser,
}: {
  block: ProcessBlock
  toolCalls: Record<string, ViewToolCall>
  tasks?: readonly SessionTask[]
  taskSubjects?: ReadonlyMap<string, string>
  running: boolean
  current: boolean
  lastPartIndex: number
  summariesEnabled: boolean
  embedded: boolean
  restoreCalls?: readonly string[]
  cwd: string
  sessionId?: string
  onOpenWorkspaceFile?: OpenWorkspaceFile
  onOpenBrowser?: (url: string) => void
}) {
  const { t } = useTranslation()
  const executing = running && current
  // 思考长出工具时保留同一个组件；后续工具追加复用视口，避免滚动位置重置。
  const pureThought = block.steps.every(({ part }) => part.type === 'thought')
  const restoring = restoreCalls && block.steps.some(({ part }) => part.type === 'tool_call' && restoreCalls.includes(part.toolCallId))
  const [expanded, setExpanded] = useState<boolean | undefined>(restoring || undefined)
  const [programs, setPrograms] = useState<Record<string, boolean>>(restoring ? Object.fromEntries(restoreCalls!.map(id => [id, true])) : {})
  const manualOpen = expanded ?? (executing && !pureThought)
  useEffect(() => { if (!executing && pureThought) setExpanded(undefined) }, [executing, pureThought])
  const calls = block.steps.flatMap(({ part }) => (part.type === 'tool_call' && toolCalls[part.toolCallId] ? [toolCalls[part.toolCallId]] : []))
  const [open, setOpen] = useToolSearchOpen(manualOpen, setExpanded, calls.map(call => call.id))
  const thoughts = pureThought ? block.steps.map(({ part }) => (part.type === 'thought' ? part.text : '')).join('') : null
  const label = t(pureThought ? 'session.thought' : 'session.executionProcess')
  const heading = <>
    <span className="execution-summary-label"><span className={executing ? 'activity-shine' : undefined}>{label}</span></span>
    {thoughts === null && block.summary && (
      <span className="execution-summary-detail" title={block.summary}>{block.summary}</span>
    )}
  </>

  const content = <ActivityViewport active={executing} label={label}>
    {thoughts !== null ? <Markdown variant="thought" text={thoughts} streaming={executing} className="execution-thought-text" /> : (
      <ol className="execution-steps">
        {block.steps.map(({ part, index }) => {
          const call = part.type === 'tool_call' ? toolCalls[part.toolCallId] : undefined
          const parent = calls.find(parent => parent.id === call?.parentToolCallId && parent.name === 'ExecuteCode')
          if (parent) return null
          const nested = Boolean(call?.parentToolCallId && toolCalls[call.parentToolCallId])
          const program = call?.name === 'ExecuteCode'
          const children = program ? calls.filter(child => child.parentToolCallId === call.id) : []
          return (
          <li key={index} className="execution-step" data-nested={nested || undefined}>
            {part.type === 'thought' ? (
              <ThoughtStep text={part.text} streaming={executing && index === lastPartIndex} />
            ) : toolCalls[part.toolCallId]?.name === 'Agent' || continuedAgentId(toolCalls[part.toolCallId]) ? (
              <SubagentStep call={toolCalls[part.toolCallId]} running={running} cwd={cwd} sessionId={sessionId} />
            ) : (
              <ToolStep
                call={toolCalls[part.toolCallId]} tasks={tasks} taskSubjects={taskSubjects} running={running} cwd={cwd} sessionId={sessionId}
                onOpenWorkspaceFile={onOpenWorkspaceFile} onOpenBrowser={onOpenBrowser}
                programOpen={program ? programs[call.id] ?? (!summariesEnabled && children.length > 1) : undefined}
                summariesEnabled={summariesEnabled}
                programAutoExpanded={program && programs[call.id] === undefined && !summariesEnabled && children.length > 1}
                onProgramOpenChange={program ? next => setPrograms({ ...programs, [call.id]: next }) : undefined}
                nestedCalls={children}
                restoreCalls={restoreCalls}
              />
            )}
          </li>
          )
        })}
      </ol>
    )}
  </ActivityViewport>

  if (embedded && !pureThought) return <div className="execution-trace">{content}</div>

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-trace" data-working={executing || undefined} aria-busy={executing}>
      <CollapsibleTrigger className="execution-summary" data-thought={pureThought || undefined} title={t(pureThought ? (open ? 'session.thoughtCollapse' : 'session.thoughtExpand') : open ? 'session.executionCollapse' : 'session.executionExpand')}>
        {pureThought && <ThoughtIcon />}
        {heading}
        <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
        <span className="execution-toggle-hint" aria-hidden="true">{t(open ? 'session.executionCollapseAction' : 'session.executionExpandAction')}</span>
      </CollapsibleTrigger>
      <CollapsibleContent role="region" aria-label={label}>
        {open && <ExecutionReveal>{content}</ExecutionReveal>}
      </CollapsibleContent>
    </Collapsible>
  )
}

// Phosphor lightbulb-filament (MIT); license: public/licenses/phosphor-icons.txt.
// https://github.com/phosphor-icons/core/blob/main/assets/regular/lightbulb-filament.svg
function ThoughtIcon() {
  return <svg width={18} height={18} viewBox="0 0 256 256" fill="currentColor" className="execution-thought-icon" aria-hidden="true">
    <path d="M176,232a8,8,0,0,1-8,8H88a8,8,0,0,1,0-16h80A8,8,0,0,1,176,232Zm40-128a87.55,87.55,0,0,1-33.64,69.21A16.24,16.24,0,0,0,176,186v6a16,16,0,0,1-16,16H96a16,16,0,0,1-16-16v-6a16,16,0,0,0-6.23-12.66A87.59,87.59,0,0,1,40,104.5C39.74,56.83,78.26,17.15,125.88,16A88,88,0,0,1,216,104Zm-16,0a72,72,0,0,0-73.74-72c-39,.92-70.47,33.39-70.26,72.39a71.64,71.64,0,0,0,27.64,56.3h0A32,32,0,0,1,96,186v6h24V147.31L90.34,117.66a8,8,0,0,1,11.32-11.32L128,132.69l26.34-26.35a8,8,0,0,1,11.32,11.32L136,147.31V192h24v-6a32.12,32.12,0,0,1,12.47-25.35A71.65,71.65,0,0,0,200,104Z" />
  </svg>
}

function ThoughtStep({ text, streaming }: { text: string; streaming: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-thought" data-active={streaming || undefined}>
      <span className="execution-marker" aria-hidden="true">
        <ThoughtIcon />
      </span>
      <CollapsibleTrigger className="execution-tool-trigger execution-thought-trigger" title={t(open ? 'session.thoughtCollapse' : 'session.thoughtExpand')}>
        <span className="execution-thought-label">{t('session.thought')}</span>
        <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
      </CollapsibleTrigger>
      <CollapsibleContent>{open && <ExecutionReveal><Markdown variant="thought" text={text} streaming={streaming} className="execution-thought-text" /></ExecutionReveal>}</CollapsibleContent>
    </Collapsible>
  )
}

const namedTaskAction = (action: string) => ['taskUpdate', 'taskOutput', 'taskStop', 'schedule', 'scheduleDelete', 'scheduleList', 'scheduleListEmpty'].includes(action)

function ToolStep({ restoreCalls, call, tasks, taskSubjects, running, cwd, sessionId, onOpenWorkspaceFile, onOpenBrowser, programOpen, programAutoExpanded = false, onProgramOpenChange, nestedCalls = [], summariesEnabled = true }: { restoreCalls?: readonly string[]; call: ViewToolCall; tasks?: readonly SessionTask[]; taskSubjects?: ReadonlyMap<string, string>; running: boolean; cwd: string; sessionId?: string; onOpenWorkspaceFile?: OpenWorkspaceFile; onOpenBrowser?: (url: string) => void; programOpen?: boolean; programAutoExpanded?: boolean; onProgramOpenChange?: (open: boolean) => void; nestedCalls?: ViewToolCall[]; summariesEnabled?: boolean }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(restoreCalls?.includes(call.id) ?? false)
  const selection = useContext(ToolSearchContext)
  const searching = selection?.target.toolCallId === call.id
  const [recordShown, setRecordShown] = useState(false)
  useEffect(() => { if (searching) setRecordShown(true) }, [searching])
  const [open, setOpen] = useToolSearchOpen(programOpen ?? expanded, onProgramOpenChange ?? setExpanded, [call.id])
  const active = running && (call.status === 'in_progress' || call.status === 'pending')
  const labels = useServerLabels()
  const listCaption = (titles: string[], total: number) => {
    const names = titles.join(t('tools.scheduleListSeparator'))
    return total > titles.length ? names ? t('tools.scheduleListMore', { names, total }) : t('tools.scheduleListCount', { total }) : names
  }
  const { action, summary, fullSummary, code, isPath, target, filePath, scriptName } = describeTool(call, cwd, labels, tasks, taskSubjects, listCaption)
  const fileReferences = useContext(MarkdownFileContext)
  const identity = action === 'other' && call.name ? toolIdentity(call.name, labels) : null
  const program = action === 'executeCode'
  const hasChildren = nestedCalls.length > 0
  const singleChild = nestedCalls.length === 1 && nestedCalls[0].name !== 'Agent' && !continuedAgentId(nestedCalls[0]) ? nestedCalls[0] : undefined
  const revealSingleLabel = Boolean(singleChild && selection?.target.toolCallId === singleChild.id && selection.target.partKey === 'label')
  const [singleLabelShown, setSingleLabelShown] = useState(false)
  useEffect(() => { if (revealSingleLabel) setSingleLabelShown(true) }, [revealSingleLabel])
  const showSingleStep = revealSingleLabel || singleLabelShown
  const hasDetail = searching || recordShown || (!program || !hasChildren) && (call.deferredDetail || call.input !== undefined || call.output !== undefined)
  const commandDescription = action === 'command' || action === 'commandBackground' ? inputText(inputRecord(call.input), 'description').trim() : ''
  const operationNames = nestedCalls.map(child => {
    const described = describeTool(child, cwd, labels, tasks, taskSubjects, listCaption)
    const description = namedTaskAction(described.action) || described.action === 'toolSearch' || described.action === 'skillSearch' ? '' : inputText(inputRecord(child.input), 'description').trim()
    return { action: described.action, description, label: described.action === 'workflow' && described.summary ? [t('tools.actions.workflow'), described.summary].join(' ') : description || [t('tools.actions.' + described.action), described.summary].filter(Boolean).join(' ') }
  })
  const batchOperations = describeToolBatch(nestedCalls, cwd, labels, t('tools.targetSeparator'), tasks, taskSubjects, listCaption)
  const batchLabel = (full: boolean) => batchOperations.map(item => [t('tools.actions.' + item.action), full ? item.fullSummary : item.summary].filter(Boolean).join(' ')).join(' / ')
  const plainBatch = !summariesEnabled && operationNames.length > 1
  const programLabel = plainBatch ? t('tools.batchCall') : summary || (operationNames.length > 1 ? batchLabel(false)
    : (operationNames[0]?.label ?? t(active ? 'tools.preparing' : 'tools.runScript')))
  const singlePresentation = singleChild ? describeTool(singleChild, cwd, labels, tasks, taskSubjects, listCaption) : undefined
  const singleSearch = singlePresentation?.action === 'toolSearch' || singlePresentation?.action === 'skillSearch'
  const singleTask = singlePresentation && namedTaskAction(singlePresentation.action)
  const programFullSummary = singleSearch ? [t('tools.actions.' + singlePresentation.action), singlePresentation.fullSummary].filter(Boolean).join(' ') : plainBatch ? programLabel : operationNames.length > 1 ? [summary, batchLabel(true)].filter(Boolean).join(' / ') : singleTask ? operationNames[0].label : fullSummary
  const singleObject = singlePresentation?.scriptName || (singleSearch || singlePresentation?.isPath || singlePresentation?.target?.kind === 'url' || singlePresentation?.action === 'patch' || singleTask ? singlePresentation.summary : '')
  const workflowName = action === 'workflow' ? summary : singlePresentation?.action === 'workflow' ? singlePresentation.summary : ''
  const taskAction = singlePresentation?.action ?? action
  const taskLabel = namedTaskAction(taskAction) ? t('tools.actions.' + taskAction) : ''
  const label = (singleSearch ? t('tools.actions.' + singlePresentation.action) : '') || taskLabel || (workflowName ? [t('tools.actions.workflow'), workflowName].join(' ') : '') || (program ? singleObject ? summary || operationNames[0].description || t('tools.actions.' + singlePresentation!.action) : programLabel : commandDescription || t('tools.actions.' + action))
  const showSingleObject = Boolean(singleObject && !label.includes(singleObject))
  const caption = singleObject && label.endsWith(singleObject) ? label.slice(0, -singleObject.length).replace(/[\s·]+$/, '') : (showSingleObject ? label : '')
  const operationIcons = (program ? operationNames : [{ action }]).map(({ action }) => toolActionIcons[action] ?? Settings02Icon)
  const operationIcon = operationIcons.length && operationIcons.every(icon => icon === operationIcons[0]) ? operationIcons[0] : Settings02Icon
  const navigationTarget = singleChild ? singlePresentation?.target : target
  const navigationPath = navigationTarget?.kind === 'file' && !navigationTarget.directory ? navigationTarget.path : singleChild ? singlePresentation?.filePath : filePath
  const fileNavigation = Boolean(fileReferences && navigationPath)
  const openTarget = navigationTarget?.kind === 'url' && onOpenBrowser ? () => onOpenBrowser(navigationTarget.url)
    : navigationTarget?.kind === 'file' && onOpenWorkspaceFile && sessionId ? () => onOpenWorkspaceFile(navigationTarget.path, { origin: { sessionId, cwd }, mode: 'preview', ...(navigationTarget.directory ? { kind: 'directory' } : {}) })
    : undefined
  const navigate = (event: MouseEvent<HTMLButtonElement | HTMLAnchorElement>) => {
    // 拖选松手也会产生 click。
    if (event.detail > 0) {
      const selected = event.currentTarget.ownerDocument.getSelection()
      if (selected && !selected.isCollapsed && selected.getRangeAt(0).intersectsNode(event.currentTarget)) return
    }
    openTarget?.()
  }
  const hasObjectSummary = program ? Boolean(caption && singleObject) : Boolean(fileNavigation || openTarget) || !identity && !commandDescription && Boolean(summary) && (isPath || target?.kind === 'url')
  const objectText = program ? singleObject : isPath && summary === '.' ? t('tools.currentFolder') : summary
  const objectCode = program ? singlePresentation?.code : code
  const navigationObject = fileNavigation
    ? <FileReference candidate={{ path: navigationPath! }} inferred className="execution-tool-summary execution-tool-link"><span className={objectCode ? 'font-mono' : undefined}>{objectText}</span></FileReference>
    : navigationTarget?.kind === 'url'
      ? <a href={navigationTarget.url} draggable={false} className="execution-tool-summary execution-tool-link select-text" data-code={objectCode || undefined} title={program ? singlePresentation?.fullSummary || fullSummary : fullSummary} onClick={event => { event.preventDefault(); navigate(event) }}>{objectText}</a>
      : <button type="button" className="execution-tool-summary execution-tool-link select-text" data-code={objectCode || undefined} title={program ? singlePresentation?.fullSummary || fullSummary : fullSummary} onClick={navigate}>{objectText}</button>
  const failed = call.status === 'failed' || singleChild?.status === 'failed'
  const status = failed ? 'failed' : call.status === 'completed' ? 'completed' : active ? 'running' : 'unfinished'

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="execution-tool" data-reading-tool={call.id} data-active={active || undefined} data-program={program || undefined} data-viewport-expanded={open && !programAutoExpanded || undefined}>
      <span className="execution-marker" role="img" data-status={status} title={t('session.executionStatus.' + status)} aria-label={t('session.executionStatus.' + status)}>
        <HugeiconsIcon icon={failed ? Alert02Icon : operationIcon} size={18} strokeWidth={1.6} aria-hidden="true" />
      </span>
      {fileNavigation || openTarget ? <div className="execution-tool-trigger execution-tool-navigation" data-object={hasObjectSummary || undefined}>
        {program ? <>
          {caption && <CollapsibleTrigger className="execution-tool-name" disabled={!hasDetail && !hasChildren} title={fullSummary}>{caption}</CollapsibleTrigger>}
          {navigationObject}
        </> : <>
          <CollapsibleTrigger className="execution-tool-name" data-search-tool-label={call.id} disabled={!hasDetail && !hasChildren} title={call.name}>{t('tools.actions.' + action)}</CollapsibleTrigger>
          {navigationObject}
        </>}
        {(hasDetail || hasChildren) && <CollapsibleTrigger className="execution-tool-expand" aria-label={t('tools.actions.' + action)} title={call.name}>
          <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />
        </CollapsibleTrigger>}
      </div> : <CollapsibleTrigger className="execution-tool-trigger" data-object={hasObjectSummary || undefined} disabled={!hasDetail && !hasChildren} title={[identity?.source, call.name, identity ? '' : program ? programFullSummary : fullSummary].filter(Boolean).join(' ')}>
        <span className="execution-tool-name" data-search-tool-label={call.id}>{identity ? t('session.executionTool') : label}</span>
        {identity ? <ToolName name={identity.name} title={[identity.source, call.name].filter(Boolean).join(' ')} className="execution-tool-identity" /> : (program ? showSingleObject : scriptName || !commandDescription && !workflowName && summary) && (
          <span className="execution-tool-summary" data-code={(program ? singlePresentation?.code : code) || undefined} title={program ? singlePresentation?.fullSummary : undefined}>
            {program ? singleObject : scriptName || (isPath && summary === '.' ? t('tools.currentFolder') : summary)}
          </span>
        )}
        {(hasDetail || hasChildren) && <HugeiconsIcon icon={ArrowRight01Icon} size={11} strokeWidth={1.6} className="execution-chevron" data-open={open || undefined} aria-hidden="true" />}
      </CollapsibleTrigger>}
      <CollapsibleContent>{open && <ExecutionReveal>
        {singleChild && !showSingleStep && <ToolDetails call={singleChild} cwd={cwd} running={running} sessionId={sessionId} recordOnly />}
        {(!singleChild || showSingleStep) && hasChildren && <ol className="execution-steps execution-program-steps">
          {nestedCalls.map(child => <li key={child.id} className="execution-step">
            {child.name === 'Agent' || continuedAgentId(child) ? <SubagentStep call={child} running={running} cwd={cwd} sessionId={sessionId} />
              : <ToolStep restoreCalls={restoreCalls} call={child} tasks={tasks} taskSubjects={taskSubjects} running={running} cwd={cwd} sessionId={sessionId} onOpenWorkspaceFile={onOpenWorkspaceFile} onOpenBrowser={onOpenBrowser} summariesEnabled={summariesEnabled} />}
          </li>)}
        </ol>}
        {hasDetail && (!singleChild || searching || recordShown) && <ToolDetails call={call} cwd={cwd} running={running} sessionId={sessionId} recordOnly />}
      </ExecutionReveal>}</CollapsibleContent>
    </Collapsible>
  )
}
