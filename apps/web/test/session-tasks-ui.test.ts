/**
 * [INPUT]: 真实会话任务组件、会话页与隔离 DOM；状态替身保留共享布局常量。
 * [OUTPUT]: 验证任务分组、子会话入口、按类型计数及清除后台活动提示与任务按钮样式。
 * [POS]: 会话任务界面回归；不启动真实子代理或后台进程。
 * 资源计数使用只读替身，真实选择汇总由 composer-resource-count 覆盖。
 * 验证任务清单失效后隐藏数量和操作，读取失败可重试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, act } from 'react'
import type { SessionTask } from '@monkeyai/protocol'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { FILE_TREE_WIDTH } from '../src/shared/session-ui-state.ts'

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
  assert.deepEqual(groups, [['tasks.groups.agent', ['查找引用']], ['tasks.groups.process', ['build docs']]])
  assert.equal(container.querySelector('.task-list-item[data-type="agent"] .task-list-meta')?.textContent, 'tasks.status.completed1m 20s')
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
  await render([{ ...process, id: 'proc-done', subject: 'lint', status: 'completed', startedAt: process.startedAt + 1000, finishedAt: process.startedAt + 2000 }, process])
  assert.deepEqual([...container.querySelectorAll('.task-list-subject')].map((row) => row.textContent), ['build docs', 'lint'], 'running tasks come first within their section')
  await render([{ ...agent, status: 'running', background: true, subject: 'Follow-up', startedAt: Date.now(), finishedAt: undefined }])
  assert.equal(container.querySelector('.task-list-group')?.getAttribute('aria-label'), 'tasks.groups.agent')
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
    id: 's', cwd: '/w', status: 'idle', mode: 'auto', messages: [], files: [],
    tasks: [{ ...agent, background: true, status: 'running', startedAt: Date.now(), finishedAt: undefined }] as SessionTask[],
    tasksDeferred: undefined as { processesRunning: boolean; agentsRunning: boolean } | undefined,
    plan: [{ content: 'Previous plan', status: 'completed', priority: 'medium' }],
  }
  const sessions = { views: { s: view }, sessions: [{ id: 's' }], ready: true, open: async () => {}, acknowledge() {}, queue: async () => {}, showSubagentList: (open: boolean) => shown.push(String(open)) }
  const dependencies: Record<string, unknown> = {
    'markstream-react': await import('markstream-react'),
    'react-i18next': fakeTranslation(),
    'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/spinner': { Spinner: () => createElement('span', { className: 'spinner' }) },
    '@/shared/layout/PageHeader': { PageHeader: () => null },
    '@/features/sessions/store': { useSessions: Object.assign((select: (state: typeof sessions) => unknown) => select(sessions), { getState: () => sessions }) },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config: { models: { all: [] }, display: { tool_use_summaries: true } }, load: async () => {} }) },
    '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: { id: 'account' } }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: true, panels: ['files'], openFile() {}, show() {}, showBrowser() {}, restore() {}, scope: { accountId: '', sessionId: 's' }, view: { navigation: null } }) },
    '@/shared/session-ui-state': { FILE_TREE_WIDTH, readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (state: any) => unknown) => select({ designChatSide: 'right', designChatWidth: 420, update() {} }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ total: 0 }) },
    '@/features/sessions/ConversationComposer': { ConversationComposer: ({ activitySlot }: { activitySlot: React.ReactNode }) => createElement('div', null, activitySlot) },
    '@/shared/ui/TaskProgress': { TaskProgress: () => createElement('span', null, 'Previous plan') },
    './audio-extraction': { extractAudioFromVideo: async () => { throw new Error('not used') } },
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
  assert.match(background.textContent!, /composer.activity.backgroundAgents count=1/)
  // 后台那些任务还在跑，这一行得动起来：静止的一行字看着像一句说明。动的是文字扫光，不再另挂转圈
  assert.ok(background.querySelector('.activity-shine'), 'the background line shimmers while those tasks run')
  assert.equal(background.querySelector('.spinner'), null)
  assert.doesNotMatch(container.textContent!, /Previous plan/)
  await act(async () => { background.click() })
  assert.deepEqual(shown, ['true'], 'the status line opens the header sub-agent list')
  view.tasks = [process, { ...process, id: 'proc-2' }, ...view.tasks, agent]
  await render()
  assert.match(background.textContent!, /backgroundCommands count=2.*backgroundAgents count=1/)
  view.tasks = [process, agent]
  await render()
  assert.match(background.textContent!, /backgroundCommands count=1/)
  assert.doesNotMatch(background.textContent!, /backgroundAgents/)
  view.tasksDeferred = { processesRunning: true, agentsRunning: false }
  await render()
  assert.match(background.textContent!, /status.backgroundCommands/)
  assert.doesNotMatch(background.textContent!, /count=/)
  view.tasksDeferred = { processesRunning: false, agentsRunning: false }
  await render()
  assert.equal(container.querySelector('.composer-background'), null)
  view.tasksDeferred = undefined
  view.tasks = [{ ...process, status: 'stopped' }, agent]
  await render()
  assert.equal(container.querySelector('.composer-background'), null)
})

test('the Agent step shows the task status and the child session scale, and opens the full transcript', async (t) => {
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
    // 子代理入口挂在结果卡片的标题行里，桩件把它透出来
    '@/entities/tool-call/ToolDetails': { ToolDetails: ({ actions }: { actions?: unknown }) => createElement('div', { className: 'tool-details' }, actions as never) },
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
  // 展开只有这次调用的说明和结果：过程在弹窗里，行内不再摘一份工具调用或规模
  assert.equal(container.querySelector('.subagent-steps, .subagent-trace-step, .subagent-summary'), null, 'the child transcript stays in the dialog')
  assert.doesNotMatch(container.textContent!, /tasks\.trace\./)
  assert.deepEqual(opened, [], 'the dialog reads the child session itself, the row never preloads it')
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

  // 子会话没加载也不预读：要看过程就开弹窗，由它自己去读
  delete (state.views as Record<string, unknown>).child
  const root2 = createRoot(container)
  await act(async () => root2.render(createElement(SubagentStep, { call, running: true, cwd: '/w', sessionId: 's' })))
  assert.deepEqual(opened, [])
  await act(async () => root2.unmount())
})

test('sub-agent tool links preserve file origin and dismiss the dialog before viewing files or pages', async t => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const events: unknown[] = []
  const state = {
    subagent: 'child', views: { child: { id: 'child', cwd: '/child-workspace', title: 'Child', status: 'idle' } },
    sessions: [], open: async () => {}, cancel: async () => {},
    showSubagent: (id: string | null) => events.push(['dialog', id]),
  }
  const wrapper = ({ children }: { children?: React.ReactNode }) => createElement('div', null, children)
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/button': { Button: wrapper },
    '@monkeyai/ui/components/dialog': { Dialog: wrapper, DialogClose: wrapper, DialogContent: wrapper, DialogDescription: wrapper, DialogTitle: wrapper },
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/shared/notify-error': { notifyError: () => {} },
    './store': { useSessions: (select: (value: typeof state) => unknown) => select(state) },
    './SessionStatus': { SessionStatusBadge: () => null },
    './session-status': { sessionDisplayStatus: () => 'idle' },
    './TranscriptView': { TranscriptView: ({ onOpenWorkspaceFile, onOpenBrowser }: any) => createElement('div', null,
      createElement('button', { onClick: () => onOpenWorkspaceFile('assets/cat.png', { mode: 'preview' }) }, 'file'),
      createElement('button', { onClick: () => onOpenBrowser('https://example.test/source') }, 'web'),
    ) },
  })
  const { SubagentDialog } = loader.load(loader.source('features/sessions/SubagentDialog.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  await act(async () => root.render(createElement(SubagentDialog, {
    onOpenFile() {},
    onOpenWorkspaceFile: (...args: unknown[]) => events.push(['file', ...args]),
    onOpenBrowser: (url: string) => events.push(['browser', url]),
  })))
  await act(async () => container.querySelectorAll('button')[0]!.click())
  assert.deepEqual(events.splice(0), [
    ['file', 'assets/cat.png', { mode: 'preview', origin: { sessionId: 'child', cwd: '/child-workspace' } }],
    ['dialog', null],
  ])
  await act(async () => container.querySelectorAll('button')[1]!.click())
  assert.deepEqual(events, [['browser', 'https://example.test/source'], ['dialog', null]])
})

test('the header sub-agent entry shows the running count, opens the task list, and hands sub-agents to the dialog', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const shown: string[] = []
  const state = { subagentList: false, showSubagentList: (open: boolean) => { state.subagentList = open }, showSubagent: (id: string) => shown.push(id), cancel: async () => {}, taskAction: async () => undefined, showLatest: (id: string) => shown.push(id) }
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
  const render = (tasks: SessionTask[], pending = false, error?: string) => act(async () => root.render(createElement(SubagentMenu, { sessionId: 's', tasks, pending, error })))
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
  assert.deepEqual([...list.querySelectorAll('.task-list-subject')].map((node) => node.textContent), ['查找引用', 'build docs'])
  const openButton = [...list.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'tasks.open')
  await act(async () => { openButton!.click() })
  assert.deepEqual(shown, ['child'])
  await render([process], true)
  assert.equal(container.querySelector('.subagent-menu-count'), null)
  assert.equal(document.querySelector('.task-list'), null)
  assert.match(document.querySelector('.subagent-menu')!.textContent!, /session.loading/)
  await render([process], true, 'session_read_failed')
  const retry = [...document.querySelectorAll<HTMLButtonElement>('.subagent-menu button')].find(button => button.textContent === 'session.retry')
  assert.ok(retry)
  await act(async () => retry.click())
  assert.deepEqual(shown, ['child', 's'])
})

// 真实接线里 loadOutput 是 SubagentMenu 的内联箭头（每次渲染换身份），而读一次输出又会经 taskAction →
// patchView 把整个 view 换掉，父链一路无 memo，于是父组件重渲染。把 loadOutput 放进 effect 依赖数组时，
// 这两件事咬成自激循环：cleanup 作废在途结果、新 effect 立刻再读一次，输出永远停在 tasks.loadingOutput，
// 请求频率退化成一次 IPC 往返。上面两个用例各缺一半条件（假 loadOutput 不写 store；真弹层没点过输出），
// 结构上测不到，所以单列一条。假 loadOutput 手动结算，才能在“读取在途”这个真实状态下做断言。
test('reading a command output survives the re-render that reading itself causes, and does not loop', { timeout: 10000 }, async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const { createElement: h, useState } = await import('react')
  const reads: string[] = []
  let deliver!: (text: string) => void
  let nudge!: () => void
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

  function Harness() {
    const [, bump] = useState(0)
    nudge = () => bump((n) => n + 1)
    return h(TaskList, {
      tasks: [process], active: true,
      onOpenAgent: () => {}, onStop: async () => {},
      loadOutput: async (id: string) => {
        reads.push(id)
        // patchView 的等价物：读一次就换掉父组件的 state，于是 loadOutput 也换身份。
        // 20 次之后不再制造重渲染：退回旧写法时循环会自己停下，用例以断言失败收场而不是耗满超时。
        if (reads.length <= 20) bump((n) => n + 1)
        return new Promise<string>((resolve) => { deliver = resolve })
      },
    })
  }
  await act(async () => root.render(h(Harness)))
  const toggle = [...container.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'tasks.output')
  assert.ok(toggle)
  await act(async () => { toggle.click() })
  assert.equal(reads.length, 1, `one click must read once, not spin (read ${reads.length} times)`)
  assert.equal(container.querySelector('.task-list-output')?.textContent, 'tasks.loadingOutput', 'the first read is still in flight')
  // 流式文本、状态通知都会换掉 view 身份；这种无关重渲染不能重启轮询，也不能丢掉在途的读取
  await act(async () => { nudge() })
  assert.equal(reads.length, 1, 'an unrelated re-render must not restart the poll')
  await act(async () => { deliver('vite ready in 312 ms') })
  assert.equal(container.querySelector('.task-list-output')?.textContent, 'vite ready in 312 ms', 'the in-flight read must land, not be discarded')
})

test('header subtask trigger stays flat in glacier and frosted themes', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const raised = rules.filter(match => match[1].includes('button:is(') && match[1].includes("[data-slot='popover-trigger']") && !match[1].includes('[data-settings-open]'))
  assert.equal(raised.length, 2, 'settings flattens its own popover triggers and must not change the general raised count')
  const selector = (rule: RegExpMatchArray) => rule[1].trim().replaceAll(':focus-visible', ':focus')
  const trigger = document.createElement('button')
  trigger.className = 'subagent-menu-trigger'
  trigger.dataset.slot = 'popover-trigger'
  const regular = trigger.cloneNode() as HTMLButtonElement
  regular.className = ''
  document.body.append(trigger, regular)
  for (const theme of ['century-blue', 'textured-gray']) {
    document.documentElement.dataset.theme = theme
    trigger.focus()
    assert.ok(raised.every(match => !trigger.matches(selector(match))), `${theme}: subtask entry must not use the raised popover trigger`)
    regular.focus()
    assert.ok(raised.every(match => regular.matches(selector(match))), `${theme}: other popover triggers keep the raised treatment`)
    const focusRule = rules.find(match => match[1].includes('button.subagent-menu-trigger:focus-visible'))
    assert.ok(focusRule, `${theme}: keyboard focus must keep an outline`)
    assert.match(focusRule[2], /outline:\s*2px solid var\(--ring\)/)
    assert.match(focusRule[2], /box-shadow:\s*none/)
    trigger.focus()
    assert.ok(trigger.matches(selector(focusRule)), `${theme}: focused subtask entry must use the flat outline`)
  }
  const hover = rules.find(match => match[1].includes('.subagent-menu-trigger:not(:disabled):is(:hover, [aria-expanded=\'true\'])'))
  assert.ok(hover, 'hover and open states need a solid fill')
  assert.match(hover[2], /background-color:\s*var\(--emboss-hover\)/)
  assert.match(hover[2], /box-shadow:\s*none/)
  assert.match(hover[2], /transition-duration:\s*0s/)
})

test('back to latest stays a borderless circle in glacier and frosted themes', t => {
  const dom = createMarkdownDom()
  t.after(() => dom.close())
  const css = readFileSync(new URL('../src/app/emboss.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const raised = rules.filter(match => match[1].includes(".border-border") && match[2].includes('var(--emboss-raise-sm)'))
  assert.ok(raised.length > 0)
  const selector = (rule: RegExpMatchArray) => rule[1].trim().replaceAll(':focus-visible', ':focus')
  const latest = document.createElement('button')
  latest.className = 'chat-latest-button border-border'
  latest.dataset.slot = 'button'
  const regular = latest.cloneNode() as HTMLButtonElement
  regular.className = 'border-border'
  document.body.append(latest, regular)
  for (const theme of ['century-blue', 'textured-gray']) {
    document.documentElement.dataset.theme = theme
    latest.focus()
    assert.ok(raised.every(match => !latest.matches(selector(match))), `${theme}: back to latest must not use the raised outline button`)
    regular.focus()
    assert.ok(raised.some(match => regular.matches(selector(match))), `${theme}: other outline buttons keep the raised treatment`)
  }
  const flat = rules.find(match => match[1].includes('button.chat-latest-button,') || match[1].trim().endsWith('button.chat-latest-button'))
  assert.ok(flat, 'back to latest needs an explicit flat rule')
  assert.match(flat[2], /border-color:\s*transparent/)
  assert.match(flat[2], /border-radius:\s*999px/)
  assert.match(flat[2], /box-shadow:\s*0 6px 18px -8px/)
  assert.doesNotMatch(flat[2], /emboss-raise|emboss-inset|inset/)
  const pressed = rules.find(match => match[1].includes('button.chat-latest-button:not(:disabled):is(:hover, :active)'))
  assert.ok(pressed)
  assert.match(pressed[2], /background-color:\s*color-mix\(in srgb, var\(--background\) 76%, var\(--foreground\)\)/)
  assert.doesNotMatch(pressed[2], /emboss-inset|inset/)
})
