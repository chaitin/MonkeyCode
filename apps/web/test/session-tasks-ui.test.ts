import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, act } from 'react'
import type { SessionTask } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

// 页头的子代理列表和执行过程里的 Agent 步骤：都从父会话的任务记录取状态，子代理的过程从子会话视图取。

const process: SessionTask = { id: 'proc-1', type: 'process', status: 'running', subject: 'build docs', command: 'make docs', background: true, toolCallId: 'tc-bash', startedAt: Date.now() - 5000 }
const agent: SessionTask = { id: 'tc-agent', type: 'agent', status: 'completed', subject: '查找引用', agentType: 'explore', agentId: 'agent-1', sessionId: 'child', background: false, toolCallId: 'tc-agent', startedAt: 1000, finishedAt: 81_000 }

test('the task list groups running and finished work, opens sub-agent transcripts, stops commands and shows their live output', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const opened: string[] = []
  const stopped: SessionTask[] = []
  const reads: string[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/shared/notify-error': { notifyError: () => {} },
  })
  const { TaskList, formatDuration } = loader.load(loader.source('entities/session-task/TaskList.tsx'))
  assert.equal(formatDuration(4200), '4s')
  assert.equal(formatDuration(80_000), '1m 20s')
  assert.equal(formatDuration(2 * 3_600_000 + 5 * 60_000), '2h 5m')
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (tasks: SessionTask[]) => act(async () => root.render(createElement(TaskList, {
    tasks, active: true,
    onOpenAgent: (id: string) => opened.push(id),
    onStop: async (task: SessionTask) => { stopped.push(task) },
    loadOutput: async (id: string) => { reads.push(id); return 'partial output' },
  })))
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find((node) => node.textContent?.trim() === label)
    assert.ok(button, label)
    await act(async () => { button.click() })
  }
  await render([])
  assert.equal(container.textContent, 'tasks.empty')
  await render([process, agent])
  const groups = [...container.querySelectorAll('.task-list-group')].map((node) => [node.getAttribute('aria-label'), [...node.querySelectorAll('.task-list-subject')].map((row) => row.textContent)])
  assert.deepEqual(groups, [['tasks.running', ['build docs']], ['tasks.finished', ['查找引用']]])
  assert.equal(container.querySelector('.task-list-item[data-type="agent"] .task-list-meta')?.textContent, 'tasks.agenttasks.status.completed1m 20s')
  await click('tasks.open')
  assert.deepEqual(opened, ['child'])
  await click('tasks.output')
  assert.deepEqual(reads, ['proc-1'])
  assert.equal(container.querySelector('.task-list-output')?.textContent, 'partial output')
  await click('tasks.stop')
  assert.equal(stopped[0]?.id, 'proc-1')
  await render([{ ...process, status: 'stopped', finishedAt: process.startedAt + 6000, exitCode: -1 }])
  assert.equal(container.querySelector('.task-list-status')?.textContent, 'tasks.status.stopped')
  assert.ok(container.textContent?.includes('tasks.exitCode'))
  assert.equal([...container.querySelectorAll('button')].some((node) => node.textContent?.trim() === 'tasks.stop'), false, 'finished tasks cannot be stopped')
  await render([{ ...agent, status: 'running', background: true, subject: 'Follow-up', startedAt: Date.now(), finishedAt: undefined }])
  assert.equal(container.querySelector('.task-list-group')?.getAttribute('aria-label'), 'tasks.running')
  assert.equal(container.querySelector('.task-list-subject')?.textContent, 'Follow-up')
  assert.equal(container.querySelector('.task-list-status')?.textContent, 'tasks.status.running')
  await click('tasks.stop')
  assert.equal(stopped.at(-1)?.sessionId, 'child', 'the reopened task still targets its original child session')
})

