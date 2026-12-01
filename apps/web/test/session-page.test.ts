/**
 * [INPUT]: 依赖真实 SessionPage，替换会话、工作区、含摘要开关的设置投影与宿主平台。
 * [OUTPUT]: 验证远程设计只读恢复与未知状态读回、普通任务保留画布不查询本机设计；验证首条提交门禁仍保留进度；验证设计执行角色与画布归属独立及实际写入时每轮只展开画布一次；验证文件预览固定在右侧且不改写画布停靠偏好，验证交付预览与文件列表导航回调、文稿流程直接发送与草稿隔离、独立工程导航、输入布局及画布选区提示、叉掉选中容器只取消选中、快照、待响应状态、媒体生成失败提示与会话隔离及浏览器前后台同步；选区替身按协议类型声明并核对会话身份。
 * [POS]: 页面组合层回归入口，检查传给输入框与风格卡片的状态。
 * 删除提示接收已确认专家。任务报错后仍可切换专家，必需连接器失败的通知可打开设置。离开后撤下通知并丢弃迟到错误。
 * 资源计数使用只读替身，真实选择汇总由 composer-resource-count 覆盖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { createSourceLoader } from './helpers/load-source.ts'
import { canvasSelectionWithoutContentNode } from '../src/features/design-canvas/canvas-groups.ts'
import * as sessionStatus from '../src/features/sessions/session-status.ts'
import * as sharedErrors from '../src/shared/errors.ts'
import type { CanvasSelection } from '@monkeyai/protocol'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const source = readFileSync(new URL('../src/pages/SessionPage.tsx', import.meta.url), 'utf8')
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText

test('conversation subscriptions keep snapshots stable while configuration loads and resets', () => {
  const settings: { config: { models: { all: unknown[] }; display: { tool_use_summaries: boolean } } | null; loading: boolean } = { config: null, loading: false }
  const dependencies: Record<string, unknown> = {
    '@/features/sessions/session-status': sessionStatus,
    react: { useCallback: (callback: unknown) => callback, useEffect() {}, useLayoutEffect() {}, useMemo: (factory: () => unknown) => factory(), useRef: () => ({ current: null }), useState: () => [null, () => {}] },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ total: 0 }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: () => {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: false, panels: ['canvas'], show() {}, showBrowser() {}, openFile() {}, restore() {}, scope: { accountId: '', sessionId: 's' }, view: { navigation: null } }) },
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
  settings.config = { models: { all: [] }, display: { tool_use_summaries: true } }
  render()
  settings.config = null
  settings.loading = false
  render()
})

test('text workflow, delivery preview and file list navigation preserve the composer draft', async () => {
  const Transcript = () => null
  const Canvas = () => null
  const Surface = () => null
  const Header = () => null
  const Tools = () => null
  const opened: unknown[][] = []
  const tabs: string[] = []
  const workspace = {
    restore() {}, scope: {}, panels: ['canvas'], showTool: (tab: string) => tabs.push(tab), replaceTool() {}, closeTool() {}, reorder() {},
    view: { directory: 'exports', directoryOrigin: { sessionId: 'source-session' } as { sessionId: string } | undefined },
    openWorkspaceFile: (...args: unknown[]) => opened.push(args),
    show: (tab: string) => tabs.push(tab),
  }
  const sent: any[] = [], steps: string[] = []
  const view: any = { id: 's', cwd: '/w', status: 'idle', tasks: [], plan: [], messages: [], files: [], toolCalls: {}, mode: 'auto', design: { designType: 'video', localDesignPath: '.monkeyai/design/s' } }
  let fail = false
  const sessions: any = { views: { s: view }, sessions: [], ready: true, send: async (...args: any[]) => { if (fail) throw new Error('发送失败'); steps.push('send'); sent.push(args) } }
  const useSessions = Object.assign((select: (state: any) => unknown) => select(sessions), { getState: () => sessions })
  const canvas = { documents: { s: { nodes: [{ id: 'note', type: 'text', title: '故事想法', content: '猫咪侦探' }] } }, selected: { s: { nodeIds: ['note'], focusedNodeId: 'note' } }, syncSelection: async () => { steps.push('sync') } }
  const useDesignCanvas = Object.assign((select: (state: any) => unknown) => select(canvas), { getState: () => canvas })
  const savedUi = { designChatCollapsed: true, designChatWidth: 420, designChatHeight: 220, designChatSide: 'left' }
  const draft = { text: '还没写完的消息', files: [{ name: 'draft.txt', uri: 'file:///draft.txt' }] }
  const dependencies: Record<string, unknown> = {
    '@/features/sessions/session-status': sessionStatus,
    react: {
      useCallback: (callback: unknown) => callback, useEffect() {}, useLayoutEffect() {}, useMemo: (factory: () => unknown) => factory(),
      useRef: (initial: unknown) => ({ current: initial ?? { insertMessage() { assert.fail('流程请求不能拼入已有草稿') }, focus() { assert.fail('无需用户再点发送') } } }),
      useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial, () => {}],
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ total: 0 }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => workspace },
    '@/shared/session-ui-state': { readSessionUiState: () => savedUi, writeSessionUiState: (_id: string, patch: Partial<typeof savedUi>) => Object.assign(savedUi, patch) },
    '@/shared/prefs/store': { usePrefs: (select: (state: unknown) => unknown) => select({ designChatSide: 'right', update(patch: { designChatSide?: string }) { if (patch.designChatSide) savedUi.designChatSide = patch.designChatSide } }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: null }) },
    '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
    '@/features/sessions/store': { useSessions },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config: { models: { all: [] }, display: { tool_use_summaries: true } } }) },
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/features/design-canvas/DesignCanvas': { DesignCanvas: Canvas },
    '@/pages/SessionTools': { SessionTools: Surface },
    '@/features/sessions/TranscriptView': { TranscriptView: Transcript },
    '@monkeyai/protocol': { messageQuotes: (m: { quote?: unknown }) => m.quote ? [m.quote] : [] },
    '@/features/sessions/SessionHeader': { SessionHeader: Header },
    '@/features/workspace/WorkbenchPanels': { WorkbenchToolButtons: Tools },
    '@/features/design-canvas/canvas-groups': { canvasSelectedContentNodes: (nodes: any[], ids: string[]) => nodes.filter(node => ids.includes(node.id)) },
    '@/features/sessions/initial-design-preferences': { designPreferencesKey: () => 's', designTaskFilePath: (cwd: string, path: string) => [cwd, path, 'TASK.md'].join('/'), withDesignPreferences: (text: string) => text },
  }
  const ui = new Proxy({}, { get: () => () => null })
  const module = { exports: {} as { SessionPage?: () => ReactNode } }
  new Function('require', 'exports', 'module', code)((name: string) => dependencies[name] ?? ui, module.exports, module)
  const findElement = (node: ReactNode, type: typeof Canvas): ReactElement<any> | undefined => {
    if (!isValidElement<{ children?: ReactNode }>(node)) return
    if (node.type === type) return node
    return Children.toArray(node.props.children).map(child => findElement(child, type)).find(Boolean)
  }
  const render = () => findElement(module.exports.SessionPage!(), Canvas)!.props
  const props = render()
  const page = module.exports.SessionPage!()
  const chat = page as ReactElement<any>
  assert.ok(chat.props.className.includes('chat-page'), '页面只提供对话内容，布局由壳层承载')
  const header = findElement(chat, Header)!
  assert.ok(header, '对话框顶栏仍然展示子任务')
  assert.equal(header.props.tools.type, Tools, '会话标题旁展示工具菜单')
  assert.equal(header.props.tools.props.scope, workspace.scope, '工具入口显式绑定当前会话')
  assert.equal(typeof header.props.tools.props.onOpen, 'function', '会话标题旁的工具菜单可以打开工具')
  assert.equal(header.props.designChat, undefined, '不渲染关闭对话按钮')
  savedUi.designChatSide = 'left'
  workspace.panels = ['canvas']
  props.onOpenDeliveryPreview('presentation.pptx')
  assert.deepEqual(opened, [['presentation.pptx', { mode: 'preview', label: 'canvasSession.preview' }]])
  assert.deepEqual(sent, [], '预览文件不发送 Agent 请求')
  const showWorkspace = () => findElement(module.exports.SessionPage!(), Surface)!.props.onOpenPanel
  showWorkspace()('files')
  assert.deepEqual(tabs, ['files'], '打开文件面板不再替换其他面板，保留已经选择的文件')
  assert.deepEqual(opened.at(-1), ['presentation.pptx', { mode: 'preview', label: 'canvasSession.preview' }])
  workspace.view.directory = ''
  workspace.view.directoryOrigin = undefined
  showWorkspace()('files')
  assert.deepEqual(tabs, ['files', 'files'])
  showWorkspace()('changes')
  showWorkspace()('terminal')
  assert.deepEqual(tabs, ['files', 'files', 'changes', 'terminal'], '工具只改变自己的开关')
  savedUi.designChatSide = 'top'
  header.props.tools.props.onOpen('browser')
  assert.equal(savedUi.designChatSide, 'top', '打开工具不再改变用户选定的停靠位置')
  assert.equal(tabs.at(-1), 'browser', '只打开所选工具')
  savedUi.designChatSide = 'left'
  header.props.tools.props.onOpen('files')
  assert.equal(savedUi.designChatSide, 'left', '已经在左侧时不改写')
  assert.deepEqual(sent, [], '切换文件列表不发送 Agent 请求')
  for (const action of ['故事方案', '故事剧本', '视觉设定', '角色图/场景图', '分镜']) await props.onSendTextPrompt(`请求生成${action}`)
  assert.equal(sent.length, 5)
  assert.deepEqual(steps, ['sync', 'send', 'sync', 'send', 'sync', 'send', 'sync', 'send', 'sync', 'send'])
  assert.deepEqual(sent[0], ['s', '请求生成故事方案', [], [{ id: 'note', title: '故事想法', nodeType: 'text' }]])
  assert.deepEqual(draft, { text: '还没写完的消息', files: [{ name: 'draft.txt', uri: 'file:///draft.txt' }] })
  for (const blocked of [{ status: 'running' }, { sending: true }, { queue: { submittingId: 'pending' } }, { ask: {} }, { question: {} }]) {
    Object.assign(view, { status: 'idle', sending: false, queue: undefined, ask: undefined, question: undefined }, blocked)
    assert.equal(render().textWorkflowDisabled, true)
    await assert.rejects(props.onSendTextPrompt('不能偷偷排队'), { message: 'canvasSession.busy' })
  }
  Object.assign(view, { status: 'idle', sending: false, queue: undefined, ask: undefined, question: undefined })
  sessions.ready = false
  assert.equal(render().textWorkflowDisabled, true)
  await assert.rejects(props.onSendTextPrompt('断线不发送'), { message: 'canvasSession.busy' })
  assert.equal(sent.length, 5)
  sessions.ready = true
  fail = true
  await assert.rejects(props.onSendTextPrompt('重试请求'), /发送失败/)
  fail = false
  await props.onSendTextPrompt('重试请求')
  assert.equal(sent.length, 6)
  const deferred = { id: 'steer', role: 'user', origin: { type: 'steer', state: 'deferred' }, quote: { messageId: 'first', attachments: [{ index: 0, name: 'image.png' }] }, parts: [{ type: 'text', text: '回退到这个版本' }, { type: 'file', name: 'notes.txt', uri: 'file:///notes.txt', fileRef: { path: 'notes.txt' } }] }
  const resend = findElement(module.exports.SessionPage!(), Transcript)!.props.onResendMessage
  await Promise.all([resend(deferred), resend(deferred)])
  assert.equal(sent.length, 7, '同次点击不重复提交')
  assert.deepEqual(sent.at(-1), ['s', '回退到这个版本', [{ name: 'notes.txt', uri: 'file:///notes.txt', fileRef: { path: 'notes.txt' }, browserAnnotation: undefined }], [], undefined, [deferred.quote], []])
  assert.deepEqual(draft, { text: '还没写完的消息', files: [{ name: 'draft.txt', uri: 'file:///draft.txt' }] })
})

test('canvas media generation keeps progress on the canvas and only reports failures in the same scope', async () => {
  for (const kind of ['image', 'video'] as const) for (const scenario of ['exit', 'same-scope']) {
    let id = 'media-session'
    const navigations: string[] = []
    const calls: Array<[string, unknown, (string | number)?]> = []
    let nextToastId = 0
    const notify = (type: string, text: string, options?: { id?: string | number }) => {
      const toastId = options?.id ?? ++nextToastId
      calls.push([type, text, toastId])
      return toastId
    }
    const pending: Array<{ resolve: () => void; reject: (error: Error) => void }> = []
    const Canvas = () => null
    const view = { id, cwd: '/w', title: 'Media', status: 'idle', tasks: [], plan: [], messages: [], files: [], toolCalls: {}, mode: 'auto', design: { designType: kind, localDesignPath: '.monkeyai/design/media' } }
    const canvasStore = Object.assign((select: (state: unknown) => unknown) => select({ selected: {}, documents: {} }), { getState: () => ({ setAgentBusyNodes() {}, generate: () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })) }) })
    const memoized: Array<{ deps: unknown[]; value: unknown }> = []
    const refSlots: Array<{ current: unknown }> = []
    let memoIndex = 0
    let refIndex = 0
    const dependencies: Record<string, unknown> = {
      '@/features/sessions/session-status': sessionStatus,
      react: {
        useCallback: (callback: unknown) => callback, useEffect() {},
        useLayoutEffect: (effect: () => void | (() => void)) => { effect() },
        useMemo: (factory: () => unknown, deps: unknown[]) => {
          const index = memoIndex++
          if (!memoized[index] || deps.some((dep, i) => dep !== memoized[index]!.deps[i])) memoized[index] = { deps, value: factory() }
          return memoized[index]!.value
        }, useRef: (initial?: unknown) => { const index = refIndex++; return refSlots[index] ??= { current: initial ?? null } }, useState: () => [null, () => {}],
      },
      'react/jsx-runtime': require('react/jsx-runtime'),
      'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
      'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => (path: string) => navigations.push(path), useParams: () => ({ id }) },
      'sonner': { toast: {
        loading: (text: string, options?: { id?: string | number }) => notify('loading', text, options),
        dismiss: (toastId: number) => { calls.push(['dismiss', toastId]) },
        success: (text: string, options?: { id?: string | number }) => notify('success', text, options),
        error: (text: string, options?: { id?: string | number }) => notify('error', text, options),
      } },
      '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
      '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ total: 0 }) },
      '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
      '@/features/workspace/useContextPanel': { useContextPanel: () => ({ restore() {}, panels: ['canvas'], scope: { sessionId: id }, view: { navigation: null } }) },
      '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
      '@/shared/prefs/store': { usePrefs: (select: (state: unknown) => unknown) => select({ designChatSide: 'right', update() {} }) },
      '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: null }) },
      '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
      '@/features/sessions/store': { useSessions: (select: (state: unknown) => unknown) => select({ views: { [id]: { ...view, id } }, sessions: [], ready: true }) },
      '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config: { models: { all: [] }, display: { tool_use_summaries: true } } }) },
      '@/entities/design-canvas/store': { useDesignCanvas: canvasStore },
      '@/features/design-canvas/DesignCanvas': { DesignCanvas: Canvas },
      '@/shared/errors': { errorMessage: (error: Error) => error.message },
    }
    const ui = new Proxy({}, { get: () => () => null })
    const module = { exports: {} as { SessionPage?: () => ReactNode } }
    new Function('require', 'exports', 'module', code)((name: string) => dependencies[name] ?? ui, module.exports, module)
    const findCanvas = (node: ReactNode): ReactElement<any> | undefined => {
      if (!isValidElement<{ children?: ReactNode }>(node)) return
      if (node.type === Canvas) return node
      return Children.toArray(node.props.children).map(findCanvas).find(Boolean)
    }
    const render = () => { memoIndex = 0; refIndex = 0; return findCanvas(module.exports.SessionPage!())!.props }
    let props = render()
    props.onOpenMediaProject('project /1')
    assert.deepEqual(navigations, ['/sessions/media-session/media-projects/project%20%2F1'])
    const generate = (nodeId: string) => kind === 'image'
      ? props.onRegenerateImage({ id: nodeId }, '生成海报', {})
      : props.onRegenerateVideo({ id: nodeId }, '生成视频', { model: 'video-model' }, { mode: 'text', references: [] })
    const first = generate('first')
    props = render()
    const second = generate('second')
    assert.deepEqual(calls, [], '生成进度交给画布容器，页面不为生成中或生成成功弹提示')
    const settle = async (index: number, result: Promise<void>, fails: boolean) => {
      if (fails) {
        const failure = new Error(`generation ${index} failed`)
        pending[index]!.reject(failure)
        await assert.rejects(result, failure)
      } else {
        pending[index]!.resolve()
        await result
      }
    }
    if (scenario === 'exit') {
      id = 'poster-session'
      render()
      await settle(0, first, true)
      await settle(1, second, false)
      assert.deepEqual(calls, [], '切走的会话或账号不再收到迟到的成功或失败提示')
    } else {
      await settle(0, first, true)
      assert.deepEqual(calls, [['error', 'generation 0 failed', 1]], '失败仍要说明原因')
      await settle(1, second, false)
      assert.deepEqual(calls, [['error', 'generation 0 failed', 1]], '另一个任务成功时不再补成功提示')
    }
  }
})

test('ordinary sessions report visibility and honor explicit commands without opening on research', () => {
  const reports: boolean[] = []
  let remote = false
  let visibility: ((target: { accountId: string; sessionId: string; visible: boolean }) => void) | undefined
  const workspace = {
    visible: false,
    panels: [] as string[],
    scope: { accountId: 'a', sessionId: 's' },
    view: { tab: 'browser', browserBackend: 'embedded', navigation: null },
    showBrowser() { workspace.visible = true; workspace.panels = ['browser'] },
    closeTool(tool: string) { workspace.panels = workspace.panels.filter(id => id !== tool); workspace.visible = workspace.panels.length > 0 },
    hide() { workspace.visible = false; workspace.panels = [] },
    show() {}, openFile() {}, restore() {},
  }
  const dependencies: Record<string, unknown> = {
    '@/features/sessions/session-status': sessionStatus,
    react: {
      useCallback: (callback: unknown) => callback,
      useEffect: (effect: () => unknown, deps?: unknown[]) => { if (deps?.includes(workspace.scope) || deps?.includes(workspace.scope.accountId)) effect() },
      useLayoutEffect() {}, useMemo: (factory: () => unknown) => factory(), useRef: () => ({ current: null }), useState: () => [null, () => {}],
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ total: 0 }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => workspace },
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (state: unknown) => unknown) => select({ designChatSide: 'right', designChatWidth: 420, update() {} }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: null }) },
    '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
    '@/features/sessions/store': { useSessions: (select: (state: unknown) => unknown) => select({ views: {}, sessions: [], ready: false }) },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config: null, loading: false }) },
    '@/services/host': { windowTarget: () => remote ? { transport: 'relay' } : undefined, host: { browser: {
      reportBuiltinVisibility: async (_scope: unknown, visible: boolean) => { reports.push(visible) },
      onBuiltinVisibility: (listener: typeof visibility) => { visibility = listener; return () => {} },
      onResearch: () => { assert.fail('research notifications must not be used to open the workspace browser') },
    } } },
  }
  const ui = new Proxy({}, { get: () => () => null })
  const module = { exports: {} as { SessionPage?: () => unknown } }
  new Function('require', 'exports', 'module', code)((name: string) => dependencies[name] ?? ui, module.exports, module)
  const render = () => module.exports.SessionPage!()
  render()
  workspace.visible = true
  workspace.panels = ['browser']
  render()
  workspace.view.browserBackend = 'personal'
  render()
  assert.deepEqual(reports, [false, true, false])
  workspace.view.browserBackend = 'embedded'
  render()
  visibility?.({ accountId: 'a', sessionId: 'other', visible: false })
  assert.equal(workspace.visible, true)
  visibility?.({ accountId: 'a', sessionId: 's', visible: false })
  assert.equal(workspace.visible, false)
  visibility?.({ accountId: 'a', sessionId: 's', visible: true })
  assert.equal(workspace.visible, true)
  remote = true
  visibility = undefined
  const reportCount = reports.length
  render()
  assert.equal(reports.length, reportCount, 'remote windows do not report visibility to the local browser')
  assert.equal(visibility, undefined, 'remote windows do not subscribe to the local browser')
})

test('design writes reveal the canvas once per turn without replacing panels or replaying history', () => {
  const loader = createSourceLoader({})
  const activity = loader.load(loader.source('entities/design-canvas/activity.ts'))
  let remote = false, accountId = 'a', id = 's'
  const opened: string[] = []
  const workspace = {
    scope: { accountId, sessionId: id }, panels: ['browser', 'files'],
    view: { navigation: null }, restore() {}, openFile() {},
    showTool(tool: string) { opened.push(tool); workspace.panels = [...workspace.panels, tool] },
  }
  const view: any = {
    id, cwd: '/w', status: 'running', newerCursor: null, tasks: [], plan: [], files: [],
    messages: [{ id: 'u1', role: 'user', parts: [] }], toolCalls: {},
    expertId: 'monkeyai-design', design: { localDesignPath: '.monkeyai/design/s', designType: 'poster' },
  }
  const canvas = {
    documents: { s: { nodes: [{ id: 'page', type: 'html', entry: 'artifacts/page/index.html' }] } },
    selected: {}, setAgentBusyNodes() {},
  }
  const useDesignCanvas = Object.assign((select: (state: any) => unknown) => select(canvas), { getState: () => canvas })
  const refs: Array<{ current: any }> = []
  let cursor = 0
  const effects: Array<() => unknown> = []
  const dependencies: Record<string, unknown> = {
    '@/features/sessions/session-status': sessionStatus,
    react: {
      useCallback: (callback: unknown) => callback, useMemo: (factory: () => unknown) => factory(),
      useRef: (initial: unknown) => refs[cursor++] ??= { current: initial },
      useState: (initial: unknown) => [typeof initial === 'function' ? initial() : initial, () => {}],
      useLayoutEffect() {},
      useEffect: (effect: () => unknown, deps?: unknown[]) => { if (deps?.includes(workspace.panels)) effects.push(effect) },
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => () => {}, useParams: () => ({ id }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ total: 0 }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => workspace },
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (state: any) => unknown) => select({ designChatSide: 'left', update() {} }) },
    '@/entities/account/store': { useAuth: (select: (state: any) => unknown) => select({ account: { id: accountId } }) },
    '@/features/projects/store': { useProjects: (select: (state: any) => unknown) => select({ projects: [] }) },
    '@/features/sessions/store': { useSessions: (select: (state: any) => unknown) => select({ views: { [id]: view }, sessions: [], ready: true }) },
    '@/features/settings/store': { useSettings: (select: (state: any) => unknown) => select({ config: { models: { all: [] }, display: { tool_use_summaries: true } } }) },
    '@/entities/design-canvas/store': { useDesignCanvas },
    '@/entities/design-canvas/activity': activity,
    '@/services/host': { host: { platform: 'darwin' }, windowTarget: () => remote ? { transport: 'relay' } : undefined },
  }
  const ui = new Proxy({}, { get: () => () => null })
  const module = { exports: {} as { SessionPage?: () => unknown } }
  new Function('require', 'exports', 'module', code)((name: string) => dependencies[name] ?? ui, module.exports, module)
  const render = () => { cursor = 0; module.exports.SessionPage!(); effects.splice(0).forEach(effect => effect()) }
  const call = (name: string, status = 'in_progress', input: unknown = {}) => {
    const callId = 'call-' + Object.keys(view.toolCalls).length
    view.toolCalls = { ...view.toolCalls, [callId]: { id: callId, name, status, input } }
    view.messages = [...view.messages, { id: callId, role: 'assistant', parts: [{ type: 'tool_call', toolCallId: callId }] }]
    render()
  }
  const nextTurn = () => {
    workspace.panels = ['browser', 'files']
    view.messages = [...view.messages, { id: 'u' + view.messages.length, role: 'user', parts: [] }]
    view.status = 'running'
    render()
  }
  render()
  assert.deepEqual(opened, [], '切换到设计专家本身不展开')
  call('canvas_get_document')
  call('canvas_get_selection')
  call('design_await_style_choice')
  call('canvas_production', 'completed', { action: 'read' })
  assert.deepEqual(opened, [], '讨论、读取和风格等待不展开')
  call('mcp__monkeyai-canvas__canvas_create_image', 'pending')
  assert.deepEqual(opened, [], '等待授权不算开始操作')
  call('mcp__monkeyai-canvas__canvas_create_image', 'completed')
  assert.deepEqual(opened, ['canvas'])
  assert.deepEqual(workspace.panels, ['browser', 'files', 'canvas'], '保留其他面板')
  workspace.panels = ['files']
  call('canvas_update_node')
  view.status = 'idle'
  render()
  view.status = 'running'
  render()
  assert.equal(opened.length, 1, '关闭后同一轮不因工具更新或暂停恢复重开')
  nextTurn()
  assert.equal(opened.length, 1, '上一轮的工具调用不触发新轮次')
  call('Edit', 'in_progress', { file_path: '/w/.monkeyai/design/s/artifacts/page/index.html' })
  assert.equal(opened.length, 2, '下一轮编辑实际页面可再次展开')
  nextTurn()
  workspace.panels.push('canvas')
  call('canvas_create_text')
  workspace.panels = []
  call('canvas_update_node')
  assert.equal(opened.length, 2, '首次写入时画布已打开也消耗本轮机会')
  nextTurn()
  view.status = 'idle'
  call('canvas_create_text', 'completed')
  assert.equal(opened.length, 3, '观察到运行中的轮次即使快速结束也不丢写入')
  nextTurn()
  view.expertId = ''
  call('canvas_create_text')
  assert.equal(opened.length, 3, '保留设计画布的普通专家不自动展开')
  nextTurn()
  view.expertId = 'monkeyai-design'
  remote = true
  call('canvas_create_text')
  assert.equal(opened.length, 3, '远程设计不展开本机画布')
  nextTurn()
  remote = false
  view.newerCursor = 'later'
  call('canvas_create_text')
  assert.equal(opened.length, 3, '浏览历史不展开')
  view.newerCursor = null
  nextTurn()
  id = 'other'
  workspace.scope = { accountId, sessionId: id }
  render()
  assert.equal(opened.length, 3, '其他会话不受已有工具影响')
  call('canvas_create_text')
  assert.equal(opened.length, 4)
  accountId = 'b'
  workspace.scope = { accountId, sessionId: id }
  workspace.panels = []
  render()
  assert.equal(opened.length, 5, '不同账号分别记录展开机会')

  nextTurn()
  call('ExecuteCode')
  assert.equal(opened.length, 5, '代码执行本身不算画布操作')
  const parentToolCallId = view.messages.at(-1).parts[0].toolCallId
  view.toolCalls = { ...view.toolCalls, nested: { id: 'nested', parentToolCallId, name: 'mcp__monkey_canvas__canvas_create_text', status: 'in_progress' } }
  render()
  assert.equal(opened.length, 6, '代码模式的实际内层画布写入也会触发')
  workspace.panels = []
  view.toolCalls = { ...view.toolCalls, nested: { ...view.toolCalls.nested, status: 'completed' } }
  render()
  assert.equal(opened.length, 6, '同一工具的完成更新不重开')

  refs.length = 0
  workspace.panels = []
  view.status = 'idle'
  render()
  assert.equal(opened.length, 6, '重新进入已结束的历史不会自动展开')
})

test('approval and question prompts take priority while the send acknowledgement is pending', async () => {
  const Composer = () => null
  const Expert = () => null, DeletedNotice = () => null
  const sent: unknown[][] = [], expertChanges: string[] = []
  const openedSections: string[] = []
  const cleanups: (() => void)[] = []
  const dismissed: (string | number)[] = []
  const failures: { message: string; action: { onClick(): void } }[] = []
  let selectionSyncs = 0, recoveries = 0
  const Transcript = () => null, Canvas = () => null
  let remote = false
  const canvas = {
    setAgentBusyNodes() {},
    syncSelection: async () => { selectionSyncs++ },
    selected: { s: { nodeIds: ['empty-html'] } as CanvasSelection },
    documents: { s: { nodes: [{ id: 'empty-html', type: 'html', empty: true }, { id: 'note-a', type: 'text', title: '文本容器', content: '故事方案\n猫咪侦探' }, { id: 'note-b', type: 'text', title: '文本容器', content: '镜头拆解\n雨夜追踪' }] } },
    select(sessionId: string, nodeIds: string[] = [], focusedNodeId?: string) {
      assert.equal(sessionId, 's')
      canvas.selected.s = { nodeIds, ...(focusedNodeId ? { focusedNodeId } : {}) }
    },
  }
  const view = { id: 's', cwd: '/w', title: 'Test', status: 'running', tasks: [], plan: [], messages: [], toolCalls: {}, files: [], mode: 'auto',
    queue: { submittingId: 'q', dispatchingId: 'q', preparing: false, paused: false, messages: [] }, ask: null as object | null, question: null as object | null }
  const dependencies: Record<string, unknown> = {
    react: { useCallback: (callback: unknown) => callback, useEffect() {}, useLayoutEffect(effect: () => void | (() => void)) { const cleanup = effect(); if (cleanup) cleanups.push(cleanup) }, useMemo: (factory: () => unknown) => factory(), useRef: (initial: unknown) => ({ current: initial }), useState: () => [null, () => {}] },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'zh-CN' } }) },
    'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ total: 0 }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: (section: string) => openedSections.push(section) }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: false, panels: ['canvas'], show() {}, showBrowser() {}, openFile() {}, restore() {}, scope: { accountId: '', sessionId: 's' }, view: { navigation: null } }) },
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (state: any) => unknown) => select({ designChatSide: 'right', designChatWidth: 420, update() {} }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: null }) },
    '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
    '@/shared/errors': sharedErrors,
    '@/features/settings/useLocalized': { useLocalizedConfig: () => ({ server: { connectors: [{ id: 'docs', name: '文档搜索' }] } }) },
    sonner: { toast: { error: (message: string, options: { action: { onClick(): void } }) => failures.push({ message, action: options.action }), dismiss: (id: string | number) => dismissed.push(id) } },
    '@/features/sessions/store': { useSessions: (select: (state: unknown) => unknown) => select({
      views: { s: view }, sessions: [], ready: true,
      send: async (...args: unknown[]) => { sent.push(args) },
      setExpert: async (_id: string, id: string) => {
        expertChanges.push(id)
        if (id === 'unreachable') throw new Error('required connector provider "docs" has no connected instance')
        Object.assign(view, { expertId: id })
      },
      recoverExpert: async () => { recoveries++; Object.assign(view, { expertId: '', pendingExpertSwitch: false }) },
    }) },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config: { models: { all: [] }, display: { tool_use_summaries: true } }, loading: false }) },
    '@/features/sessions/ConversationComposer': { ConversationComposer: Composer },
    '@/widgets/capabilities/ExpertChip': { ExpertChip: Expert, ExpertDeletedNotice: DeletedNotice },
    '@/features/design-canvas/canvas-groups': {
      canvasSelectedContentNodes: (nodes: any[], ids: string[]) => nodes.filter(node => ids.includes(node.id)),
      canvasSelectionWithoutContentNode,
    },
    '@/features/sessions/TranscriptView': { TranscriptView: Transcript },
    '@/features/design-canvas/DesignCanvas': { DesignCanvas: Canvas },
    '@/services/host': { host: {}, windowTarget: () => remote ? { transport: 'relay' } : null },
    '@/entities/design-canvas/store': { useDesignCanvas: Object.assign((select: (state: unknown) => unknown) => select(canvas), { getState: () => canvas }) },
    '@/features/sessions/style-card': {
      assistantRequestsStyle: (text: string) => /视觉风格|设计风格|(?:visual|design) style/i.test(text),
      styleQuestionOf: () => undefined,
      styleCardVisible: (_view: unknown, input: { submitting: boolean; assistantRequestedStyle: boolean; styleGateWaiting: boolean }) => input.styleGateWaiting || (!input.submitting && input.assistantRequestedStyle),
    },
    '@/features/sessions/initial-design-preferences': { withDesignPreferences: (text: string) => text, designPreferencesKey: () => '' },
    '@/features/sessions/session-status': {
      ...sessionStatus,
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
  const findComposer = (node: ReactNode): ReactElement<{ disabled?: boolean; controlsDisabled?: boolean; appearance?: string; selectedCanvasNodes?: { id: string; title: string; preview?: string }[]; onDismissCanvasNode?: (id: string) => void }> | undefined => {
    if (!isValidElement<{ children?: ReactNode }>(node)) return
    if (node.type === Composer) return node as ReactElement<{ disabled?: boolean; controlsDisabled?: boolean; appearance?: string; selectedCanvasNodes?: { id: string; title: string; preview?: string }[]; onDismissCanvasNode?: (id: string) => void }>
    return Children.toArray(node.props.children).map(findComposer).find(Boolean)
  }
  Object.assign(view, { initializing: true })
  assert.equal(findComposer(module.exports.SessionPage!())?.props.disabled, true, '首条消息未确认前不允许第二次发送')
  assert.equal(findComposer(module.exports.SessionPage!())?.props.controlsDisabled, true, '首条消息未确认前不允许配置竞态')
  assert.equal(activity(), 'submitting', '初始化期间继续显示提交进度')
  Object.assign(view, { initializing: false })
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
    expertId: 'monkeyai-design',
    design: { designType: 'slide_deck', localDesignPath: '.monkeyai/design/s' },
    messages: [{ id: 'a', role: 'assistant', parts: [{ type: 'text', text: '请先选择一个设计风格' }] }],
    queue: { ...view.queue, submittingId: null },
  })
  assert.equal(findComposer(module.exports.SessionPage!())?.props.appearance, 'canvas', '设计会话显式选择画布布局')
  assert.deepEqual(findComposer(module.exports.SessionPage!())?.props.selectedCanvasNodes, [{ id: 'empty-html', title: 'empty-html' }])
  canvas.selected.s.nodeIds = []
  assert.equal(findComposer(module.exports.SessionPage!())?.props.selectedCanvasNodes, undefined)
  canvas.selected.s.nodeIds = ['note-a', 'note-b']
  assert.deepEqual(findComposer(module.exports.SessionPage!())?.props.selectedCanvasNodes, [
    { id: 'note-a', title: '文本容器', preview: '故事方案 猫咪侦探' },
    { id: 'note-b', title: '文本容器', preview: '镜头拆解 雨夜追踪' },
  ])
  findComposer(module.exports.SessionPage!())?.props.onDismissCanvasNode?.('note-a')
  assert.deepEqual(canvas.selected.s, { nodeIds: ['note-b'], focusedNodeId: 'note-b' })
  assert.equal(canvas.documents.s.nodes.some(node => node.id === 'note-a'), true)
  canvas.selected.s.nodeIds = ['empty-html']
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
  const designState = (view as any).design
  Object.assign(view, { expertId: '' })
  assert.equal(hasStyleCard(module.exports.SessionPage!()), false, 'coding does not inherit design approval gates from old history')
  assert.equal(findComposer(module.exports.SessionPage!())?.props.appearance, 'canvas', 'coding keeps the task canvas mounted')
  assert.equal((view as any).design, designState, 'changing executor preserves the original task design identity')
  Object.assign(view, { expertId: 'monkeyai-design' })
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
  remote = true
  view.ask = { requestId: 'pending-approval' }
  const rendered = module.exports.SessionPage!()
  const find = (node: ReactNode, type: unknown): ReactElement<Record<string, any>> | undefined => {
    if (!isValidElement<{ children?: ReactNode }>(node)) return
    if (node.type === type) return node as ReactElement<Record<string, any>>
    return Children.toArray(node.props.children).map(child => find(child, type)).find(Boolean)
  }
  assert.equal(find(rendered, Composer), undefined, 'remote design does not expose a send or canvas-selection input')
  assert.equal(find(rendered, Canvas), undefined)
  assert.equal(hasStyleCard(rendered), false)
  const history = find(rendered, Transcript)!
  assert.equal(history.props.view.design, undefined, 'history presentation cannot query a design template')
  assert.equal(history.props.view.messages, view.messages)
  assert.equal(history.props.view.ask, view.ask, 'ordinary approval controls remain available')
  assert.equal(typeof history.props.onOpenFile, 'function')
  assert.equal(history.props.onReuseMessage, undefined)
  assert.ok('design' in view && view.design, 'the original session keeps its design metadata')
  const findRecovery = (node: ReactNode, label = 'capabilities.experts.useGeneral'): ReactElement<Record<string, any>> | undefined => {
    if (!isValidElement<{ children?: ReactNode }>(node)) return
    if (node.props.children === label) return node as ReactElement<Record<string, any>>
    return Children.toArray(node.props.children).map(child => findRecovery(child, label)).find(Boolean)
  }
  assert.equal(findRecovery(rendered)?.props.disabled, true, '待响应交互期间不能切换专家')
  Object.assign(view, { status: 'idle', ask: null, queue: { ...view.queue, submittingId: null } })
  const recovery = findRecovery(module.exports.SessionPage!())!
  assert.equal(recovery.props.disabled, false)
  recovery.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(expertChanges, [''])
  const ordinary = module.exports.SessionPage!()
  const composer = find(ordinary, Composer)!
  assert.ok(composer, '切回通用后保留画布也能远程聊天')
  assert.equal(composer.props.appearance, 'default')
  assert.equal(composer.props.selectedCanvasNodes, undefined)
  assert.equal(find(ordinary, Canvas), undefined)
  assert.equal(find(ordinary, Transcript)?.props.view.design, undefined)
  await composer.props.onSubmit('继续普通任务', [])
  assert.equal(selectionSyncs, 0)
  assert.equal(sent[0]?.[1], '继续普通任务')
  assert.equal(sent[0]?.[3], undefined)
  assert.equal((view as any).design, designState, '界面副本不能删除原画布')
  Object.assign(view, { expertId: 'monkeyai-design', pendingExpertSwitch: true })
  const retry = findRecovery(module.exports.SessionPage!(), 'session.retry')!
  assert.equal(retry.props.disabled, false)
  retry.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(recoveries, 1, '未知结果只做状态读回')
  assert.deepEqual(expertChanges, [''], '恢复不能重发专家切换请求')
  assert.ok(find(module.exports.SessionPage!(), Composer))
  assert.equal((view as any).design, designState)

  remote = false
  Object.assign(view, { expertId: 'deleted-expert', status: 'error' })
  const failedSession = module.exports.SessionPage!()
  assert.equal(find(failedSession, DeletedNotice)?.props.expertId, 'deleted-expert', '输入框上方的提示跟随已确认专家')
  const expertControl = find(failedSession, Composer)!.props.expertControl
  assert.equal(expertControl.props.disabled, false, '报错结束后仍可通过原专家入口切换')
  expertControl.props.onSelect('analyst')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(expertChanges, ['', 'analyst'], '选择仍经原会话的切换动作提交')
  expertControl.props.onSelect('unreachable')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(failures[0]?.message, 'settings.experts.offlineConnector')
  failures[0].action.onClick()
  assert.deepEqual(openedSections, ['tools'])
  assert.equal((view as any).expertId, 'analyst')
  expertControl.props.onSelect('unreachable')
  cleanups.forEach(cleanup => cleanup())
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(failures.length, 1, '页面卸载后迟到的请求不能再弹通知')
  assert.deepEqual(dismissed, [1], '离开会话时撤下已有通知')
  failures[0].action.onClick()
  assert.deepEqual(openedSections, ['tools'], '过期的设置按钮不能抢回旧会话')
})
