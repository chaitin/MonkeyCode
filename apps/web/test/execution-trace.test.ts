/**
 * [INPUT]: 真实消息分组、工具摘要，以及隔离 Hook 状态的 AssistantMessage。
 * [OUTPUT]: 验证用途进度、实时日志默认收起与手动展开、历史思考、内层工具按事件顺序去重展示与计数、跨段原始详情可取回，以及调用失败不刷屏、错误详情按需查看。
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
import * as thoughtPreview from '../src/features/sessions/thought-preview.ts'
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
    './thought-preview': thoughtPreview,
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

function expandTrace(f: ReturnType<typeof fixture>, trace: any) {
  const render = f.renderer(trace)
  render().props.onOpenChange(true)
  return render()
}

test('inner tool rows show compact actions while retaining the correct parent program in details', () => {
  const f = fixture()
  const input = { file_path: 'README.md', offset: 0, limit: 20 }
  const toolCalls = {
    first: { id: 'first', name: 'ExecuteCode', title: 'ExecuteCode', status: 'in_progress' },
    second: { id: 'second', name: 'ExecuteCode', title: 'ExecuteCode', status: 'in_progress' },
    read: { id: 'read', name: 'Read', title: 'Read README.md', status: 'in_progress', parentToolCallId: 'first', input },
    grep: { id: 'grep', name: 'Grep', title: 'Grep', status: 'completed', parentToolCallId: 'second', input: { pattern: 'test' } },
  }
  const parts = ['first', 'second', 'grep', 'read'].map(toolCallId => ({ type: 'tool_call', toolCallId }))
  const tree = f.assistant({ parts, toolCalls, running: true, streaming: true })
  const trace = elements(tree).find(node => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const rendered = expandTrace(f, trace)
  const list = elements(rendered).find(node => node.type === 'ol')
  assert.equal(list.props.children.length, 2)
  for (const [index, id] of ['grep', 'read'].entries()) {
    const item = list.props.children[index]
    assert.equal(item.props['data-program-id'], index === 0 ? 'second' : 'first')
    const child = elements(item).find(node => typeof node.type === 'function' && node.type.name === 'ToolStep')
    assert.equal(child.props.parentProgram.id, index === 0 ? 'second' : 'first')
    assert.equal(child.props.call.id, id)
    assert.equal(elements(item).some(node => node.type === 'SubagentStep'), false)
    if (id !== 'read') continue
    const renderRead = f.renderer(child)
    const read = renderRead()
    assert.equal(elements(read).some(node => node.type === 'ToolName' || node.type === 'code'), false)
    assert.equal(elements(read).find(node => node.props.className === 'execution-tool-name').props.children, 'tools.actions.read')
    assert.equal(elements(read).find(node => node.props.className === 'execution-tool-summary').props.children, 'README.md')
    assert.equal(elements(read).find(node => node.type === 'CollapsibleTrigger').props.title, 'Read · README.md')
    read.props.onOpenChange(true)
    const details = elements(renderRead()).find(node => node.type === 'ToolDetails')
    assert.deepEqual(details.props.call.input, input)
    assert.equal(details.props.parentProgram.id, 'first')
  }
})

test('a successful write appears once, counts once, and keeps its content out of the default row', () => {
  const f = fixture({ 'react-i18next': { useTranslation: () => ({ t: (key: string, options?: { count: number }) => key === 'session.executionCalls' ? String(options?.count) : key }) } })
  const toolCalls = {
    code: { id: 'code', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', input: { code: 'program-body' }, output: JSON.stringify({ output: 'Created note.txt' }) },
    write: { id: 'write', name: 'Write', title: 'Write note.txt', status: 'completed', parentToolCallId: 'code', input: { file_path: 'note.txt', content: 'file-content' }, output: 'Created note.txt' },
  }
  const tree = f.assistant({ parts: ['code', 'write'].map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls, running: true, streaming: true })
  const trace = elements(tree).find(node => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const visible = elements(expandTrace(f, trace))
  assert.equal(visible.find(node => node.props.className === 'execution-summary-count').props.children, '1')
  const rows = visible.filter(node => typeof node.type === 'function' && node.type.name === 'ToolStep')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].props.call.id, 'write')
  const row = elements(f.renderer(rows[0])())
  assert.equal(row.some(node => node.type === 'ToolDetails'), false)
  assert.equal(row.find(node => node.props.className === 'execution-tool-summary').props.children, 'note.txt')
})

test('program failures keep a separate collapsed record without changing successful inner tools', () => {
  const f = fixture()
  const code = { id: 'code', name: 'ExecuteCode', title: 'ExecuteCode', status: 'failed', output: JSON.stringify({ output: 'Created note.txt', error: 'ReferenceError: missing is not defined' }) }
  const write = { id: 'write', name: 'Write', title: 'Write', status: 'completed', parentToolCallId: 'code' }
  const tree = f.assistant({ parts: ['code', 'write'].map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls: { code, write }, running: false, streaming: false })
  const trace = elements(tree).find(node => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const render = f.renderer(trace)
  const collapsed = render()
  assert.equal(collapsed.props.open, false)
  assert.equal(elements(collapsed).some(node => node.props.role === 'alert' || node.type === 'pre'), false)
  collapsed.props.onOpenChange(true)
  const rows = elements(render()).filter(node => typeof node.type === 'function' && node.type.name === 'ToolStep')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].props.call, code)
  assert.equal(rows[1].props.call.status, 'completed')
  assert.equal(rows[1].props.parentProgram, code)
  const renderWrite = f.renderer(rows[1])
  renderWrite().props.onOpenChange(true)
  const details = elements(renderWrite()).find(node => node.type === 'ToolDetails')
  assert.equal(details.props.parentProgram.output, code.output)
})

test('repeated program failures stay in their records instead of adding banners to the conversation', () => {
  const f = fixture()
  const toolCalls = {
    first: { id: 'first', name: 'ExecuteCode', title: 'ExecuteCode', status: 'failed', output: JSON.stringify({ output: '', error: 'First failure' }) },
    second: { id: 'second', name: 'ExecuteCode', title: 'ExecuteCode', status: 'failed', output: JSON.stringify({ output: '', error: 'Second failure' }) },
    third: { id: 'third', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', output: JSON.stringify({ output: 'done' }) },
  }
  const tree = f.assistant({ parts: Object.keys(toolCalls).map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls, running: false, streaming: false })
  const trace = elements(tree).find(node => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const render = f.renderer(trace)
  const collapsed = render()
  assert.equal(elements(collapsed).some(node => node.props.role === 'alert' || node.type === 'pre'), false)
  collapsed.props.onOpenChange(true)
  const expanded = render()
  assert.equal(elements(expanded).some(node => node.props.role === 'alert'), false)
  const rows = elements(expanded).filter(node => typeof node.type === 'function' && node.type.name === 'ToolStep')
  assert.deepEqual(rows.map(node => node.props.call.output), Object.values(toolCalls).map(call => call.output))
})

test('a program result ledger never creates steps missing from history', () => {
  const f = fixture()
  const call = { id: 'code', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', output: JSON.stringify({ output: '', tool_calls: [{ id: 'inner', name: 'Read', status: 'completed' }] }) }
  const tree = f.assistant({ parts: [{ type: 'tool_call', toolCallId: 'code' }], toolCalls: { code: call }, running: false, streaming: false })
  const trace = elements(tree).find(node => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const render = f.renderer(trace)
  render().props.onOpenChange(true)
  const visible = elements(render())
  assert.equal(visible.filter(node => typeof node.type === 'function' && node.type.name === 'ToolStep').length, 1)
  assert.equal(visible.some(node => node.props.className === 'execution-steps execution-inner-steps'), false)
})

test('live and reopened history show each real call once without merging separate calls of the same tool', () => {
  const toolCalls = {
    program: { id: 'program', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed' },
    one: { id: 'one', name: 'Read', title: 'Read', status: 'completed', parentToolCallId: 'program', input: { file_path: 'README.md' } },
    two: { id: 'two', name: 'Read', title: 'Read', status: 'completed', parentToolCallId: 'program', input: { file_path: 'README.md', offset: 20 } },
  }
  for (const running of [true, false]) {
    const f = fixture()
    const tree = f.assistant({ parts: ['program', 'one', 'one', 'two', 'two'].map(toolCallId => ({ type: 'tool_call', toolCallId })), toolCalls, running, streaming: running })
    const trace = elements(tree).find(node => node.type?.name === 'ExecutionTrace')
    const rows = elements(expandTrace(f, trace)).filter(node => node.type?.name === 'ToolStep')
    assert.deepEqual(rows.map(row => row.props.call.id), ['one', 'two'])
    assert.deepEqual(rows.map(row => row.props.call.input), [toolCalls.one.input, toolCalls.two.input])
  }
})

test('inner tools retain parent details across intervening reply text', () => {
  const f = fixture()
  const program = { id: 'program', name: 'ExecuteCode', title: 'ExecuteCode', status: 'completed', input: { code: 'private source' } }
  const read = { id: 'read', name: 'Read', title: 'Read', status: 'completed', parentToolCallId: 'program', input: { file_path: 'README.md', limit: 20 }, output: 'contents' }
  const tree = f.assistant({ parts: [{ type: 'tool_call', toolCallId: 'program' }, { type: 'text', text: 'Explanation' }, { type: 'tool_call', toolCallId: 'read' }], toolCalls: { program, read }, running: false, streaming: false })
  const traces = elements(tree).filter(node => node.type?.name === 'ExecutionTrace')
  const row = elements(expandTrace(f, traces[1])).find(node => node.type?.name === 'ToolStep')
  assert.equal(row.props.parentProgram, program)
  assert.equal(row.props.call, read)
})

test('old program titles never leak JavaScript into the compact row', () => {
  const call = { id: 'program', name: 'ExecuteCode', title: 'ExecuteCode text(await tools.Read({file_path: "secret"}))', status: 'failed', input: { code: 'private source' } }
  assert.equal(presentation.describeTool(call).summary, '')
  assert.equal(presentation.describeTool(call).fullSummary, '')
})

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

test('live activity starts collapsed, preserves manual disclosure while streaming, and collapses when answering or stopped', () => {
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
  const collapsed = render()
  assert.equal(collapsed.props.open, false)
  assert.equal(elements(collapsed).some(node => node.type === 'ActivityViewport'), false)
  collapsed.props.onOpenChange(true)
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
  assert.equal(elements(liveThought).find(node => node.props?.className === 'execution-thought-preview').props.children.props.children, 'Private work detail')
  thought.props.text += ' streamed tail'
  assert.equal(renderThought().props.open, false)
  assert.equal(elements(renderThought()).find(node => node.props?.className === 'execution-thought-preview').props.children.props.children, 'Private work detail streamed tail')
  assert.equal(elements(renderThought()).some(node => node.type === 'CollapsibleTrigger'), false, '实时思考不套可收起的第二层标题')
  thought.props.live = false
  assert.equal(renderThought().props.open, false, '历史混合记录中的思考可独立展开')
  liveThought.props.onOpenChange(true)
  assert.equal(renderThought().props.open, true)
  assert.equal(elements(renderThought()).find(node => node.type === 'Markdown').props.text, 'Private work detail streamed tail')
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
  assert.equal(stillOpen.props.open, false, '用户收起后追加事件不能再次展开')
  assert.equal(stillOpen.props['aria-busy'], true)
  assert.equal(elements(stillOpen).find(node => node.props?.className === 'execution-summary').type, 'CollapsibleTrigger')
  assert.equal(elements(stillOpen).filter((node) => node.type === 'ol').length, 0)
  stillOpen.props.onOpenChange(true)
  assert.equal(elements(render()).find(node => node.type === 'ActivityViewport').props.active, true)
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
  assert.equal(renderNext().props.open, false, 'a new process waits for an explicit click')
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

test('the collapsed heading states the actual purpose instead of a generic label and call count', () => {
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
  const before = row(plain)
  assert.equal(before.label.props.children.props.children, 'tools.actions.grep')
  assert.equal(before.count, undefined)
  assert.equal(before.detail, undefined)
  const summarised = {
    read: { ...plain.read, summary: '检查了认证实现' },
    grep: { ...plain.grep, summary: '检查了认证实现' },
  }
  const after = row(summarised)
  assert.equal(after.label.props.children.props.children, '检查了认证实现')
  assert.equal(after.count, undefined, '小结顶掉了没信息量的调用次数')
  assert.equal(after.detail, undefined)
  assert.equal(after.label.props.title, '检查了认证实现')
})

test('pure thinking refreshes one preview line and preserves complete reasoning for history', () => {
  const f = fixture()
  const parts = [{ type: 'thought', text: '先看一眼工作区里有什么，再决定怎么搭工程。' }]
  const label = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary-label')
  const detail = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary-detail')
  const trigger = (tree: any) => elements(tree).find((node) => node.props?.className === 'execution-summary')

  // 活动中只在标题行刷新末尾预览，不挂载全文或滚动视口。
  const streamingTree = f.assistant({ parts, toolCalls: {}, running: true, streaming: true })
  const streamingTrace = elements(streamingTree).find((node) => typeof node.type === 'function' && node.type.name === 'ExecutionTrace')
  const liveTrace = { type: streamingTrace.type, props: { ...streamingTrace.props } }
  const renderStreaming = f.renderer(liveTrace)
  const open = renderStreaming()
  assert.equal(open.props.open, false)
  assert.equal(open.props['aria-busy'], true)
  assert.equal(label(open).props.children.props.children, 'session.thought')
  assert.equal(trigger(open).props.role, 'status')
  assert.equal(elements(open).some((node) => typeof node.type === 'function' && node.type.name === 'ThoughtStep'), false, '纯思考不再套第二层折叠')
  assert.equal(elements(open).filter((node) => node.type === 'ol').length, 0)
  assert.equal(detail(open), undefined)
  assert.equal(elements(open).some(node => node.type === 'Markdown' || node.type === 'ActivityViewport'), false)
  const preview = (tree: any) => elements(tree).find(node => node.props?.className === 'execution-thought-preview')
  assert.equal(preview(open).props.children.props.children, parts[0].text)
  const fullText = parts[0].text + '\n\n**后续思考**：' + '检查顺序与边界。'.repeat(50) + '最新结论。'
  liveTrace.props.block = blocks.groupAssistantParts([{ type: 'thought', text: fullText }], {})[0]
  assert.equal(preview(renderStreaming()).props.children.props.children, thoughtPreview.thoughtTail(fullText))
  open.props.onOpenChange(true)
  assert.equal(renderStreaming().props.open, false, '运行中不展开思考全文')
  liveTrace.props.running = false
  liveTrace.props.current = false
  const stopped = renderStreaming()
  assert.equal(stopped.props.open, false)
  assert.equal(preview(stopped), undefined)
  stopped.props.onOpenChange(true)
  const history = renderStreaming()
  assert.equal(history.props.open, true)
  assert.equal(elements(history).find(node => node.type === 'Markdown').props.text, fullText)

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
  assert.equal(label(grown).props.children.props.children, 'tools.actions.read notes')
})
