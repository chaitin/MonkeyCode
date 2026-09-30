import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Children, isValidElement, type ReactNode } from 'react'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const code = ts.transpileModule(readFileSync(new URL('../src/pages/SessionPage.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText

test('conversation subscriptions keep snapshots stable while configuration loads and resets', () => {
  const settings: { config: { models: { all: unknown[] } } | null; loading: boolean } = { config: null, loading: false }
  const dependencies: Record<string, unknown> = {
    react: { useCallback: (callback: unknown) => callback, useEffect() {}, useMemo: (factory: () => unknown) => factory(), useRef: () => ({ current: null }), useState: () => [null, () => {}] },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    'react-router': { useParams: () => ({ id: 's' }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show: () => {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: false, show() {}, openFile() {} }) },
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
  const view = { id: 's', cwd: '/w', title: 'Test', status: 'running', tasks: [], plan: [], messages: [], files: [], mode: 'auto',
    queue: { submittingId: 'q', dispatchingId: 'q', preparing: false, paused: false, messages: [] }, ask: null as object | null, question: null as object | null }
  const dependencies: Record<string, unknown> = {
    react: { useCallback: (callback: unknown) => callback, useEffect() {}, useMemo: (factory: () => unknown) => factory(), useRef: () => ({ current: null }), useState: () => [null, () => {}] },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    'react-router': { useParams: () => ({ id: 's' }) },
    '@/widgets/capabilities/useSessionSkillCommands': { useSessionSkillCommands: () => [] },
    '@/features/settings/useSettingsDialog': { useSettingsDialog: () => ({ show() {} }) },
    '@/features/workspace/useContextPanel': { useContextPanel: () => ({ visible: false, show() {}, openFile() {} }) },
    '@/entities/account/store': { useAuth: (select: (state: unknown) => unknown) => select({ account: null }) },
    '@/features/projects/store': { useProjects: (select: (state: unknown) => unknown) => select({ projects: [] }) },
    '@/features/sessions/store': { useSessions: (select: (state: unknown) => unknown) => select({ views: { s: view }, sessions: [], ready: true }) },
    '@/features/settings/store': { useSettings: (select: (state: unknown) => unknown) => select({ config: { models: { all: [] } }, loading: false }) },
    '@/features/sessions/ConversationComposer': { ConversationComposer: Composer },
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
  assert.equal(activity(), 'submitting')
  view.ask = {}
  assert.equal(activity(), 'awaitingApproval')
  view.ask = null
  view.question = { questions: [] }
  assert.equal(activity(), 'awaitingInput')
  view.question = null
  assert.equal(activity(), 'submitting')
  view.queue.preparing = true
  assert.equal(activity(), 'preparing')
})
