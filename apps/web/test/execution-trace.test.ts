import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as blocks from '../src/features/sessions/message-blocks.ts'
import * as presentation from '../src/features/sessions/tool-presentation.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/features/sessions/AssistantMessage.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText

function fixture() {
  let cells: unknown[] = []
  let cursor = 0
  const dependencies: Record<string, unknown> = {
    react: {
      useMemo: (compute: () => unknown) => compute(),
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
    './tool-presentation': presentation,
    './ToolDetails': { ToolDetails: 'ToolDetails' },
    './execution-trace.css': {},
  }
  const module = { exports: {} as any }
  new Function('require', 'exports', 'module', code)(
    (name: string) => {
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
        return component.type(component.props)
      }
    },
  }
}

function elements(node: any): any[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node?.props) return []
  return [node, ...elements(node.props.children)]
}

test('activity is collapsed while running, preserves expansion as steps arrive, and lazily reveals tool output', () => {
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
  const closed = render()
  assert.equal(closed.props.open, false)
  assert.equal(elements(closed).filter((node) => node.type === 'Markdown' || node.type === 'ol').length, 0)
  assert.equal(
    elements(closed).some((node) => node.type === 'Spinner'),
    true,
  )
  closed.props.onOpenChange(true)
  const expanded = render()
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
  trace.props.running = false
  trace.props.current = false
  assert.equal(
    elements(render()).some((node) => node.type === 'Spinner'),
    false,
  )
})
