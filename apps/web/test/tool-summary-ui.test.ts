/**
 * [INPUT]: 真实工具摘要与会话页，隔离的会话状态、含摘要开关的设置投影、输入框插槽和 DOM；状态替身保留共享布局常量。
 * [OUTPUT]: 使用完整面板状态验证摘要与等待提示、计划的优先级，以及回复活动行存在时的去重与历史回退。
 * [POS]: 会话页与输入框状态插槽的集成回归，不连接运行时。
 * 资源计数使用只读替身，真实选择汇总由 composer-resource-count 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, act } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'
import { FILE_TREE_WIDTH } from '../src/shared/session-ui-state.ts'

// 回复末尾已有活动行时不重复显示输入框摘要；历史区间和等待状态保留回退。

test('the progress bar shows the engine snapshot and yields to more urgent waiting states', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const loader = createSourceLoader({
    'react-i18next': fakeTranslation(),
    '@monkeyai/ui/components/spinner': { Spinner: () => createElement('span', { className: 'spin' }) },
    './session-results.css': {},
  })
  const { ToolProgressSummary } = loader.load(loader.source('features/sessions/ToolProgressSummary.tsx'))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => { await act(async () => root.unmount()); dom.close() })
  const render = (props: Record<string, unknown>) => act(async () => root.render(createElement(ToolProgressSummary, props)))

  await render({ progress: { summary: '正在运行测试' }, running: true })
  assert.equal(container.querySelector('.tool-progress-label')?.textContent, '正在运行测试')
  assert.equal(container.querySelector('[role="status"]')?.getAttribute('aria-live'), 'polite')
  // 运行中只放文字：动的是回复末尾的活动行，这里不挂转圈、圆点，也不扫光
  assert.equal(container.querySelector('.activity-shine'), null)
  assert.equal(container.querySelector('.spin'), null)
  assert.equal(container.querySelector('.task-progress-dot'), null)
  // 只有一句话：没有计数之类和这句话同时变、又说不清单位的附加物
  assert.equal(container.querySelector('.task-progress-count'), null)

  // 等待授权、已中断这类状态比进度更要紧：顶掉摘要，换成静态圆点
  await render({ progress: { summary: '正在运行测试' }, running: true, activity: 'awaitingApproval' })
  assert.equal(container.querySelector('.tool-progress-label')?.textContent, 'composer.activity.awaitingApproval')
  assert.ok(container.querySelector('.task-progress-dot'))
})

test('the composer keeps plans and waiting states, and only falls back to progress without a reply activity', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const view: Record<string, unknown> = {
    id: 's', cwd: '/w', status: 'running', mode: 'auto', messages: [], files: [], tasks: [], plan: [], newerCursor: null,
    toolProgress: { summary: '正在运行测试', sequence: 1 },
  }
  const sessions = { views: { s: view }, sessions: [{ id: 's' }], ready: true, open: async () => {}, acknowledge() {}, queue: async () => {}, showSubagentList: () => {} }
  const dependencies: Record<string, unknown> = {
    'markstream-react': await import('markstream-react'),
    'react-i18next': fakeTranslation(),
    'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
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
    '@/features/sessions/ConversationComposer': { ConversationComposer: ({ activitySlot }: { activitySlot: React.ReactNode }) => createElement('div', null, activitySlot ?? 'DEFAULT ACTIVITY') },
    '@/shared/ui/TaskProgress': { TaskProgress: () => createElement('span', null, 'PLAN') },
    '@/features/sessions/ToolProgressSummary': { ToolProgressSummary: ({ progress }: { progress: { summary: string } }) => createElement('span', null, 'PROGRESS:' + progress.summary) },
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
  assert.doesNotMatch(container.textContent!, /PROGRESS:|DEFAULT ACTIVITY/, '回复末尾已有活动行，不重复摘要或默认文案')

  view.newerCursor = 'newer'
  await render()
  assert.match(container.textContent!, /PROGRESS:正在运行测试/)

  view.newerCursor = null
  view.ask = { id: 'approval' }
  await render()
  assert.match(container.textContent!, /PROGRESS:/, '等待授权保留状态入口')
  view.ask = null

  // 有计划时计划优先：它带着步骤计数，信息量更大
  view.plan = [{ content: 'step', status: 'in_progress', priority: 'medium' }]
  await render()
  assert.match(container.textContent!, /PLAN/)
  assert.doesNotMatch(container.textContent!, /PROGRESS:/)

  // 没有进度快照时，回复活动行依然覆盖输入框的默认运行文案。
  view.plan = []
  view.toolProgress = undefined
  await render()
  assert.doesNotMatch(container.textContent!, /PROGRESS:|PLAN|DEFAULT ACTIVITY/)

  view.newerCursor = 'newer'
  await render()
  assert.match(container.textContent!, /DEFAULT ACTIVITY/, '查看历史时仍有运行状态兜底')
})
