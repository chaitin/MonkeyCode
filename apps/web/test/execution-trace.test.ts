import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as blocks from '../src/features/sessions/message-blocks.ts'
import * as presentation from '../src/entities/tool-call/presentation.ts'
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
    './CompactionNotice': { CompactionNotice: 'CompactionNotice' },
    './SubagentStep': { SubagentStep: 'SubagentStep' },
    '@/entities/image-preview/AttachmentImage': { AttachmentImage: 'AttachmentImage' },
    '@/entities/tool-call/presentation': presentation,
    '@/entities/tool-call/ToolDetails': { ToolDetails: 'ToolDetails' },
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
    elements(expanded).some((node) => node.type === 'Spinner'),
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
  assert.equal(elements(collapsedThought).some((node) => node.type === 'Spinner'), true)
  assert.equal(
    elements(collapsedThought).some((node) => node.type === 'Markdown'),
    false,
  )
  thought.props.text += ' streamed tail'
  assert.equal(renderThought().props.open, false)
  collapsedThought.props.onOpenChange(true)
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
  assert.equal(elements(manuallyClosed).some((node) => node.type === 'Spinner'), true)
  assert.equal(elements(manuallyClosed).filter((node) => node.type === 'ol').length, 0)
  manuallyClosed.props.onOpenChange(true)
  const proseParts = [...parts, { type: 'thought', text: 'More reasoning streamed tail' }, { type: 'text', text: 'I will now install dependencies.' }]
  const prose = f.assistant({ parts: proseParts, toolCalls, running: true, streaming: true })
  Object.assign(trace.props, elements(prose).find((node) => node.type === trace.type).props)
  assert.equal(
    elements(render()).some((node) => node.type === 'Spinner'),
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
  assert.equal(elements(renderNext()).some((node) => node.type === 'Spinner'), false)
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