test('a resumed background agent is visible in the composer even when an old plan remains', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const shown: string[] = []
  const view = {
    id: 's', cwd: '/w', status: 'idle', mode: 'auto',
    tasks: [{ ...agent, background: true, status: 'running', startedAt: Date.now(), finishedAt: undefined }],
    plan: [{ content: 'Previous plan', status: 'completed', priority: 'medium' }],
  }
  const sessions = { views: { s: view }, sessions: [{ id: 's' }], ready: true, open: async () => {}, acknowledge() {}, queue: async () => {}, showSubagentList: (open: boolean) => shown.push(String(open)) }
  const dependencies: Record<string, unknown> = {
    'react-i18next': fakeTranslation(),
    'react-router': { useParams: () => ({ id: 's' }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/shared/layout/PageHeader': { PageHeader: () => null },
    '@/features/sessions/store': { useSessions: (select: (state: typeof sessions) => unknown) => select(sessions) },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config: { models: { all: [] } }, load: async () => {} }) },
    '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: { id: 'account' } }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: true, openFile() {}, show() {} }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/features/sessions/ConversationComposer': { ConversationComposer: ({ activitySlot }: { activitySlot: React.ReactNode }) => createElement('div', null, activitySlot) },
    '@/features/sessions/TaskProgress': { TaskProgress: () => createElement('span', null, 'Previous plan') },
  }
  for (const [path, component] of [
    ['widgets/session-controls/SessionControls', 'SessionControls'], ['widgets/capabilities/ConversationCapabilities', 'ConversationCapabilities'],
    ['features/sessions/SessionHeader', 'SessionHeader'], ['features/sessions/ConversationOutline', 'ConversationOutline'],
    ['features/sessions/PendingMessages', 'PendingMessages'], ['features/sessions/DisconnectedBanner', 'DisconnectedBanner'],
    ['features/sessions/TranscriptView', 'TranscriptView'], ['features/sessions/SubagentDialog', 'SubagentDialog'],
  ]) dependencies['@/' + path] = { [component]: () => null }
  const loader = createSourceLoader(dependencies)
  const { SessionPage } = loader.load(loader.source('pages/SessionPage.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = () => act(async () => root.render(createElement(SessionPage)))
  await render()
  const background = container.querySelector<HTMLButtonElement>('.composer-background')
  assert.ok(background)
  assert.match(background.textContent!, /composer.activity.background count=1/)
  assert.doesNotMatch(container.textContent!, /Previous plan/)
  await act(async () => { background.click() })
  assert.deepEqual(shown, ['true'], 'the status line opens the header sub-agent list')
  view.tasks = []
  await render()
  assert.equal(container.querySelector('.composer-background'), null)
})

test('the Agent step shows the task status and the child session mini trace, and opens the full transcript', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const opened: string[] = []
  const shown: string[] = []
  const state = {
    views: {
      s: { id: 's', cwd: '/w', tasks: [{ ...agent, status: 'running', finishedAt: undefined }] },
      child: {
        id: 'child', cwd: '/w', status: 'running', files: [{ path: 'a.ts' }],
        messages: [
          { id: 'u', role: 'user', at: 1, parts: [{ type: 'text', text: 'go' }] },
          { id: 'a', role: 'assistant', at: 2, parts: [{ type: 'tool_call', toolCallId: 'r1' }, { type: 'tool_call', toolCallId: 'g1' }] },
        ],
        toolCalls: {
          r1: { id: 'r1', name: 'Read', title: 'Read', status: 'completed', input: { file_path: '/w/src/store.ts' } },
          g1: { id: 'g1', name: 'Grep', title: 'Grep', status: 'in_progress', input: { pattern: 'splitByProject' } },
        },
      },
    } as Record<string, unknown>,
    open: async (id: string) => { opened.push(id) },
    showSubagent: (id: string) => { shown.push(id) },
    cancel: async () => {},
  }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => createElement('span', { className: 'spinner' }) },
    '@/shared/notify-error': { notifyError: () => {} },
    '@/entities/tool-call/ToolDetails': { ToolDetails: () => null },
    './store': { useSessions: (selector: (s: typeof state) => unknown) => selector(state) },
  })
  const { SubagentStep } = loader.load(loader.source('features/sessions/SubagentStep.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const call = { id: 'tc-agent', name: 'Agent', title: 'Agent', status: 'completed', input: { description: '查找引用', run_in_background: false } }
  const render = () => act(async () => root.render(createElement(SubagentStep, { call, running: true, cwd: '/w', sessionId: 's' })))
  await render()
  assert.equal(container.querySelector('.subagent-status')?.textContent, 'tasks.status.running', 'the launch tool call says completed but the task is still running')
  assert.equal(container.querySelector('.execution-tool-summary')?.textContent, '查找引用')
  assert.deepEqual(opened, [], 'the child view already exists, nothing to load')
  await act(async () => { container.querySelector<HTMLButtonElement>('.execution-tool-trigger')!.click() })
  assert.equal(container.querySelector('.subagent-summary')?.textContent?.includes('tasks.trace.calls'), true)
  const steps = [...container.querySelectorAll('.subagent-trace-step')].map((node) => [node.getAttribute('data-status'), node.querySelector('.execution-tool-name')?.textContent, node.querySelector('.execution-tool-summary')?.textContent])
  assert.deepEqual(steps, [['completed', 'tools.actions.read', 'src/store.ts'], ['in_progress', 'tools.actions.grep', 'splitByProject']])
  assert.ok(container.querySelector('.subagent-trace-step[data-status="in_progress"] .spinner'), 'the current step spins')
  const openButton = [...container.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'tasks.open')
  await act(async () => { openButton!.click() })
  assert.deepEqual(shown, ['child'])

  // 唤醒后台子代理的 SendMessage 步骤：按结果里的 agent id 找回同一条任务，显示它的状态
  await act(async () => root.unmount())
  const wake = createRoot(container)
  const wakeCall = { id: 'send-1', name: 'SendMessage', title: 'SendMessage', status: 'completed', input: { to: 'agent-1', message: '核实', summary: '核实两个阻塞项' }, output: JSON.stringify({ status: 'async_launched', agentId: 'agent-1' }) }
  await act(async () => wake.render(createElement(SubagentStep, { call: wakeCall, running: false, cwd: '/w', sessionId: 's' })))
  assert.equal(container.querySelector('.execution-tool-name')?.textContent, 'tools.actions.agentResume')
  assert.equal(container.querySelector('.execution-tool-summary')?.textContent, '核实两个阻塞项')
  assert.equal(container.querySelector('.subagent-status')?.textContent, 'tasks.status.running', 'the woken agent is running again even though the SendMessage call itself completed')
  await act(async () => wake.unmount())

  // 子会话视图还没加载而子代理在跑：进入时就去读它
  delete (state.views as Record<string, unknown>).child
  const root2 = createRoot(container)
  await act(async () => root2.render(createElement(SubagentStep, { call, running: true, cwd: '/w', sessionId: 's' })))
  assert.deepEqual(opened, ['child'])
  await act(async () => root2.unmount())
})

