/**
 * [INPUT]: 真实消息分组、工具摘要，以及隔离 Hook 状态的 AssistantMessage。
 * [OUTPUT]: 验证思考默认不展示内容、运行中与历史均可点击展开全文、工具活动保持展开、完成后折叠，以及程序步骤收到小结后才显示行内摘要、内层调用默认收起并可手动展开；文件与网址独立导航并保留来源和详情。
 * [POS]: 会话执行过程的组件回归，不连接运行时或执行工具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as blocks from '../src/features/sessions/message-blocks.ts'
import * as presentation from '../src/entities/tool-call/presentation.ts'
import * as generatedImage from '../src/features/sessions/generated-image.ts'
import { imageRowStep } from '../src/features/sessions/image-row.ts'
import * as generatedVideo from '../src/features/sessions/generated-video.ts'
// 被测模块经共享错误码模块依赖 protocol 包，直接用真实实现
import * as protocol from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/features/sessions/AssistantMessage.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText

function fixture(extra: Record<string, unknown> = {}) {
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
    './ActivityViewport': { ActivityViewport: 'ActivityViewport' },
    './generated-video': generatedVideo,
    './generated-image': { isImageGeneration: () => false, isPendingImageGeneration: () => false },
    './GeneratedVideo': { GeneratedVideo: 'GeneratedVideo', GeneratingVideo: 'GeneratingVideo' },
    './GeneratedImage': { GeneratedImage: 'GeneratedImage' },
    './GeneratedImageRow': { GeneratedImageRow: 'GeneratedImageRow' },
    './generation-copy': { useGenerationCopy: () => (_key: string, fallback: string) => fallback },
    './CompactionNotice': { CompactionNotice: 'CompactionNotice' },
    './ErrorNotice': { ErrorNotice: 'ErrorNotice' },
    './SubagentStep': { SubagentStep: 'SubagentStep' },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: 'AttachmentImage' },
    '@/entities/tool-call/presentation': presentation,
    '@/entities/tool-call/server-labels': { useServerLabels: () => new Map() },
    '@/entities/tool-call/ToolDetails': { ToolDetails: 'ToolDetails' },
    '@/entities/tool-call/ToolName': { ToolName: 'ToolName' },
    './execution-trace.css': {},
    ...extra,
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

test('program steps show an inline summary only after it arrives', () => {
  const f = fixture()
  const call = { id: 'program', name: 'ExecuteCode', title: 'ExecuteCode const result = search("tools")', status: 'in_progress', input: { code: 'text(search("tools"))' } }
  function renderProgram(update: { status?: string; summary?: string } = {}) {
    const tree = f.assistant({ parts: [{ type: 'tool_call', toolCallId: call.id }], toolCalls: { program: { ...call, ...update } }, running: true, streaming: true })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    return elements(f.renderer(step)())
  }
  const summary = (nodes: any[]) => nodes.find(node => node.props.className === 'execution-tool-summary')
  assert.equal(summary(renderProgram()), undefined)
  assert.equal(summary(renderProgram({ status: 'completed' })), undefined)
  assert.equal(summary(renderProgram({ status: 'completed', summary: '  ' })), undefined)
  const nodes = renderProgram({ status: 'completed', summary: '已检查工具配置' })
  assert.equal(summary(nodes).props.children, '已检查工具配置')
  assert.equal(summary(nodes).props['data-code'], undefined)
  assert.equal(nodes.find(node => node.type === 'CollapsibleTrigger').props.title, 'ExecuteCode · 已检查工具配置')
})

test('file and web summaries navigate independently of tool details and retain the source session', () => {
  const opened: unknown[] = []
  const f = fixture()
  function renderStep(call: Record<string, unknown>, callbacks = true) {
    const tree = f.assistant({
      sessionId: 'child-session', cwd: '/workspace',
      parts: [{ type: 'tool_call', toolCallId: 'step' }], toolCalls: { step: { id: 'step', status: 'completed', ...call } },
      running: true, streaming: true,
      ...(callbacks ? { onOpenWorkspaceFile: (...args: unknown[]) => opened.push(args), onOpenBrowser: (url: string) => opened.push(url) } : {}),
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const step = elements(f.renderer(trace)()).find(node => node.type?.name === 'ToolStep')
    return f.renderer(step)
  }
  const file = renderStep({ name: 'Read', input: { file_path: '/workspace/banner-assets/flag-cat.png' } })
  let nodes = elements(file())
  const link = nodes.find(node => node.props.className?.includes('execution-tool-link'))
  assert.equal(link.type, 'button')
  assert.equal(link.props.type, 'button')
  assert.equal(link.props.children, 'banner-assets/flag-cat.png')
  assert.equal(nodes.find(node => node.type === 'Collapsible').props.open, false)
  assert.equal(elements(nodes.find(node => node.type === 'CollapsibleTrigger')).includes(link), false, '导航按钮不能嵌套在详情按钮中')
  link.props.onClick()
  assert.deepEqual(opened.pop(), ['banner-assets/flag-cat.png', { origin: { sessionId: 'child-session', cwd: '/workspace' }, mode: 'preview' }])
  assert.equal(elements(file()).find(node => node.type === 'Collapsible').props.open, false, '打开预览不能顺带展开详情')
  nodes.find(node => node.type === 'Collapsible').props.onOpenChange(true)
  assert.ok(elements(file()).some(node => node.type === 'ToolDetails'))
  assert.equal(opened.length, 0, '展开详情不能触发导航')

  for (const name of ['WebFetch', 'browser_builtin_open', 'mcp__monkey_browser__browser_builtin_open', 'mcp__monkeyai_browser__browser_builtin_open']) {
    const web = renderStep({ name, input: { url: 'https://example.com/source' } })
    elements(web()).find(node => node.props.className?.includes('execution-tool-link')).props.onClick()
    assert.equal(opened.pop(), 'https://example.com/source')
  }
  for (const call of [
    { name: 'Read', input: { file_path: '/outside/private.png' } },
    { name: 'Read', input: { file_path: '../private.png' } },
    { name: 'WebFetch', input: { url: 'javascript:alert(1)' } },
    { name: 'Grep', input: { pattern: 'cat.png' } },
  ]) assert.equal(elements(renderStep(call)()).some(node => node.props.className?.includes('execution-tool-link')), false)
  assert.equal(elements(renderStep({ name: 'Read', input: { file_path: 'cat.png' } }, false)()).some(node => node.props.className?.includes('execution-tool-link')), false)
})

test('program calls keep nested tools collapsed until explicitly opened', () => {
  const f = fixture()
  const toolCalls = {
    program: { id: 'program', name: 'ExecuteCode', status: 'in_progress' },
    child: { id: 'child', name: 'Read', status: 'completed', parentToolCallId: 'program' },
    second: { id: 'second', name: 'ExecuteCode', status: 'in_progress' },
    other: { id: 'other', name: 'Grep', status: 'in_progress', parentToolCallId: 'second' },
    plain: { id: 'plain', name: 'Bash', status: 'completed' },
    orphan: { id: 'orphan', name: 'Read', status: 'completed', parentToolCallId: 'missing' },
  }
  const parts = Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId }))
  const tree = f.assistant({ parts, toolCalls, running: true, streaming: true })
  const traceElement = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
  const trace = { type: traceElement.type, props: { ...traceElement.props } }
  const render = f.renderer(trace)
  const steps = () => elements(render()).filter(node => node.type?.name === 'ToolStep')
  const ids = () => steps().map(node => node.props.call.id)
  const program = () => steps().find(node => node.props.call.id === 'program')
  assert.deepEqual(ids(), ['program', 'second', 'plain', 'orphan'])
  const collapsed = f.renderer(program())()
  assert.equal(collapsed.props.open, false)
  assert.equal(elements(collapsed).find(node => node.type === 'CollapsibleTrigger').props.disabled, false, '没有详情但有内层调用时仍可展开')
  collapsed.props.onOpenChange(true)
  assert.deepEqual(ids(), ['program', 'child', 'second', 'plain', 'orphan'])
  assert.equal(f.renderer(program())().props.open, true)
  trace.props.block.steps.push({ index: parts.length, part: { type: 'tool_call', toolCallId: 'late' } })
  trace.props.toolCalls = { ...toolCalls, late: { id: 'late', name: 'Glob', status: 'in_progress', parentToolCallId: 'second' } }
  assert.equal(ids().includes('late'), false, '流式追加调用不自动展开另一程序')
  f.renderer(program())().props.onOpenChange(false)
  assert.deepEqual(ids(), ['program', 'second', 'plain', 'orphan'])
  trace.props.running = false
  trace.props.current = false
  render()
  render().props.onOpenChange(true)
  assert.deepEqual(ids(), ['program', 'second', 'plain', 'orphan'], '展开历史执行过程也不会自动展开程序')
  f.renderer(program())().props.onOpenChange(true)
  assert.equal(ids().includes('child'), true, '历史程序仍可手动展开')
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

test('an image row pages one picture at a time and stops at either end', () => {
  assert.equal(imageRowStep(0, [0, 280, 560], 1), 280)
  assert.equal(imageRowStep(270, [0, 280, 560], 1), 560)
  assert.equal(imageRowStep(560, [0, 280, 560], 1), undefined)
  assert.equal(imageRowStep(560, [0, 280, 560], -1), 280)
  assert.equal(imageRowStep(0, [0, 280], -1), undefined)
  assert.equal(imageRowStep(0, [], 1), undefined)
  assert.equal(imageRowStep(Number.NaN, [0], 1), undefined)
})

test('generated images stay with the generation step and do not sink below later reply text', () => {
  const f = fixture({ './generated-image': generatedImage })
  const first = { id: 'one', name: 'media_generate_image', title: '生成图片', status: 'completed', output: JSON.stringify({ source_path: '.monkeyai/media/generated/one.png', mime_type: 'image/png' }) }
  const second = { id: 'two', name: 'media_edit_image', title: '改图', status: 'completed', output: JSON.stringify({ source_path: '.monkeyai/media/generated/two.png', mime_type: 'image/png' }) }
  const tree = f.assistant({
    sessionId: 'source',
    parts: [
      { type: 'text', text: '先说明' },
      { type: 'tool_call', toolCallId: 'one' },
      { type: 'text', text: '这张之后还有话' },
      { type: 'tool_call', toolCallId: 'two' },
      { type: 'tool_call', toolCallId: 'two' },
      { type: 'text', text: '最后一句' },
    ],
    toolCalls: { one: first, two: second },
    running: false,
    streaming: false,
  })
  const order = elements(tree.props.children).flatMap(node => node.type === 'Markdown' ? [node.props.text] : node.type === 'GeneratedImage' ? [node.props.call.id] : node.type?.name === 'ExecutionTrace' ? ['trace'] : [])
  assert.deepEqual(order, ['先说明', 'trace', 'one', '这张之后还有话', 'trace', 'two', '最后一句'])
  const rows = elements(tree).filter(node => node.type === 'GeneratedImageRow')
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map(row => elements(row.props.children).filter(node => node.type === 'GeneratedImage').map(node => node.props.call.id)), [['one'], ['two']])
  const sideBySide = f.assistant({ sessionId: 'source', parts: [{ type: 'tool_call', toolCallId: 'one' }, { type: 'tool_call', toolCallId: 'two' }], toolCalls: { one: first, two: second }, running: false, streaming: false })
  const shared = elements(sideBySide).filter(node => node.type === 'GeneratedImageRow')
  assert.equal(shared.length, 1)
  assert.deepEqual(elements(shared[0].props.children).filter(node => node.type === 'GeneratedImage').map(node => node.props.call.id), ['one', 'two'])
  assert.equal(elements(tree).find(node => node.type === 'GeneratedImage' && node.props.call.id === 'one').props.sessionId, 'source')
  const design = f.assistant({ sessionId: 'source', inlineGeneratedImages: false, parts: [{ type: 'tool_call', toolCallId: 'one' }], toolCalls: { one: first }, running: false, streaming: false })
  assert.equal(elements(design).some(node => node.type === 'GeneratedImage'), false)
  const pending = { ...first, id: 'pending', status: 'in_progress', output: undefined }
  const waiting = f.assistant({ sessionId: 'source', inlineGeneratedImages: false, parts: [{ type: 'text', text: '等待' }, { type: 'tool_call', toolCallId: 'pending' }, { type: 'text', text: '还没好' }], toolCalls: { pending }, running: true, streaming: true })
  const waitingOrder = elements(waiting.props.children).flatMap(node => node.type === 'Markdown' ? [node.props.text] : node.type === 'GeneratedImage' ? ['image'] : [])
  assert.deepEqual(waitingOrder, ['等待', 'image', '还没好'])
})

test('live tools stay open while thoughts require explicit expansion, and the trace collapses when activity ends', () => {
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
  const liveThought = renderThought()
  assert.equal(liveThought.props.open, false)
  assert.equal(elements(liveThought).some((node) => node.props?.className === 'running-node'), true)
  assert.equal(elements(liveThought).some((node) => node.type === 'Markdown'), false)
  assert.equal(elements(liveThought).some(node => node.props?.className === 'execution-thought-preview'), false)
  assert.equal(JSON.stringify(liveThought).includes('Private work detail'), false, '折叠时不展示思考内容，包括悬停提示')
  assert.equal(elements(liveThought).find(node => node.type === 'CollapsibleTrigger').props.title, 'session.thoughtExpand')
  thought.props.text += ' streamed tail'
  assert.equal(renderThought().props.open, false)
  assert.equal(JSON.stringify(renderThought()).includes('Private work detail'), false, '追加思考不自动显示内容')
  liveThought.props.onOpenChange(true)
  assert.equal(renderThought().props.open, true, '运行中也可手动展开思考')
  assert.equal(elements(renderThought()).find(node => node.type === 'Markdown').props.text, 'Private work detail streamed tail')
  assert.equal(elements(renderThought()).find(node => node.type === 'Markdown').props.streaming, true)
  thought.props.text += ' latest detail'
  assert.equal(elements(renderThought()).find(node => node.type === 'Markdown').props.text, thought.props.text, '展开后继续更新全文')
  renderThought().props.onOpenChange(false)
  assert.equal(elements(renderThought()).some(node => node.type === 'Markdown'), false)
  thought.props.streaming = false
  assert.equal(renderThought().props.open, false, '历史混合记录中的思考仍默认收起')
  renderThought().props.onOpenChange(true)
  assert.equal(elements(renderThought()).find(node => node.type === 'Markdown').props.text, thought.props.text)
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
  const stillOpen = render()
  assert.equal(stillOpen.props.open, true, '活动中始终展开，不允许意外隐藏进度')
  assert.equal(stillOpen.props['aria-busy'], true)
  assert.equal(elements(stillOpen).find(node => node.props?.className === 'execution-summary').props.role, 'status')
  assert.equal(elements(stillOpen).filter((node) => node.type === 'ol').length, 1)
  assert.equal(elements(stillOpen).find(node => node.type === 'ActivityViewport').props.active, true)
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

test('mixed thought steps expand independently in live activity and history', () => {
  for (const running of [true, false]) {
    const f = fixture()
    const parts = [
      { type: 'thought', text: 'First thought detail' },
      { type: 'tool_call', toolCallId: 'read' },
      { type: 'thought', text: 'Second thought detail' },
    ]
    const tree = f.assistant({
      parts, running, streaming: running,
      toolCalls: { read: { id: 'read', name: 'Read', status: 'completed' } },
    })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const renderTrace = f.renderer(trace)
    if (!running) { renderTrace(); renderTrace().props.onOpenChange(true) }
    const steps = elements(renderTrace()).filter(node => node.type?.name === 'ThoughtStep')
    assert.equal(steps.length, 2)
    const first = f.renderer(steps[0])
    const second = f.renderer(steps[1])
    assert.equal(first().props.open, false)
    assert.equal(second().props.open, false)
    assert.equal(elements(first()).some(node => node.type === 'Markdown'), false)
    assert.equal(elements(second()).some(node => node.type === 'Markdown'), false)
    first().props.onOpenChange(true)
    assert.equal(elements(first()).find(node => node.type === 'Markdown').props.text, parts[0].text)
    assert.equal(second().props.open, false, '展开一条思考不会顺带展开其他思考')
    second().props.onOpenChange(true)
    assert.equal(elements(second()).find(node => node.type === 'Markdown').props.text, parts[2].text)
    first().props.onOpenChange(false)
    assert.equal(elements(first()).some(node => node.type === 'Markdown'), false)
    assert.equal(second().props.open, true, '收起一条思考不会影响其他思考')
  }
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
  assert.equal(before.label.props.children.props.children, 'session.executionProcess')
  assert.equal(before.count.props.children, 'session.executionCalls')
  assert.equal(before.detail, undefined)
  // 小结到了就占掉调用次数那个位置，标签不动；挂 title 供悬停看全文，超长由 CSS 省略
  const summarised = {
    read: { ...plain.read, summary: '检查了认证实现' },
    grep: { ...plain.grep, summary: '检查了认证实现' },
  }
  const after = row(summarised)
  assert.equal(after.label.props.children.props.children, 'session.executionProcess', '左边的标签是固定锚点，不随小结变')
  assert.equal(after.count, undefined, '小结顶掉了没信息量的调用次数')
  assert.equal(after.detail.props.children, '检查了认证实现')
  assert.equal(after.detail.props.title, '检查了认证实现')
})

test('pure thinking hides content until clicked during streaming and in history', () => {
  const f = fixture()
  const parts = [{ type: 'thought', text: '先看一眼工作区里有什么，再决定怎么搭工程。' }]
  const label = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary-label')
  const detail = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary-detail')
  const trigger = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary')

  // 活动中也只显示标签，不挂载预览、全文或滚动视口。
  const streamingTree = f.assistant({ parts, toolCalls: {}, running: true, streaming: true })
  const streamingTrace = elements(streamingTree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const liveTrace = { type: streamingTrace.type, props: { ...streamingTrace.props } }
  const renderStreaming = f.renderer(liveTrace)
  const open = renderStreaming()
  assert.equal(open.props.open, false)
  assert.equal(open.props['aria-busy'], true)
  assert.equal(label(open).props.children.props.children, 'session.thought')
  assert.equal(trigger(open).type, 'CollapsibleTrigger')
  assert.equal(trigger(open).props.title, 'session.thoughtExpand')
  assert.equal(elements(open).some((node) => typeof node.type === 'function' && node.type.name === 'ThoughtStep'), false, '纯思考不再套第二层折叠')
  assert.equal(elements(open).filter((node) => node.type === 'ol').length, 0)
  assert.equal(detail(open), undefined)
  assert.equal(elements(open).some(node => node.type === 'Markdown' || node.type === 'ActivityViewport'), false)
  const preview = (tree: any) => elements(tree).find(node => node.props?.className === 'execution-thought-preview')
  assert.equal(preview(open), undefined)
  assert.equal(JSON.stringify(open).includes(parts[0].text), false)
  const fullText = parts[0].text + '\n\n**后续思考**：' + '检查顺序与边界。'.repeat(50) + '最新结论。'
  liveTrace.props.block = blocks.groupAssistantParts([{ type: 'thought', text: fullText }], {})[0]
  assert.equal(preview(renderStreaming()), undefined)
  assert.equal(elements(renderStreaming()).some(node => node.type === 'Markdown'), false, '追加内容不自动展开')
  open.props.onOpenChange(true)
  const liveOpen = renderStreaming()
  assert.equal(liveOpen.props.open, true, '运行中可点击展开全文')
  assert.equal(elements(liveOpen).find(node => node.type === 'Markdown').props.text, fullText)
  assert.equal(elements(liveOpen).find(node => node.type === 'Markdown').props.streaming, true)
  const latestText = fullText + '\n继续核对实现。'
  liveTrace.props.block = blocks.groupAssistantParts([{ type: 'thought', text: latestText }], {})[0]
  assert.equal(elements(renderStreaming()).find(node => node.type === 'Markdown').props.text, latestText)
  liveOpen.props.onOpenChange(false)
  assert.equal(renderStreaming().props.open, false)
  assert.equal(elements(renderStreaming()).some(node => node.type === 'Markdown' || node.type === 'ActivityViewport'), false)
  renderStreaming().props.onOpenChange(true)
  assert.equal(renderStreaming().props.open, true)
  liveTrace.props.running = false
  liveTrace.props.current = false
  renderStreaming()
  const stopped = renderStreaming()
  assert.equal(stopped.props.open, false, '结束后重新收起用户已展开的实时思考')
  assert.equal(preview(stopped), undefined)
  stopped.props.onOpenChange(true)
  const history = renderStreaming()
  assert.equal(history.props.open, true)
  assert.equal(elements(history).find(node => node.type === 'Markdown').props.text, latestText)

  // 结束后收起，预览不再保留。
  const doneTree = f.assistant({ parts, toolCalls: {}, running: false, streaming: false })
  const doneTrace = elements(doneTree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const closed = f.renderer({ type: doneTrace.type, props: { ...doneTrace.props } })()
  assert.equal(closed.props.open, false)
  assert.equal(label(closed).props.children.props.children, 'session.thought')
  assert.equal(trigger(closed).props.title, 'session.thoughtExpand')
  assert.equal(detail(closed), undefined, '收起时也不放预览：原始思考流截出的半句话没有信息量')
  assert.equal(elements(closed).some(node => node.type === 'ActivityViewport'), false, '完成后卸载视口，折叠内容不参与键盘导航')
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
  assert.equal(label(grown).props.children.props.children, 'session.executionProcess')
})
