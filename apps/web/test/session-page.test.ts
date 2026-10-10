/**
 * [INPUT]: 依赖真实 SessionPage，替换会话、工作区与设置投影。
 * [OUTPUT]: 验证普通与设计输入布局、快照稳定性及待响应状态优先级。
 * [POS]: 页面组合层回归入口，检查传给输入框与风格卡片的状态。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../src/pages/SessionPage.tsx', import.meta.url), 'utf8')
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText

test('conversation subscriptions keep snapshots stable while configuration loads and resets', () => {
  const settings: { config: { models: { all: unknown[] } } | null; loading: boolean } = { config: null, loading: false }
  const dependencies: Record<string, unknown> = {
    react: { useCallback: (callback: unknown) => callback, useEffect() {}, useLayoutEffect() {}, useMemo: (factory: () => unknown) => factory(), useRef: () => ({ current: null }), useState: () => [null, () => {}] },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    'react-router': { useParams: () => ({ id: 's' }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: () => {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: false, show() {}, showBrowser() {}, openFile() {}, restore() {}, scope: { accountId: '', sessionId: 's' }, view: { navigation: null } }) },
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (state: any) => unknown) => select({ designChatSide: 'right', designChatWidth: 420, update() {} }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: null }) },
    '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
    '@/features/sessions/store': { useSessions: (select: (state: unknown) => unknown) => select({ views: {}, sessions: [], ready: false }) },
    '@/features/settings/store': {
      useSettings: (select: (state: typeof settings) => unknown) => {
        const snapshot = select(settings)
        assert.equal(select(settings), snapshot, 'an unchanged store must return the same snapshot')
        return snapshot
      },
    },
  }
  const ui = new Proxy({}, { get: () => () => null })
  const module = { exports: {} as { SessionPage?: () => unknown } }
  new Function('require', 'exports', 'module', code)((name: string) => dependencies[name] ?? ui, module.exports, module)
  const render = () => module.exports.SessionPage!()
  render()
  settings.loading = true
  render()
  settings.config = { models: { all: [] } }
  render()
  settings.config = null
  settings.loading = false
  render()
})

test('approval and question prompts take priority while the send acknowledgement is pending', () => {
  const Composer = () => null
  const canvas = { selected: { s: { nodeIds: ['empty-html'] } }, documents: { s: { nodes: [{ id: 'empty-html', type: 'html', empty: true }] } } }
  const view = { id: 's', cwd: '/w', title: 'Test', status: 'running', tasks: [], plan: [], messages: [], files: [], mode: 'auto',
    queue: { submittingId: 'q', dispatchingId: 'q', preparing: false, paused: false, messages: [] }, ask: null as object | null, question: null as object | null }
  const dependencies: Record<string, unknown> = {
    react: { useCallback: (callback: unknown) => callback, useEffect() {}, useLayoutEffect() {}, useMemo: (factory: () => unknown) => factory(), useRef: () => ({ current: null }), useState: () => [null, () => {}] },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    'react-router': { useParams: () => ({ id: 's' }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: false, show() {}, showBrowser() {}, openFile() {}, restore() {}, scope: { accountId: '', sessionId: 's' }, view: { navigation: null } }) },
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (state: any) => unknown) => select({ designChatSide: 'right', designChatWidth: 420, update() {} }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: null }) },
    '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
    '@/features/sessions/store': { useSessions: (select: (state: unknown) => unknown) => select({ views: { s: view }, sessions: [], ready: true }) },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config: { models: { all: [] } }, loading: false }) },
    '@/features/sessions/ConversationComposer': { ConversationComposer: Composer },
    '@/entities/design-canvas/store': { useDesignCanvas: (select: (state: unknown) => unknown) => select(canvas) },
    '@/features/sessions/style-card': {
      assistantRequestsStyle: (text: string) => /视觉风格|设计风格|(?:visual|design) style/i.test(text),
      styleQuestionOf: () => undefined,
      styleCardVisible: (_view: unknown, input: { submitting: boolean; assistantRequestedStyle: boolean; styleGateWaiting: boolean }) => input.styleGateWaiting || (!input.submitting && input.assistantRequestedStyle),
    },
    '@/features/sessions/session-status': {
      hasPendingStyleChoice: (calls?: Record<string, { name?: string; status?: string }>, selectedEmptyHtml = false) => Object.values(calls ?? {}).some(call => ['pending', 'in_progress'].includes(call.status ?? '') && (/design_await_style_choice|canvas_create_html/.test(call.name ?? '') || (selectedEmptyHtml && /canvas_get_selection/.test(call.name ?? '')))),
    },
  }
  const ui = new Proxy({}, { get: () => () => null })
  const module = { exports: {} as { SessionPage?: () => ReactNode } }
  new Function('require', 'exports', 'module', code)((name: string) => dependencies[name] ?? ui, module.exports, module)
  const findActivity = (node: ReactNode): string | undefined => {
    if (!isValidElement<{ activity?: string; children?: ReactNode }>(node)) return
    if (node.type === Composer) return node.props.activity
    return Children.toArray(node.props.children).map(findActivity).find(value => value !== undefined)
  }
  const activity = () => findActivity(module.exports.SessionPage!())
  const findComposer = (node: ReactNode): ReactElement<{ disabled?: boolean; controlsDisabled?: boolean; appearance?: string }> | undefined => {
    if (!isValidElement<{ children?: ReactNode }>(node)) return
    if (node.type === Composer) return node as ReactElement<{ disabled?: boolean; controlsDisabled?: boolean; appearance?: string }>
    return Children.toArray(node.props.children).map(findComposer).find(Boolean)
  }
  assert.equal(activity(), 'submitting')
  assert.equal(findComposer(module.exports.SessionPage!())?.props.appearance, 'default', '普通会话保留紧凑输入框')
  view.ask = {}
  assert.equal(activity(), 'awaitingApproval')
  const awaitingApprovalComposer = findComposer(module.exports.SessionPage!())
  assert.equal(awaitingApprovalComposer?.props.disabled, true)
  assert.equal(awaitingApprovalComposer?.props.controlsDisabled, false, 'permission control stays enabled while approval blocks ordinary input')
  view.ask = null
  view.question = { questions: [] }
  assert.equal(activity(), 'awaitingInput')
  view.question = null
  assert.equal(activity(), 'submitting')
  view.queue.preparing = true
  assert.equal(activity(), 'preparing')

  Object.assign(view, {
    status: 'error',
    design: { designType: 'slide_deck', localDesignPath: '.monkeyai/design/s' },
    messages: [{ id: 'a', role: 'assistant', parts: [{ type: 'text', text: '请先选择一个设计风格' }] }],
    queue: { ...view.queue, submittingId: null },
  })
  assert.equal(findComposer(module.exports.SessionPage!())?.props.appearance, 'canvas', '设计会话显式选择画布布局')
  const hasStyleCard = (node: ReactNode): boolean => {
    if (!isValidElement<{ className?: string; children?: ReactNode }>(node)) return false
    if (node.props.className?.split(' ').includes('design-style-card')) return true
    return Children.toArray(node.props.children).some(hasStyleCard)
  }
  assert.equal(hasStyleCard(module.exports.SessionPage!()), true, 'an error after requesting a style must not hide the card')
  Object.assign(view, {
    status: 'interrupted',
    messages: [
      { id: 'u', role: 'user', parts: [{ type: 'text', text: '制作演示文稿' }] },
      { id: 'a', role: 'assistant', parts: [{ type: 'text', text: '研究完成，请选择一个设计风格' }] },
      { id: 'a2', role: 'assistant', parts: [{ type: 'thought', text: '工作流随后被中断' }] },
    ],
  })
  assert.equal(hasStyleCard(module.exports.SessionPage!()), true, 'a trailing assistant event or interruption must not discard the pending style choice')
  Object.assign(view, {
    status: 'running',
    messages: [
      { id: 'u', role: 'user', parts: [{ type: 'text', text: '制作演示文稿' }] },
      { id: 'a', role: 'assistant', parts: [{ type: 'tool_call', toolCallId: 'create' }] },
    ],
    toolCalls: { create: { id: 'create', name: 'mcp__monkeyai-canvas__canvas_create_html', status: 'in_progress' } },
  })
  assert.equal(hasStyleCard(module.exports.SessionPage!()), true, 'an HTML creation attempt must open the style gate without assistant prose')
  Object.assign(view, {
    messages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: '在选中的空容器中制作网页' }] }],
    toolCalls: { selection: { id: 'selection', name: 'mcp__monkeyai-canvas__canvas_get_selection', status: 'in_progress' } },
  })
  assert.equal(hasStyleCard(module.exports.SessionPage!()), true, 'reading a selected empty HTML container must expose the style gate')
  Object.assign(view, {
    messages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: '制作演示文稿' }] }],
    toolCalls: { style: { id: 'style', name: 'mcp__monkeyai-canvas__design_await_style_choice', status: 'in_progress' } },
    queue: { ...view.queue, submittingId: 'q' },
  })
  assert.equal(hasStyleCard(module.exports.SessionPage!()), true, 'the global pending tool must render the card before its message part arrives and while the accepted message still has a queue id')
})
