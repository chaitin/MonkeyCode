/**
 * [INPUT]: 真实消息分组、工具摘要与思考预览逻辑，以及隔离 Hook 状态的 AssistantMessage。
 * [OUTPUT]: 验证步骤状态、自动折叠、手动展开和纯思考内容投影。
 * [POS]: 会话执行过程的组件回归，不连接运行时或执行工具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as blocks from '../src/features/sessions/message-blocks.ts'
import * as thoughtPreview from '../src/features/sessions/thought-preview.ts'
import * as presentation from '../src/entities/tool-call/presentation.ts'
import * as generatedVideo from '../src/features/sessions/generated-video.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/features/sessions/AssistantMessage.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText

function fixture() {
  let cells: unknown[] = []
  let cursor = 0
  let effects: (() => void)[] = []
  const dependencies: Record<string, unknown> = {
    react: {
      memo: (component: unknown) => component,
      useMemo: (compute: () => unknown) => compute(),
      useEffect: (effect: () => void, deps: unknown[]) => {
        const values = cells,
          index = cursor++,
          previous = values[index] as unknown[] | undefined
        if (!previous || deps.some((dep, i) => !Object.is(dep, previous[i]))) {
          effects.push(() => {
            values[index] = deps
            effect()
          })
        }
      },
      useState: (initial: unknown) => {
        const values = cells,
          index = cursor++
        if (!(index in values)) values[index] = initial
        return [
          values[index],
          (next: unknown) => {
            values[index] = next
          },
        ]
      },
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '@hugeicons/react': { HugeiconsIcon: 'Icon' },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/collapsible': new Proxy({}, { get: (_, name) => String(name) }),
    '@monkeyai/ui/components/spinner': { Spinner: 'Spinner' },
    '@/shared/markdown/Markdown': { Markdown: 'Markdown' },
    './message-blocks': blocks,
    './useMessageFiles': { useMessageFiles: () => undefined },
    './thought-preview': thoughtPreview,
    './generated-video': generatedVideo,
    './generated-image': { isImageGeneration: () => false },
    './GeneratedVideo': { GeneratedVideo: 'GeneratedVideo', GeneratingVideo: 'GeneratingVideo' },
    './GeneratedImage': { GeneratedImage: 'GeneratedImage' },
    './CompactionNotice': { CompactionNotice: 'CompactionNotice' },
    './ErrorNotice': { ErrorNotice: 'ErrorNotice' },
    './SubagentStep': { SubagentStep: 'SubagentStep' },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: 'AttachmentImage' },
    '@/entities/tool-call/presentation': presentation,
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    '@/entities/tool-call/ToolDetails': { ToolDetails: 'ToolDetails' },
    '@/entities/tool-call/ToolName': { ToolName: 'ToolName' },
    './execution-trace.css': {},
  }
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)(
    (name: string) => {
      if (name === '@monkeyai/protocol') return protocol
      if (!(name in dependencies)) throw new Error('Unexpected dependency: ' + name)
      return dependencies[name]
    },
    module.exports,
    module,
  )
  return {
    assistant: module.exports.AssistantMessage,
    renderer: (component: any) => {
      const values: unknown[] = []
      return () => {
        cells = values
        cursor = 0
        effects = []
        const tree = component.type(component.props)
        for (const effect of effects) effect()
        return tree
      }
    },
  }
}

function elements(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node?.props) return []
  return [node, ...elements(node.props.children)]
}

test('tool paths stay workspace-relative and redact external host paths', () => {
  assert.equal(presentation.displayPath('/workspace/notes.md', '/workspace'), 'notes.md')
  assert.equal(presentation.displayPath('/Users/alice/Library/Application Support/MonkeyAI/research.md', '/workspace'), 'research.md')
  assert.equal(presentation.isWorkspacePath('/workspace/notes.md', '/workspace'), true)
  assert.equal(presentation.isWorkspacePath('/Users/alice/Library/Application Support/MonkeyAI/research.md', '/workspace'), false)
  const described = presentation.describeTool({ name: 'Write', kind: 'edit', title: 'Write research.md', input: { file_path: '/Users/alice/Library/Application Support/MonkeyAI/research.md' } }, '/workspace')
  assert.equal(described.summary, 'research.md')
  assert.equal(described.fullSummary, 'research.md')
})

test('generated videos stay visible outside the collapsed execution trace and belong only to their source message', () => {
  const f = fixture()
  const call = { id: 'video', name: 'mcp__monkeyai-media__media_generate_video', title: '生成视频', status: 'completed', output: JSON.stringify({ source_path: '.monkeyai/media/generated/clip.mp4' }) }
  const props = { sessionId: 'source', parts: [{ type: 'tool_call', toolCallId: 'video' }, { type: 'text', text: '视频已生成。' }], toolCalls: { video: call }, running: false, streaming: false }
  const tree = f.assistant(props)
  const card = elements(tree).find(node => node.type === 'GeneratedVideo')
  assert.equal(card.props.sessionId, 'source')
  assert.equal(card.props.call, call)
  const trace = elements(tree).find(node => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const collapsed = f.renderer(trace)()
  assert.equal(collapsed.props.open, false)
  assert.equal(elements(collapsed).some(node => node.type === 'GeneratedVideo'), false, '播放器不在执行过程或工具详情里')
  assert.equal(elements(f.assistant({ ...props, toolCalls: { video: { ...call, status: 'in_progress' } } })).some(node => node.type === 'GeneratedVideo'), false)
  assert.equal(elements(f.assistant({ ...props, parts: [{ type: 'text', text: '另一条回复' }] })).some(node => node.type === 'GeneratedVideo'), false)
  const repeated = f.assistant({ ...props, parts: [...props.parts, { type: 'tool_call', toolCallId: 'video' }] })
  assert.equal(elements(repeated).filter(node => node.type === 'GeneratedVideo').length, 1)
})

test('activity shows collapsed steps, preserves manual toggles, and collapses when assistant text follows or execution ends', () => {
  const f = fixture()
  const parts = [
    { type: 'text', text: 'Introduction' },
    { type: 'thought', text: 'Private work detail' },
    { type: 'tool_call', toolCallId: 'read' },
  ]
  const toolCalls = { read: { id: 'read', name: 'Read', title: 'Read notes', status: 'completed', input: { file_path: '/notes' }, output: 'Full output' } }
  const tree = f.assistant({ parts, toolCalls, running: true, streaming: true })
  assert.equal(elements(tree).find((node) => node.type === 'Markdown').props.text, 'Introduction')
  const traceElement = elements(tree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const trace = { type: traceElement.type, props: { ...traceElement.props } }
  const render = f.renderer(trace)
  const expanded = render()
  assert.equal(expanded.props.open, true)
  assert.equal(
    elements(expanded).some((node) => node.props?.className === 'running-node'),
    false,
  )
  assert.equal(
    elements(expanded).some((node) => node.type === 'Markdown'),
    false,
  )
  assert.equal(elements(expanded).filter((node) => node.type === 'li').length, 2)
  const thoughtElement = elements(expanded).find((node) => typeof node.type === 'function' && node.type.name === 'ThoughtStep')
  const thought = { type: thoughtElement.type, props: { ...thoughtElement.props, streaming: true } }
  const renderThought = f.renderer(thought)
  const collapsedThought = renderThought()
  assert.equal(collapsedThought.props.open, false)
  const thoughtTailNode = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-thought-preview')
  assert.equal(thoughtTailNode(collapsedThought).props.children, 'Private work detail', '正在想的那一步露出最新的一截')
  assert.equal(elements(collapsedThought).some((node) => node.props?.className === 'running-node'), true)
  assert.equal(
    elements(collapsedThought).some((node) => node.type === 'Markdown'),
    false,
  )
  thought.props.text += ' streamed tail'
  assert.equal(renderThought().props.open, false)
  assert.equal(thoughtTailNode(renderThought()).props.children, 'Private work detail streamed tail', '内容到了预览跟着往前走')
  collapsedThought.props.onOpenChange(true)
  assert.equal(thoughtTailNode(renderThought()), undefined, '展开后不重复预览')
  assert.equal(elements(renderThought()).find((node) => node.type === 'Markdown').props.text, 'Private work detail streamed tail')
  const tool = elements(expanded).find((node) => typeof node.type === 'function' && node.type.name === 'ToolStep')
  const renderTool = f.renderer(tool)
  const collapsedTool = renderTool()
  assert.equal(collapsedTool.props.open, false)
  assert.equal(
    elements(collapsedTool).some((node) => node.type === 'ToolDetails'),
    false,
  )
  collapsedTool.props.onOpenChange(true)
  assert.equal(
    elements(renderTool()).some((node) => node.type === 'ToolDetails' && node.props.call.output === 'Full output'),
    true,
  )
  trace.props.block = blocks.groupAssistantParts([...parts, { type: 'thought', text: 'More reasoning' }] as any, toolCalls)[1]
  trace.props.lastPartIndex = 3
  assert.equal(render().props.open, true)
  expanded.props.onOpenChange(false)
  trace.props.block = blocks.groupAssistantParts([...parts, { type: 'thought', text: 'More reasoning streamed tail' }] as any, toolCalls)[1]
  const manuallyClosed = render()
  assert.equal(manuallyClosed.props.open, false, 'streaming updates preserve a manual collapse')
  assert.equal(elements(manuallyClosed).some((node) => node.props?.className === 'running-node'), false, '当前阶段由回复末尾活动行展示')
  assert.equal(elements(manuallyClosed).filter((node) => node.type === 'ol').length, 0)
  manuallyClosed.props.onOpenChange(true)
  const proseParts = [...parts, { type: 'thought', text: 'More reasoning streamed tail' }, { type: 'text', text: 'I will now install dependencies.' }]
  const prose = f.assistant({ parts: proseParts, toolCalls, running: true, streaming: true })
  Object.assign(trace.props, elements(prose).find((node) => node.type === trace.type).props)
  assert.equal(
    elements(render()).some((node) => node.props?.className === 'running-node'),
    false,
  )
  assert.equal(render().props.open, false, 'new assistant text collapses the preceding process before the turn ends')

  const continued = f.assistant({
    parts: [...proseParts, { type: 'tool_call', toolCallId: 'install' }],
    toolCalls: { ...toolCalls, install: { id: 'install', name: 'Bash', title: 'Install dependencies', status: 'in_progress', input: { command: 'npm install' } } },
    running: true,
    streaming: true,
  })
  const traces = elements(continued).filter((node) => node.type === trace.type)
  assert.equal(traces.length, 2)
  assert.equal(traces[0].key, traceElement.key, 'the previous process keeps its component identity')
  Object.assign(trace.props, traces[0].props)
  assert.equal(render().props.open, false, 'the next process does not reopen the previous one')
  const nextTrace = { type: traces[1].type, props: { ...traces[1].props } }
  const renderNext = f.renderer(nextTrace)
  assert.equal(renderNext().props.open, true, 'the new process automatically shows its steps')
  nextTrace.props.running = false
  nextTrace.props.current = false
  assert.equal(elements(renderNext()).some((node) => node.props?.className === 'running-node'), false)
  const finished = renderNext()
  assert.equal(finished.props.open, false)
  assert.equal(elements(finished).filter((node) => node.type === 'ol').length, 0)
  finished.props.onOpenChange(true)
  assert.equal(renderNext().props.open, true, 'the completed process can still be reopened')
  nextTrace.props.running = true
  assert.equal(renderNext().props.open, true, 'a later turn preserves manual expansion of history')
  finished.props.onOpenChange(false)
  assert.equal(renderNext().props.open, false, 'a later turn does not reopen history')

  const history = f.assistant({ parts, toolCalls, running: true, streaming: false })
  const renderHistory = f.renderer(elements(history).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace'))
  assert.equal(renderHistory().props.open, false, 'historical steps start collapsed while another reply is running')
})

test('a running step is a static node on a highlighted row, and turns into a tick when it completes', () => {
  const f = fixture()
  const parts = [{ type: 'tool_call', toolCallId: 'done' }, { type: 'tool_call', toolCallId: 'run' }]
  const calls = (status: string) => ({
    done: { id: 'done', name: 'Read', title: 'Read notes', status: 'completed', input: { file_path: '/notes' } },
    run: { id: 'run', name: 'Bash', title: 'Run tests', status, input: { command: 'npm test' } },
  })
  const steps = (status: string, running = true) => {
    const tree = f.assistant({ parts, toolCalls: calls(status), running, streaming: running })
    const trace = elements(tree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
    const render = f.renderer(trace)
    let rendered = render()
    // 回合结束后执行过程默认收起，手动展开再看步骤
    if (!rendered.props.open) { rendered.props.onOpenChange(true); rendered = render() }
    return elements(rendered).filter((node) => typeof node.type === 'function' && node.type.name === 'ToolStep').map((step) => f.renderer(step)())
  }
  const marks = (step: any) => elements(step).filter((node) => node.props?.className === 'running-node').length
  const [finished, active] = steps('in_progress')
  // 正在跑的那一步：根节点带 data-active（样式据此铺浅底），标记是静态的空心节点，不转圈
  assert.equal(active.props['data-active'], true)
  assert.equal(marks(active), 1)
  assert.equal(elements(active).some((node) => node.type === 'Spinner'), false)
  assert.equal(finished.props['data-active'], undefined)
  assert.equal(marks(finished), 0)
  const [, completed] = steps('completed')
  assert.equal(completed.props['data-active'], undefined)
  assert.equal(marks(completed), 0)
  // 回合结束后还挂着 in_progress 的调用不再算进行中
  const [, stale] = steps('in_progress', false)
  assert.equal(stale.props['data-active'], undefined)
})

test('failed calls are marked on their own rows, not counted again in the trace heading', () => {
  const f = fixture()
  const parts = [{ type: 'tool_call', toolCallId: 'a' }, { type: 'tool_call', toolCallId: 'b' }]
  const toolCalls = {
    a: { id: 'a', name: 'TaskOutput', title: 'Task output', status: 'failed' },
    b: { id: 'b', name: 'TaskOutput', title: 'Task output', status: 'failed' },
  }
  const trace = elements(f.assistant({ parts, toolCalls, running: false, streaming: false })).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const heading = elements(f.renderer(trace)()).find((node) => node.props?.className === 'execution-summary')
  // 每一行自己有叹号，标题上再数一遍"N 次失败"只是噪音：模型重试几次很常见，最后成没成看正文
  assert.equal(JSON.stringify(heading.props.children).includes('executionFailures'), false)
  assert.equal(elements(heading).some((node) => node.props?.className === 'execution-failed'), false)
})

test('the batch summary takes the sub-heading slot from the call count, leaving the trace label fixed', () => {
  const f = fixture()
  const parts = [
    { type: 'tool_call', toolCallId: 'read' },
    { type: 'tool_call', toolCallId: 'grep' },
  ]
  const plain = { read: { id: 'read', name: 'Read', title: 'Read notes', status: 'completed' }, grep: { id: 'grep', name: 'Grep', title: 'Grep', status: 'completed' } }
  const row = (toolCalls: Record<string, unknown>) => {
    const block = blocks.groupAssistantParts(parts as any, toolCalls as any)[0]
    const traceElement = elements(f.assistant({ parts, toolCalls, running: false, streaming: false })).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
    const rendered = f.renderer({ type: traceElement.type, props: { ...traceElement.props, block } })()
    const pick = (className: string) => elements(rendered).find((node) => node.props?.className === className)
    return { label: pick('execution-summary-label'), count: pick('execution-summary-count'), detail: pick('execution-summary-detail') }
  }
  // 小结没到（或引擎生成失败、开关关掉）时维持原样：固定标签 + 调用次数
  const before = row(plain)
  assert.equal(before.label.props.children, 'session.executionProcess')
  assert.equal(before.count.props.children, 'session.executionCalls')
  assert.equal(before.detail, undefined)
  // 小结到了就占掉调用次数那个位置，标签不动；挂 title 供悬停看全文，超长由 CSS 省略
  const summarised = {
    read: { ...plain.read, summary: '检查了认证实现' },
    grep: { ...plain.grep, summary: '检查了认证实现' },
  }
  const after = row(summarised)
  assert.equal(after.label.props.children, 'session.executionProcess', '左边的标签是固定锚点，不随小结变')
  assert.equal(after.count, undefined, '小结顶掉了没信息量的调用次数')
  assert.equal(after.detail.props.children, '检查了认证实现')
  assert.equal(after.detail.props.title, '检查了认证实现')
})

test('a block with only thinking collapses to one layer: the heading becomes the thought label and the text inlines', () => {
  const f = fixture()
  const parts = [{ type: 'thought', text: '先看一眼工作区里有什么，再决定怎么搭工程。' }]
  const label = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary-label')
  const detail = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary-detail')
  const trigger = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary')

  // 执行中也默认收起：只留「正在思考」和最新预览，不在末尾重复运行节点；点开后正文内联，不套第二层折叠，也不重复显示首行预览
  const streamingTree = f.assistant({ parts, toolCalls: {}, running: true, streaming: true })
  const streamingTrace = elements(streamingTree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const renderStreaming = f.renderer({ type: streamingTrace.type, props: { ...streamingTrace.props } })
  const collapsedStreaming = renderStreaming()
  assert.equal(collapsedStreaming.props.open, false)
  assert.equal(label(collapsedStreaming).props.children, 'session.thought')
  assert.equal(trigger(collapsedStreaming).props.title, 'session.thoughtExpand')
  assert.equal(elements(collapsedStreaming).some((node) => node.props?.className === 'running-node'), false)
  assert.equal(elements(collapsedStreaming).some((node) => node.type === 'Markdown'), false)
  // 进行中收起时副标题位露出最新的一截：只写"正在思考"，长时间思考像是卡住了
  const preview = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-thought-preview')
  assert.equal(preview(collapsedStreaming).props.children, parts[0].text)
  collapsedStreaming.props.onOpenChange(true)
  const open = renderStreaming()
  assert.equal(preview(open), undefined, '展开后下面就是全文，不再重复')
  assert.equal(open.props.open, true)
  assert.equal(trigger(open).props.title, 'session.thoughtCollapse')
  assert.equal(elements(open).some((node) => typeof node.type === 'function' && node.type.name === 'ThoughtStep'), false, '纯思考不再套第二层折叠')
  assert.equal(elements(open).filter((node) => node.type === 'ol').length, 0, '一条思考不值得排成列表')
  assert.equal(detail(open), undefined, '思考不占副标题位')
  const markdown = elements(open).find((node) => node.type === 'Markdown')
  assert.equal(markdown.props.text, parts[0].text)
  assert.equal(markdown.props.className, 'execution-thought-text')

  // 结束收起：标题回到「思考过程」，副标题位放正文预览（换行折成一行）
  const doneTree = f.assistant({ parts, toolCalls: {}, running: false, streaming: false })
  const doneTrace = elements(doneTree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const closed = f.renderer({ type: doneTrace.type, props: { ...doneTrace.props } })()
  assert.equal(closed.props.open, false)
  assert.equal(label(closed).props.children, 'session.thought')
  assert.equal(trigger(closed).props.title, 'session.thoughtExpand')
  assert.equal(detail(closed), undefined, '收起时也不放预览：原始思考流截出的半句话没有信息量')
  assert.equal(preview(closed), undefined, '想完了就不再放最新一截')
  assert.equal(elements(closed).some((node) => node.type === 'Markdown'), false)

  // 同一个块长出工具后立刻回到执行过程形态——组件类型不变，所以不会重挂载丢掉展开状态
  const mixed = f.assistant({
    parts: [...parts, { type: 'tool_call', toolCallId: 'read' }],
    toolCalls: { read: { id: 'read', name: 'Read', title: 'Read notes', status: 'completed' } },
    running: false,
    streaming: false,
  })
  const mixedTrace = elements(mixed).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  assert.equal(mixedTrace.type, doneTrace.type, '仍是同一个组件，React 不会卸载重建')
  const grown = f.renderer({ type: mixedTrace.type, props: { ...mixedTrace.props, block: { ...mixedTrace.props.block }, } })()
  assert.equal(label(grown).props.children, 'session.executionProcess')
})
