/**
 * [INPUT]: 装载真实 SessionPage 和风格展示规则，仅替换状态、依赖组件与保存接口。
 * [OUTPUT]: 验证选择和跳过直接恢复等待，不发送或插队；覆盖完成通知抢先到达、正文续发、正式问答和保存失败。
 * 任务续发使用所选资源的本地化名称。
 * [POS]: 风格卡片的保存与续作边界回归，不依赖浏览器或真实模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { assistantRequestsStyle, styleCardVisible, styleQuestionOf } from '../src/features/sessions/style-card.ts'
import * as sessionStatus from '../src/features/sessions/session-status.ts'
import { fakeTranslation } from './helpers/load-source.ts'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/pages/SessionPage.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const item = { ref: { kind: 'style', id: 'deck-bento', digest: 'sha256:' + 'a'.repeat(64), version: 'current' }, name: 'Bento Grid', localizedTitle: { 'zh-CN': '网格风格' }, description: '模块化网格布局' }

function find(node: ReactNode, match: (element: ReactElement<any>) => boolean): ReactElement<any> | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue
    const element = child as ReactElement<any>
    if (match(element)) return element
    const nested = find(element.props.children, match)
    if (nested) return nested
  }
}

function fixture(options: { waiting?: string; untyped?: boolean; question?: boolean; error?: boolean } = {}) {
  const calls: string[] = []
  const sent: string[] = []
  const errors: string[] = []
  const Suggestions = () => null
  const empty = options.waiting === 'canvas_get_selection'
  const toolCalls: Record<string, any> = options.waiting
    ? { wait: { id: 'wait', title: '等待风格', name: 'mcp__monkeyai_canvas__' + options.waiting, status: 'in_progress', kind: 'other', rawInput: {} } }
    : {}
  const view: any = {
    id: 's', cwd: '/workspace', expertId: 'monkeyai-design', configurationRevision: 1,
    status: options.waiting ? 'running' : 'idle', messages: [{ id: 'm', role: 'assistant', text: '请先选择视觉风格。', parts: [{ type: 'text', text: '请先选择视觉风格。' }] }],
    toolCalls, queue: { messages: [], submitting: false }, approvals: [], agents: [], plan: [], tasks: [], files: [], newerCursor: null,
    design: { canvasId: 'canvas', localDesignPath: '.monkeyai/design/canvas', ...(options.untyped ? {} : { designType: 'slide_deck' }) },
    ...(options.question ? { question: { requestId: 'q', questions: [{ id: 'style', header: '设计风格', question: '请选择视觉风格', multiSelect: false, options: [] }] } } : {}),
  }
  const state: any = {
    views: { s: view }, sessions: [view], ready: true, connected: true, needsAuth: false,
    send: async (_id: string, message: string) => { calls.push('send'); sent.push(message) },
    queue: async () => { calls.push('queue'); return { messages: [] } },
    answerQuestion: async () => { calls.push('answer') },
    dismissQuestion: async () => { calls.push('dismiss') },
    designStyleDecision: async () => {
      calls.push('save')
      if (options.error) throw new Error('保存失败')
      // 后端保存会先唤醒工具，完成事件可能先于保存请求回到页面。
      for (const tool of Object.values(toolCalls)) tool.status = 'completed'
      await Promise.resolve()
      calls.push('saved')
    },
  }
  const useSessions = Object.assign((select: (value: any) => unknown) => select(state), { getState: () => state })
  const canvas = { documents: { s: { nodes: empty ? [{ id: 'empty', type: 'html', empty: true }] : [] } }, selected: { s: { nodeIds: empty ? ['empty'] : [] } } }
  const dependencies: Record<string, unknown> = {
    react: { useCallback: (fn: unknown) => fn, useEffect() {}, useLayoutEffect() {}, useMemo: (fn: () => unknown) => fn(), useRef: () => ({ current: null }), useState: (value: unknown) => [value, () => {}] },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': fakeTranslation(),
    'react-router': { useLocation: () => ({ search: '' }), useNavigate: () => () => {}, useParams: () => ({ id: 's' }) },
    sonner: { toast: { error: (message: string) => errors.push(message) } },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/widgets/capabilities/useCapabilitySelection': { useCapabilitySelection: () => ({ total: 0 }) },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: false, panels: ['canvas'], show() {}, showBrowser() {}, openFile() {}, restore() {}, scope: { accountId: '', sessionId: 's' }, view: { navigation: null } }) },
    '@/shared/session-ui-state': { readSessionUiState: () => ({}), writeSessionUiState() {} },
    '@/shared/prefs/store': { usePrefs: (select: (value: any) => unknown) => select({ designChatSide: 'right', designChatWidth: 420, update() {} }) },
    '@/entities/account/store': { useAuth: (select: (value: any) => unknown) => select({ account: null }) },
    '@/features/projects/store': { useProjects: (select: (value: any) => unknown) => select({ projects: [] }) },
    '@/features/sessions/store': { useSessions },
    '@/features/settings/store': { useSettings: (select: (value: any) => unknown) => select({ config: { models: { all: [] }, display: { tool_use_summaries: false } }, loading: false }) },
    '@/features/sessions/session-status': sessionStatus,
    '@/features/sessions/style-card': { assistantRequestsStyle, styleCardVisible, styleQuestionOf },
    '@/entities/design-canvas/store': { useDesignCanvas: Object.assign((select: (value: any) => unknown) => select(canvas), { getState: () => canvas }) },
    '@/features/sessions/DesignResourcePicker': { DesignStyleSuggestions: Suggestions, DesignResourcePicker: () => null, styleContextForPrimary: () => 'deck' },
    '@/features/design-canvas/canvas-groups': { canvasSelectedContentNodes: (nodes: any[], ids: string[]) => nodes.filter(node => ids.includes(node.id)) },
    '@/features/sessions/design-resource-copy': require('../src/features/sessions/design-resource-copy.ts'),
    '@/shared/notify-error': { notifyError: (error: Error) => errors.push(error.message) },
    '@/shared/errors': { errorMessage: (error: Error) => error.message },
    '@/services/host': { host: { platform: 'electron', browser: {} }, windowTarget: () => null },
  }
  const ui = new Proxy({}, { get: () => () => null })
  const module = { exports: {} as { SessionPage: () => ReactNode } }
  new Function('require', 'exports', 'module', code)((name: string) => dependencies[name] ?? ui, module.exports, module)
  const tree = module.exports.SessionPage()
  return {
    calls, sent, errors,
    async choose(decision: 'selected' | 'skipped') {
      if (decision === 'selected') {
        const card = find(tree, element => element.type === Suggestions)
        assert.ok(card, '应显示真实页面的风格卡片')
        card.props.onSelect(item)
      } else {
        const skip = find(tree, element => element.props.children === 'design.styleCard.skip')
        assert.ok(skip, '应显示跳过风格按钮')
        skip.props.onClick()
      }
      await setImmediate()
    },
  }
}

for (const waiting of ['design_await_style_choice', 'canvas_get_selection']) {
  for (const decision of ['selected', 'skipped'] as const) {
    test(waiting + ' 的' + decision + '在保存后直接恢复，即使完成事件先到也不补发', async () => {
      const f = fixture({ waiting, untyped: true })
      await f.choose(decision)
      assert.deepEqual(f.calls, ['save', 'saved'])
      assert.deepEqual(f.errors, [])
    })
  }
}

for (const decision of ['selected', 'skipped'] as const) {
  test('没有等待工具时' + decision + '仍正常续发且先保存', async () => {
    const f = fixture()
    await f.choose(decision)
    assert.deepEqual(f.calls, ['save', 'saved', 'send'])
    if (decision === 'selected') assert.ok(f.sent[0]!.includes(item.localizedTitle['zh-CN']))
  })

  test('正式风格提问的' + decision + '保留原问答通道', async () => {
    const f = fixture({ question: true })
    await f.choose(decision)
    assert.deepEqual(f.calls, ['save', 'saved', decision === 'selected' ? 'answer' : 'dismiss'])
  })

  test('保存失败时' + decision + '不发送、不回答也不插队', async () => {
    const f = fixture({ waiting: 'design_await_style_choice', error: true })
    await f.choose(decision)
    assert.deepEqual(f.calls, ['save'])
    assert.deepEqual(f.errors, ['保存失败'])
  })
}

test('创建尝试不是实际等待，保存后仍发送正常继续指令', async () => {
  const f = fixture({ waiting: 'canvas_create_html' })
  await f.choose('selected')
  assert.deepEqual(f.calls, ['save', 'saved', 'send'])
})