test('the header sub-agent entry shows the running count, opens the task list, and hands sub-agents to the dialog', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const shown: string[] = []
  const state = { subagentList: false, showSubagentList: (open: boolean) => { state.subagentList = open }, showSubagent: (id: string) => shown.push(id), cancel: async () => {}, taskAction: async () => undefined }
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@/shared/notify-error': { notifyError: () => {} },
    './store': { useSessions: (selector: (s: typeof state) => unknown) => selector(state) },
  })
  const { SubagentMenu } = loader.load(loader.source('features/sessions/SubagentMenu.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (tasks: SessionTask[]) => act(async () => root.render(createElement(SubagentMenu, { sessionId: 's', tasks })))
  await render([])
  assert.equal(container.querySelector('.subagent-menu-trigger'), null, 'no entry without tasks')
  await render([process, agent])
  const trigger = container.querySelector<HTMLButtonElement>('.subagent-menu-trigger')
  assert.ok(trigger)
  assert.equal(trigger.querySelector('.subagent-menu-count')?.textContent, '1', 'one running task')
  assert.equal(trigger.getAttribute('aria-label'), 'tasks.title, tasks.runningCount count=1')
  await act(async () => { trigger.click() })
  await render([process, agent])
  await dom.settle()
  const list = document.querySelector('.task-list')
  assert.ok(list, 'the popover lists the tasks')
  assert.deepEqual([...list.querySelectorAll('.task-list-subject')].map((node) => node.textContent), ['build docs', '查找引用'])
  const openButton = [...list.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'tasks.open')
  await act(async () => { openButton!.click() })
  assert.deepEqual(shown, ['child'])
})

// 真实接线里 loadOutput 是 SubagentMenu 的内联箭头（每次渲染换身份），而读一次输出又会经 taskAction →
// patchView 把整个 view 换掉，父链一路无 memo，于是父组件重渲染。把 loadOutput 放进 effect 依赖数组时，
// 这两件事咬成自激循环：cleanup 作废在途结果、新 effect 立刻再读一次，输出永远停在 tasks.loadingOutput，
// 请求频率退化成一次 IPC 往返。上面两个用例各缺一半条件（假 loadOutput 不写 store；真弹层没点过输出），
// 结构上测不到，所以单列一条。
test('reading a command output survives the re-render that reading itself causes, and does not loop', { timeout: 20000 }, async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { createElement: h, useState } = await import('react')
  const reads: string[] = []
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: 'button' },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/shared/notify-error': { notifyError: () => {} },
  })
  const { TaskList } = loader.load(loader.source('entities/session-task/TaskList.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })

  let nudge!: () => void
  function Harness() {
    // patchView 的等价物：换掉驱动渲染的 state，父组件重渲染 → 新的内联 loadOutput
    const [, bump] = useState(0)
    nudge = () => bump((n) => n + 1)
    return h(TaskList, {
      tasks: [process], active: true,
      onOpenAgent: () => {}, onStop: async () => {},
      loadOutput: async (id: string) => {
        reads.push(id)
        await Promise.resolve()
        bump((n) => n + 1)
        return 'vite ready in 312 ms'
      },
    })
  }
  await act(async () => root.render(h(Harness)))
  const toggle = [...container.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'tasks.output')
  assert.ok(toggle)
  await act(async () => { toggle.click() })
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  assert.equal(container.querySelector('.task-list-output')?.textContent, 'vite ready in 312 ms', 'the output must land, not stay on tasks.loadingOutput')
  assert.equal(reads.length, 1, `one click must read once, not spin (read ${reads.length} times)`)

  // 外部通知（流式文本、状态变化）也会换掉 view 身份；在途的读取不能因此被丢掉
  const before = reads.length
  await act(async () => { toggle.click() })          // 收起
  await act(async () => { toggle.click() })          // 再展开，触发一次新的读取
  await act(async () => { nudge() })                 // 读取在途时插入一次无关重渲染
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  assert.equal(container.querySelector('.task-list-output')?.textContent, 'vite ready in 312 ms', 'an unrelated re-render must not discard an in-flight read')
  assert.equal(reads.length - before, 1, 'the unrelated re-render must not trigger an extra read')
})
