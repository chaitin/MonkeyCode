import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, act } from 'react'
import { createMarkdownDom } from './helpers/markdown-dom.ts'
import { createSourceLoader, fakeTranslation } from './helpers/load-source.ts'

// 工具摘要的两处展示：输入框上方的进度条（瞬态、原地替换）和执行过程标题上的批次小结。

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
  // 运行中文字扫光（整屏唯一的动画），不再挂转圈和圆点
  assert.ok(container.querySelector('.tool-progress-label.activity-shine'), '运行中文字扫光')
  assert.equal(container.querySelector('.spin'), null)
  assert.equal(container.querySelector('.task-progress-dot'), null)
  // 只有一句话：没有计数之类和这句话同时变、又说不清单位的附加物
  assert.equal(container.querySelector('.task-progress-count'), null)

  // 等待授权、已中断这类状态比进度更要紧：顶掉摘要，停止扫光，换成静态圆点
  await render({ progress: { summary: '正在运行测试' }, running: true, activity: 'awaitingApproval' })
  assert.equal(container.querySelector('.tool-progress-label')?.textContent, 'composer.activity.awaitingApproval')
  assert.equal(container.querySelector('.activity-shine'), null)
  assert.ok(container.querySelector('.task-progress-dot'))
})

test('the composer status line prefers background tasks, then the plan, then tool progress', async (t) => {
  const dom = createMarkdownDom()
  const { createRoot } = await import('react-dom/client')
  const view: Record<string, unknown> = {
    id: 's', cwd: '/w', status: 'running', mode: 'auto', messages: [], tasks: [], plan: [],
    toolProgress: { summary: '正在运行测试', sequence: 1 },
  }
  const sessions = { views: { s: view }, sessions: [{ id: 's' }], ready: true, open: async () => {}, acknowledge() {}, queue: async () => {}, showSubagentList: () => {} }
  const dependencies: Record<string, unknown> = {
    'react-i18next': fakeTranslation(),
    'react-router': { useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    '@hugeicons/react': { HugeiconsIcon: () => null },
    '@hugeicons/core-free-icons': {},
    '@monkeyai/ui/components/spinner': { Spinner: () => null },
    '@/shared/layout/PageHeader': { PageHeader: () => null },
    '@/features/sessions/store': { useSessions: (select: (state: typeof sessions) => unknown) => select(sessions) },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config: { models: { all: [] } }, load: async () => {} }) },
    '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: { id: 'account' } }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: true, openFile() {}, show() {}, showBrowser() {}, restore() {}, scope: { accountId: '', sessionId: 's' }, view: { navigation: null } }) },
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (state: any) => unknown) => select({ designChatSide: 'right', designChatWidth: 420, update() {} }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/features/sessions/ConversationComposer': { ConversationComposer: ({ activitySlot }: { activitySlot: React.ReactNode }) => createElement('div', null, activitySlot) },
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
  assert.match(container.textContent!, /PROGRESS:正在运行测试/)

  // 有计划时计划优先：它带着步骤计数，信息量更大
  view.plan = [{ content: 'step', status: 'in_progress', priority: 'medium' }]
  await render()
  assert.match(container.textContent!, /PLAN/)
  assert.doesNotMatch(container.textContent!, /PROGRESS:/)

  // 没有进度快照时什么都不显示，由 composer 自己的默认活动文案接管
  view.plan = []
  view.toolProgress = undefined
  await render()
  assert.doesNotMatch(container.textContent!, /PROGRESS:|PLAN/)
})
